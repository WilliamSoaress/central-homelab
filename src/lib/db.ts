import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Alert } from "./alerts";
// Com extensão, porque o comando set-password roda este arquivo direto no Node.
import { findOutages, MONTH_MS, WEEK_MS } from "./history.ts";
import { markReading } from "./reading.ts";
import type {
  Check,
  LastChecks,
  NewService,
  PublicStatus,
  Service,
  ServiceHistory,
  ServiceStatus,
  Status,
  Statuses,
} from "./service";

const OUTAGES_SHOWN = 50;

/**
 * Espera depois de cada tentativa de entrega. São 5 tentativas em cerca de 1
 * hora. Depois da última não há espera: se ela falhar, o aviso é abandonado.
 */
const RETRY_MS = [1, 5, 15, 40, 0].map((minutes) => minutes * 60_000);
const MAX_RETRY_MS = Math.max(...RETRY_MS);

/** Espera entre a primeira falha e a verificação que a confirma ou descarta. */
export const CONFIRM_MS = 30_000;

/** Limite da fila de cada serviço, para o banco não crescer sem fim. */
const ALERTS_PER_SERVICE = 100;

/**
 * urlEdits é quantas vezes a URL já tinha mudado quando a verificação começou.
 * Se mudou depois disso, o resultado é da URL antiga e não é gravado.
 *
 * confirmAt é quando verificar de novo, se este resultado for uma primeira falha.
 * Sem ele, o resultado já é definitivo.
 */
export type CheckResult = Check & {
  serviceId: number;
  urlEdits?: number;
  confirmAt?: number;
};

export class MissingDatabasePathError extends Error {
  constructor() {
    super("A variável de ambiente DATABASE_PATH não está definida.");
    this.name = "MissingDatabasePathError";
  }
}

// Cada fase só acrescenta tabelas: assim o app de uma fase anterior abre um
// banco já usado por esta versão, e vice-versa.
//
// history guarda trechos contínuos, e não cada verificação. Um trecho vai da
// primeira verificação até quando o último resultado vale. Trechos do mesmo
// serviço não se sobrepõem.
//
// alerts é a fila de avisos ainda não entregues. run identifica a execução do
// app que gerou o aviso: só ela pode enviá-lo. alerted_outages guarda as
// quedas em andamento que começaram com os avisos ligados: só elas geram o
// aviso de volta. checked_at é a última verificação que confirmou a queda.
//
// url_edits conta as trocas de URL de cada serviço. Sem linha, a URL nunca mudou.
//
// pending_failures guarda a primeira falha de cada serviço, até a verificação
// que a confirma ou descarta. Só vale na execução do app que a gravou. Apaga em
// cascata, porque as versões anteriores excluem serviços sem conhecê-la.
//
// admin tem no máximo uma linha: a senha, só como hash, e as senhas erradas
// seguidas. sessions guarda só o hash do valor que está no cookie.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    interval_minutes INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS last_checks (
    service_id INTEGER PRIMARY KEY REFERENCES services (id),
    status TEXT NOT NULL CHECK (status IN ('up', 'slow', 'down')),
    checked_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS history (
    service_id INTEGER NOT NULL REFERENCES services (id),
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    down INTEGER NOT NULL CHECK (down IN (0, 1)),
    PRIMARY KEY (service_id, started_at)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS alerts (
    sequence INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    service_id INTEGER NOT NULL REFERENCES services (id),
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL,
    run TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS alerted_outages (
    service_id INTEGER PRIMARY KEY REFERENCES services (id),
    started_at INTEGER NOT NULL,
    checked_at INTEGER
  ) STRICT;
  CREATE TABLE IF NOT EXISTS url_edits (
    service_id INTEGER PRIMARY KEY REFERENCES services (id),
    edits INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS pending_failures (
    service_id INTEGER PRIMARY KEY REFERENCES services (id) ON DELETE CASCADE,
    failed_at INTEGER NOT NULL,
    confirm_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS admin (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    password_hash TEXT NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    last_failure_at INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;
`;

// Abre o banco a cada operação: o volume é mínimo, e uma falha de permissão ou
// a sua correção vale na próxima requisição, sem reiniciar o app.
function databasePath(): string {
  const configured = process.env.DATABASE_PATH?.trim();
  if (!configured) throw new MissingDatabasePathError();
  return resolve(/* turbopackIgnore: true */ configured);
}

export function withDatabase<T>(run: (db: DatabaseSync) => T): T {
  const path = databasePath();
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path, { timeout: 5000 });
  try {
    db.exec(SCHEMA);
    return run(db);
  } finally {
    db.close();
  }
}

/** Abre o banco para usar os avisos, com as colunas que versões antigas não têm. */
export function withAlerts<T>(use: (db: DatabaseSync) => T): T {
  return withDatabase((db) => {
    const hasColumn = db.prepare(
      "SELECT 1 FROM pragma_table_info(?) WHERE name = ?",
    );
    if (!hasColumn.get("alerts", "run")) {
      db.exec("ALTER TABLE alerts ADD COLUMN run TEXT");
    }
    if (!hasColumn.get("alerted_outages", "checked_at")) {
      db.exec("ALTER TABLE alerted_outages ADD COLUMN checked_at INTEGER");
    }
    return use(db);
  });
}

export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * Últimos status que a fase 2 gravou e o histórico ainda não tem, ou não tem
 * pela validade inteira: 2 intervalos, ou menos se já existe um trecho depois.
 */
function findUnrecorded(db: DatabaseSync): CheckResult[] {
  return db
    .prepare(
      `WITH last AS (
         SELECT service_id, status, checked_at,
           checked_at + 2 * interval_minutes * 60000 AS valid_until
         FROM last_checks JOIN services ON id = service_id)
       SELECT service_id, status, checked_at FROM last
       WHERE NOT coalesce(
         (SELECT down = (status = 'down') AND ended_at >= min(
            valid_until,
            coalesce(
              (SELECT min(started_at) FROM history
               WHERE service_id = last.service_id AND started_at > checked_at),
              valid_until))
          FROM history
          WHERE service_id = last.service_id AND started_at <= checked_at
          ORDER BY started_at DESC LIMIT 1), 0)`,
    )
    .all()
    .map((row) => ({
      serviceId: Number(row.service_id),
      status: row.status as Status,
      checkedAt: Number(row.checked_at),
    }));
}

/**
 * Abre o banco para ler o histórico, já com o que a fase 2 gravou sem ele. Só
 * grava se faltar algo. Se não for possível gravar, completa uma cópia em
 * memória, que nesta conexão fica no lugar da tabela.
 */
function withHistory<T>(run: (db: DatabaseSync) => T): T {
  return withDatabase((db) => {
    const unrecorded = findUnrecorded(db);
    if (unrecorded.length > 0) {
      const record = () => unrecorded.forEach(historyRecorder(db));
      try {
        transaction(db, record);
      } catch {
        db.exec(`
          PRAGMA temp_store = MEMORY;
          CREATE TEMP TABLE history AS SELECT * FROM main.history;
          CREATE UNIQUE INDEX temp.history_key
            ON history (service_id, started_at);`);
        record();
      }
    }
    return run(db);
  });
}

/** Prepara a gravação de resultados no histórico, dentro de uma transação. */
function historyRecorder(db: DatabaseSync): (result: CheckResult) => void {
  const findService = db.prepare(
    "SELECT interval_minutes FROM services WHERE id = ?",
  );
  const findCurrent = db.prepare(
    `SELECT started_at, ended_at, down FROM history
     WHERE service_id = ? AND started_at <= ?
     ORDER BY started_at DESC LIMIT 1`,
  );
  // Só existe se o relógio do servidor voltou no tempo.
  const findNext = db.prepare(
    `SELECT min(started_at) AS started_at FROM history
     WHERE service_id = ? AND started_at > ?`,
  );
  const setEnd = db.prepare(
    "UPDATE history SET ended_at = ? WHERE service_id = ? AND started_at = ?",
  );
  const insert = db.prepare(
    `INSERT OR REPLACE INTO history (service_id, started_at, ended_at, down)
     VALUES (?, ?, ?, ?)`,
  );
  // Descarta o que terminou antes dos 30 dias. De uma queda que chega até eles
  // ou que não terminou, mantém o primeiro trecho, que guarda o início dela.
  const prune = db.prepare(
    `DELETE FROM history AS h
     WHERE service_id = :id AND started_at < :limit AND ended_at <= :limit
       AND (
         down = 0
         OR EXISTS (
           SELECT 1 FROM history
           WHERE service_id = :id AND down = 0
             AND started_at > h.started_at AND started_at <= :limit)
         OR (SELECT down FROM history
             WHERE service_id = :id AND started_at < h.started_at
             ORDER BY started_at DESC LIMIT 1) = 1
       )`,
  );

  return ({ serviceId: id, status, checkedAt }) => {
    const service = findService.get(id);
    if (!service) return;
    const down = status === "down" ? 1 : 0;
    const next = findNext.get(id, checkedAt)?.started_at ?? Infinity;
    const validUntil = Math.min(
      checkedAt + 2 * Number(service.interval_minutes) * 60_000,
      Number(next),
    );

    const current = findCurrent.get(id, checkedAt);
    const startedAt = Number(current?.started_at);
    const endedAt = Number(current?.ended_at);
    if (current && checkedAt <= endedAt && current.down === down) {
      setEnd.run(Math.max(endedAt, validUntil), id, startedAt);
    } else {
      if (current && checkedAt < endedAt) setEnd.run(checkedAt, id, startedAt);
      insert.run(id, checkedAt, validUntil, down);
    }
    prune.run({ id, limit: checkedAt - MONTH_MS });
  };
}

export function listServices(): Service[] {
  return withDatabase((db) =>
    db
      .prepare(
        `SELECT id, name, url, interval_minutes, status, checked_at
         FROM services LEFT JOIN last_checks ON service_id = id
         ORDER BY id DESC`,
      )
      .all()
      .map((row) => ({
        id: Number(row.id),
        name: String(row.name),
        url: String(row.url),
        intervalMinutes: Number(row.interval_minutes),
        lastCheck:
          row.status === null
            ? null
            : {
                status: row.status as Status,
                checkedAt: Number(row.checked_at),
              },
      })),
  );
}

export function insertService(db: DatabaseSync, service: NewService): Service {
  const { lastInsertRowid } = db
    .prepare(
      "INSERT INTO services (name, url, interval_minutes) VALUES (?, ?, ?)",
    )
    .run(service.name, service.url, service.intervalMinutes);
  return { id: Number(lastInsertRowid), ...service, lastCheck: null };
}

/** Não confere a sessão: em uma rota, use createServiceInSession. */
export function createService(service: NewService): Service {
  return withDatabase((db) => insertService(db, service));
}

function readService(db: DatabaseSync, id: number): NewService | null {
  const row = db
    .prepare("SELECT name, url, interval_minutes FROM services WHERE id = ?")
    .get(id);
  if (!row) return null;
  return {
    name: String(row.name),
    url: String(row.url),
    intervalMinutes: Number(row.interval_minutes),
  };
}

/** Nulo se o serviço não existe. */
export function getService(id: number): NewService | null {
  return withDatabase((db) => readService(db, id));
}

const isSame = (a: NewService, b: NewService) =>
  a.name === b.name &&
  a.url === b.url &&
  a.intervalMinutes === b.intervalMinutes;

/**
 * missing: o serviço não existe. outdated: o cadastro já não é o que a pessoa
 * estava vendo, e nada mudou.
 */
export type ChangeResult = "done" | "missing" | "outdated";

/**
 * Ajusta até quando vale o último resultado, que depende do intervalo. Só muda
 * o que vem depois de agora: um tempo sem dados que já passou continua assim.
 */
function adjustValidity(
  db: DatabaseSync,
  id: number,
  intervalMinutes: number,
  now: number,
): void {
  const last = db
    .prepare(
      `SELECT started_at, ended_at, down, checked_at
       FROM history LEFT JOIN last_checks USING (service_id)
       WHERE service_id = ? ORDER BY started_at DESC LIMIT 1`,
    )
    .get(id);
  if (!last) return;
  const startedAt = Number(last.started_at);
  const endedAt = Number(last.ended_at);
  const checkedAt = last.checked_at === null ? null : Number(last.checked_at);
  // Só ocorre se o relógio recuou: o último resultado não é deste trecho.
  if (checkedAt !== null && checkedAt < startedAt) return;

  const validity = 2 * intervalMinutes * 60_000;
  const validUntil = checkedAt === null ? 0 : checkedAt + validity;
  if (endedAt >= now) {
    db.prepare(
      "UPDATE history SET ended_at = ? WHERE service_id = ? AND started_at = ?",
    ).run(
      Math.max(validUntil, Math.min(endedAt, now + validity)),
      id,
      startedAt,
    );
  } else if (validUntil > endedAt) {
    // Um trecho vazio, que não conta tempo, impede findUnrecorded de esticar o
    // anterior sobre o tempo sem dados.
    db.prepare(
      `INSERT OR REPLACE INTO history (service_id, started_at, ended_at, down)
       VALUES (?, ?, ?, ?)`,
    ).run(id, endedAt, endedAt, Number(last.down));
  }
}

/**
 * Só altera se o cadastro ainda for known. Mantém o histórico. Se a URL mudar, o
 * status volta a aguardar. Use dentro de withAlerts e de uma transação.
 */
export function updateService(
  db: DatabaseSync,
  id: number,
  known: NewService,
  service: NewService,
  now: number,
): ChangeResult {
  const { name, url, intervalMinutes } = service;
  const current = readService(db, id);
  if (!current) return "missing";
  // Também cobre repetir um envio que foi gravado, mas ficou sem resposta.
  if (isSame(current, service)) return "done";
  if (!isSame(current, known)) return "outdated";

  // Com o intervalo antigo, e antes que o último status possa sair.
  findUnrecorded(db)
    .filter(({ serviceId }) => serviceId === id)
    .forEach(historyRecorder(db));
  if (current.intervalMinutes !== intervalMinutes) {
    adjustValidity(db, id, intervalMinutes, now);
  }
  db.prepare(
    "UPDATE services SET name = ?, url = ?, interval_minutes = ? WHERE id = ?",
  ).run(name, url, intervalMinutes, id);
  if (current.url === url) return "done";

  // A queda avisada continua aberta, para a volta ainda ser avisada. Uma que já
  // tinha terminado sai agora, porque sem o último status não daria para saber.
  if (!db.prepare(OPEN_ALERTED_OUTAGE).get({ id })) {
    db.prepare("DELETE FROM alerted_outages WHERE service_id = ?").run(id);
  }
  db.prepare("DELETE FROM last_checks WHERE service_id = ?").run(id);
  db.prepare("DELETE FROM pending_failures WHERE service_id = ?").run(id);
  db.prepare(
    `INSERT INTO url_edits (service_id, edits) VALUES (?, 1)
     ON CONFLICT (service_id) DO UPDATE SET edits = edits + 1`,
  ).run(id);
  return "done";
}

/**
 * Apaga o serviço e tudo o que é dele, inclusive os avisos pendentes, só se o
 * cadastro ainda for known. Use dentro de uma transação. O id nunca é
 * reutilizado, então o resultado de uma verificação em andamento não encontra
 * onde ser gravado.
 */
export function deleteService(
  db: DatabaseSync,
  id: number,
  known: NewService,
): ChangeResult {
  const current = readService(db, id);
  if (!current) return "missing";
  if (!isSame(current, known)) return "outdated";
  for (const table of [
    "alerts",
    "alerted_outages",
    "history",
    "last_checks",
    "url_edits",
    "pending_failures",
  ]) {
    db.prepare(`DELETE FROM ${table} WHERE service_id = ?`).run(id);
  }
  db.prepare("DELETE FROM services WHERE id = ?").run(id);
  return "done";
}

/**
 * Descarta as falhas que outra execução do app deixou sem confirmar. O último
 * status desses serviços já estava vencido, então são verificados em seguida.
 */
export function discardPendingFailures(): void {
  withDatabase((db) => {
    // Sem nada a descartar, não precisa de escrita.
    if (db.prepare("SELECT 1 FROM pending_failures LIMIT 1").get()) {
      db.exec("DELETE FROM pending_failures");
    }
  });
}

/**
 * Serviços sem verificação, com o intervalo vencido ou, se há uma falha a
 * confirmar, com a espera dela vencida. Uma hora no futuro, por ajuste do
 * relógio, também conta como vencida.
 */
export function listDueServices(
  now: number,
): { id: number; url: string; urlEdits: number }[] {
  return withDatabase((db) =>
    db
      .prepare(
        `SELECT id, url, coalesce(edits, 0) AS edits
         FROM services
         LEFT JOIN last_checks AS last ON last.service_id = id
         LEFT JOIN url_edits AS e ON e.service_id = id
         LEFT JOIN pending_failures AS p ON p.service_id = id
         WHERE iif(confirm_at IS NOT NULL,
           confirm_at <= :now OR confirm_at > :now + ${CONFIRM_MS},
           checked_at IS NULL
             OR checked_at > :now
             OR checked_at + interval_minutes * 60000 <= :now)`,
      )
      .all({ now })
      .map((row) => ({
        id: Number(row.id),
        url: String(row.url),
        urlEdits: Number(row.edits),
      })),
  );
}

// Queda avisada que ainda está em andamento.
//
// Se a última verificação é a que confirmou a queda, ela continua, sem depender
// das horas do histórico, que se misturam quando o relógio recua.
//
// Se não é, rodou uma versão sem avisos, e a queda pode ter terminado nesse
// tempo. A limpeza pode já ter apagado essa volta, mas sempre mantém o início
// da queda atual: se não há trecho fora do ar no início guardado, a queda é
// outra.
//
// Sem última verificação, a URL acabou de mudar, e updateService só manteve a
// queda se ela continuava.
const OPEN_ALERTED_OUTAGE = `
  SELECT o.started_at FROM alerted_outages AS o
  LEFT JOIN last_checks AS last ON last.service_id = o.service_id
  WHERE o.service_id = :id AND (
    last.status IS NULL
    OR last.status = 'down' AND (
      o.checked_at = last.checked_at
      OR (SELECT down FROM history
          WHERE service_id = :id AND started_at <= o.started_at
          ORDER BY started_at DESC LIMIT 1) = 1
        AND NOT EXISTS (
          SELECT 1 FROM history
          WHERE service_id = :id AND down = 0
            AND started_at > coalesce(o.checked_at, o.started_at)
            AND started_at < last.checked_at)))`;

/**
 * Prepara a criação dos avisos, dentro da transação que grava o resultado e
 * antes dele: a conferência da queda usa o que já estava gravado. Recebe o
 * status anterior e o início de uma queda nova, e devolve quantos avisos antigos
 * foram descartados. Com run nulo, os avisos estão desligados.
 */
function alertRecorder(db: DatabaseSync, run: string | null) {
  const mark = db.prepare(
    `INSERT OR REPLACE INTO alerted_outages (service_id, started_at, checked_at)
     VALUES (?, ?, ?)`,
  );
  const close = db.prepare("DELETE FROM alerted_outages WHERE service_id = ?");
  const findOpen = db.prepare(OPEN_ALERTED_OUTAGE);
  const insert = db.prepare(
    `INSERT INTO alerts
       (id, service_id, started_at, ended_at, next_attempt_at, run)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const trim = db.prepare(
    `DELETE FROM alerts WHERE run = :run AND service_id = :id AND sequence <= (
       SELECT sequence FROM alerts WHERE run = :run AND service_id = :id
       ORDER BY sequence DESC LIMIT 1 OFFSET ${ALERTS_PER_SERVICE})`,
  );
  const add = (id: number, startedAt: number, endedAt: number | null) => {
    insert.run(randomUUID(), id, startedAt, endedAt, endedAt ?? startedAt, run);
    return Number(trim.run({ id, run }).changes);
  };

  return (
    { serviceId: id, status, checkedAt }: CheckResult,
    previous: Status | undefined,
    startedAt: number,
  ): number => {
    const outage = findOpen.get({ id });
    if (status === "down" && outage) {
      mark.run(id, Number(outage.started_at), checkedAt);
      return 0;
    }
    close.run(id);
    if (run === null) return 0;
    if (outage) return add(id, Number(outage.started_at), checkedAt);
    if (status !== "down" || previous === "down") return 0;
    mark.run(id, startedAt, checkedAt);
    return add(id, startedAt, null);
  };
}

/**
 * Grava juntos o último status, o histórico e o aviso, se houver: ou tudo, ou
 * nada. Uma primeira falha com confirmAt só fica pendente: ela entra no
 * histórico, com a hora dela, se a verificação seguinte também falhar.
 *
 * run é a execução do app que gera os avisos, ou nulo se estão desligados.
 * Devolve quantos avisos antigos foram descartados por excesso.
 */
export function saveChecks(
  results: CheckResult[],
  run: string | null = null,
): number {
  return withAlerts((db) => {
    const find = db.prepare(
      // Depois de uma troca de URL não há último status, mas uma queda do
      // histórico continua em andamento.
      `SELECT coalesce(edits, 0) AS edits, failed_at,
         status IS 'down' AS is_down, coalesce(status,
         (SELECT iif(down, 'down', NULL) FROM history
          WHERE service_id = id ORDER BY started_at DESC LIMIT 1)) AS status
       FROM services
       LEFT JOIN last_checks AS last ON last.service_id = id
       LEFT JOIN url_edits AS e ON e.service_id = id
       LEFT JOIN pending_failures AS p ON p.service_id = id
       WHERE id = ?`,
    );
    const save = db.prepare(
      `INSERT OR REPLACE INTO last_checks (service_id, status, checked_at)
       VALUES (:serviceId, :status, :checkedAt)`,
    );
    const hold = db.prepare(
      `INSERT OR REPLACE INTO pending_failures (service_id, failed_at, confirm_at)
       VALUES (?, ?, ?)`,
    );
    const release = db.prepare(
      "DELETE FROM pending_failures WHERE service_id = ?",
    );
    const recordHistory = historyRecorder(db);
    const recordAlert = alertRecorder(db, run);
    let discarded = 0;
    transaction(db, () => {
      // Antes que o novo resultado tome o lugar do que a fase 2 gravou.
      findUnrecorded(db).forEach(recordHistory);
      for (const result of results) {
        const { serviceId, status, checkedAt, urlEdits, confirmAt } = result;
        // O serviço pode ter sido excluído durante a verificação.
        const service = find.get(serviceId);
        if (!service) continue;
        if (urlEdits !== undefined && urlEdits !== service.edits) continue;
        let startedAt = checkedAt;
        if (status === "down" && !service.is_down) {
          // Se o relógio recuou, a falha pendente é trocada por esta.
          const failedAt = Number(service.failed_at ?? Infinity);
          if (failedAt < checkedAt) {
            startedAt = failedAt;
          } else if (confirmAt !== undefined) {
            hold.run(serviceId, checkedAt, confirmAt);
            continue;
          }
        }
        release.run(serviceId);
        discarded += recordAlert(
          result,
          (service.status as Status | null) ?? undefined,
          startedAt,
        );
        save.run({ serviceId, status, checkedAt });
        if (startedAt !== checkedAt) {
          recordHistory({ serviceId, status, checkedAt: startedAt });
        }
        recordHistory(result);
      }
    });
    return discarded;
  });
}

/** Conta os avisos que outra execução deixou pendentes. Não precisa de escrita. */
export function countOldAlerts(run: string): number {
  return withAlerts((db) => {
    const count = db.prepare(
      "SELECT count(*) AS total FROM alerts WHERE run IS NOT ?",
    );
    return Number(count.get(run)?.total);
  });
}

export function deleteOldAlerts(run: string): void {
  withAlerts((db) => {
    db.prepare("DELETE FROM alerts WHERE run IS NOT ?").run(run);
  });
}

/**
 * Remove os avisos entregues e reserva os que devem sair agora: o mais antigo
 * de cada serviço, se ele não está em envio. Só vê os avisos desta execução do
 * app. A tentativa é contada antes do envio, para que um banco sem escrita não
 * faça o mesmo aviso sair sem fim. Devolve também os serviços com aviso
 * abandonado.
 */
export function claimAlerts(
  run: string,
  now: number,
  delivered: string[],
  sending: ReadonlySet<number>,
): { due: Alert[]; abandoned: number[] } {
  return withAlerts((db) => {
    const due: Alert[] = [];
    const abandoned: number[] = [];
    // Evita gravar a cada segundo com a fila vazia.
    if (!db.prepare("SELECT 1 FROM alerts WHERE run = ? LIMIT 1").get(run)) {
      return { due, abandoned };
    }

    const remove = db.prepare("DELETE FROM alerts WHERE id = ?");
    const reserve = db.prepare(
      "UPDATE alerts SET attempts = attempts + 1, next_attempt_at = ? WHERE id = ?",
    );
    // Uma espera maior que a máxima só ocorre se o relógio voltou no tempo.
    const findDue = db.prepare(
      `SELECT a.id, service_id, name, started_at, ended_at, attempts
       FROM alerts AS a JOIN services AS s ON s.id = service_id
       WHERE sequence IN (
           SELECT min(sequence) FROM alerts WHERE run = :run GROUP BY service_id)
         AND (next_attempt_at <= :now OR next_attempt_at > :now + ${MAX_RETRY_MS})`,
    );
    transaction(db, () => {
      for (const id of delivered) remove.run(id);
      for (const row of findDue.all({ now, run })) {
        const id = String(row.id);
        const serviceId = Number(row.service_id);
        if (sending.has(serviceId)) continue;
        const delay = RETRY_MS[Number(row.attempts)];
        if (delay === undefined) {
          remove.run(id);
          abandoned.push(serviceId);
          continue;
        }
        reserve.run(now + delay, id);
        due.push({
          id,
          serviceId,
          serviceName: String(row.name),
          startedAt: Number(row.started_at),
          endedAt: row.ended_at === null ? null : Number(row.ended_at),
        });
      }
    });
    return { due, abandoned };
  });
}

/**
 * Tempo monitorado e fora do ar de cada serviço, de start em diante. Os trechos
 * não se sobrepõem, então só o último que começou antes de start pode passar
 * dele. Isso evita recortar cada trecho nos dois lados e para cada período: com
 * uma troca de status por minuto, são 864 mil trechos a cada leitura.
 */
const timeFrom = (start: ":week" | ":month" | ":now") => `(
  SELECT c.id AS service_id,
    total(ended_at - max(started_at, ${start})) AS monitored,
    total(ended_at - max(started_at, ${start})) FILTER (WHERE down) AS down
  FROM services AS c
  LEFT JOIN history AS h
    ON h.service_id = c.id AND ended_at > ${start}
    AND started_at >= coalesce(
      (SELECT max(started_at) FROM history
       WHERE service_id = c.id AND started_at < ${start}),
      ${start})
  WHERE :id IS NULL OR c.id = :id
  GROUP BY c.id)`;

function readStatuses(
  db: DatabaseSync,
  now: number,
  id: number | null = null,
): Statuses {
  // O último resultado pode valer além de agora: essa parte é descontada.
  const rows = db
    .prepare(
      `SELECT service_id,
         iif(failed_at IS NULL, status, 'confirming') AS status,
         coalesce(failed_at, checked_at) AS checked_at,
         week.monitored - future.monitored AS week,
         week.down - future.down AS week_down,
         month.monitored - future.monitored AS month,
         month.down - future.down AS month_down
       FROM ${timeFrom(":week")} AS week
       JOIN ${timeFrom(":month")} AS month USING (service_id)
       JOIN ${timeFrom(":now")} AS future USING (service_id)
       LEFT JOIN last_checks USING (service_id)
       LEFT JOIN pending_failures USING (service_id)
       WHERE last_checks.status IS NOT NULL
          OR failed_at IS NOT NULL
          OR EXISTS (SELECT 1 FROM history AS h
                     WHERE h.service_id = week.service_id)`,
    )
    .all({ now, week: now - WEEK_MS, month: now - MONTH_MS, id });

  const statuses: Statuses = {};
  for (const row of rows) {
    statuses[Number(row.service_id)] = {
      ...(row.status === null
        ? { status: null, checkedAt: null }
        : {
            status: row.status as Status | "confirming",
            checkedAt: Number(row.checked_at),
          }),
      week: {
        monitoredMs: Number(row.week),
        downMs: Number(row.week_down),
      },
      month: {
        monitoredMs: Number(row.month),
        downMs: Number(row.month_down),
      },
    } satisfies ServiceStatus;
  }
  return statuses;
}

export function listStatuses(now: number): Statuses {
  return withHistory((db) => readStatuses(db, now));
}

/** Lista, últimos resultados e disponibilidade, com a ordem da leitura. */
export function readServices(now: number): {
  services: Service[];
  latest: LastChecks;
} {
  const reading = markReading();
  return {
    services: listServices(),
    latest: { reading, checks: listStatuses(now) },
  };
}

/** Só o que qualquer pessoa pode ver: nunca inclua aqui a URL do serviço. */
export function readPublicStatus(now: number): PublicStatus {
  const reading = markReading();
  return withHistory((db) => {
    const statuses = readStatuses(db, now);
    const services = db
      .prepare("SELECT id, name FROM services ORDER BY id DESC")
      .all()
      .map((row) => ({
        name: String(row.name),
        status: statuses[Number(row.id)] ?? null,
      }));
    return { reading, services };
  });
}

/** Nulo se o serviço não existe. */
export function getHistory(id: number, now: number): ServiceHistory | null {
  const reading = markReading();
  return withHistory((db) => {
    const service = db
      .prepare("SELECT name, url FROM services WHERE id = ?")
      .get(id);
    if (!service) return null;

    const stretches = db
      .prepare(
        `SELECT started_at, ended_at, down FROM history
         WHERE service_id = ? AND started_at <= ? ORDER BY started_at`,
      )
      .all(id, now)
      .map((row) => ({
        startedAt: Number(row.started_at),
        endedAt: Number(row.ended_at),
        down: row.down === 1,
      }));
    const outages = findOutages(stretches, now).filter(
      ({ endedAt }) => endedAt === null || endedAt > now - MONTH_MS,
    );
    return {
      reading,
      name: String(service.name),
      url: String(service.url),
      status: readStatuses(db, now, id)[id] ?? null,
      outages: outages.slice(-OUTAGES_SHOWN).reverse(),
      totalOutages: outages.length,
      now,
    };
  });
}
