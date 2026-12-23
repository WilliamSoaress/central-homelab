import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Alert } from "./alerts";
// Com extensão, porque o comando set-password roda este arquivo direto no Node.
import { findOutages, MONTH_MS, WEEK_MS } from "./history.ts";
import type {
  Check,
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

/** Limite da fila de cada serviço, para o banco não crescer sem fim. */
const ALERTS_PER_SERVICE = 100;

export type CheckResult = Check & { serviceId: number };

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
// alerts é a fila de avisos ainda não entregues. alerted_outages guarda as
// quedas em andamento que começaram com os avisos ligados: só elas geram o
// aviso de volta.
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
    next_attempt_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS alerted_outages (
    service_id INTEGER PRIMARY KEY REFERENCES services (id),
    started_at INTEGER NOT NULL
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
    importLastChecks(db);
    return run(db);
  } finally {
    db.close();
  }
}

export function transaction(db: DatabaseSync, run: () => void): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    run();
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * Leva para o histórico o último status que a fase 2 gravou sem ele. Só grava
 * se faltar algum, para que a leitura funcione em um banco sem escrita.
 */
function importLastChecks(db: DatabaseSync): void {
  const missing = db
    .prepare(
      `SELECT service_id, status, checked_at FROM last_checks AS c
       WHERE NOT coalesce(
         (SELECT checked_at < ended_at AND down = (status = 'down')
          FROM history
          WHERE service_id = c.service_id AND started_at <= checked_at
          ORDER BY started_at DESC LIMIT 1), 0)`,
    )
    .all();
  if (missing.length === 0) return;
  transaction(db, () => {
    const record = historyRecorder(db);
    for (const row of missing) {
      record({
        serviceId: Number(row.service_id),
        status: row.status as Status,
        checkedAt: Number(row.checked_at),
      });
    }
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

export function createService(service: NewService): Service {
  return withDatabase((db) => {
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO services (name, url, interval_minutes) VALUES (?, ?, ?)",
      )
      .run(service.name, service.url, service.intervalMinutes);
    return { id: Number(lastInsertRowid), ...service, lastCheck: null };
  });
}

/**
 * Serviços sem verificação ou com o intervalo vencido. Uma hora no futuro, por
 * ajuste do relógio, também conta como vencida.
 */
export function listDueServices(now: number): { id: number; url: string }[] {
  return withDatabase((db) =>
    db
      .prepare(
        `SELECT id, url
         FROM services LEFT JOIN last_checks ON service_id = id
         WHERE checked_at IS NULL
            OR checked_at > :now
            OR checked_at + interval_minutes * 60000 <= :now`,
      )
      .all({ now })
      .map((row) => ({ id: Number(row.id), url: String(row.url) })),
  );
}

/**
 * Prepara a criação dos avisos, dentro da transação que grava o resultado.
 * Recebe o status anterior e devolve quantos avisos antigos foram descartados.
 */
function alertRecorder(db: DatabaseSync, alertsOn: boolean) {
  const open = db.prepare(
    "INSERT OR REPLACE INTO alerted_outages (service_id, started_at) VALUES (?, ?)",
  );
  const close = db.prepare("DELETE FROM alerted_outages WHERE service_id = ?");
  // Ignora uma queda que já terminou enquanto rodava uma versão sem avisos.
  const findOpen = db.prepare(
    `SELECT started_at FROM alerted_outages AS o
     WHERE service_id = :id AND NOT EXISTS (
       SELECT 1 FROM history
       WHERE service_id = :id AND down = 0
         AND started_at > o.started_at AND started_at < :checkedAt)`,
  );
  const insert = db.prepare(
    `INSERT INTO alerts (id, service_id, started_at, ended_at, next_attempt_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const trim = db.prepare(
    `DELETE FROM alerts WHERE service_id = :id AND sequence <= (
       SELECT sequence FROM alerts WHERE service_id = :id
       ORDER BY sequence DESC LIMIT 1 OFFSET ${ALERTS_PER_SERVICE})`,
  );
  const add = (id: number, startedAt: number, endedAt: number | null) => {
    insert.run(randomUUID(), id, startedAt, endedAt, endedAt ?? startedAt);
    return Number(trim.run({ id }).changes);
  };

  return (
    { serviceId: id, status, checkedAt }: CheckResult,
    previous: Status | undefined,
  ): number => {
    if (status === "down") {
      if (previous === "down" || !alertsOn) return 0;
      open.run(id, checkedAt);
      return add(id, checkedAt, null);
    }
    const outage = findOpen.get({ id, checkedAt });
    close.run(id);
    if (!alertsOn || previous !== "down" || !outage) return 0;
    return add(id, Number(outage.started_at), checkedAt);
  };
}

/**
 * Grava juntos o último status, o histórico e o aviso, se houver: ou tudo, ou
 * nada. Devolve quantos avisos antigos foram descartados por excesso.
 */
export function saveChecks(results: CheckResult[], alertsOn = false): number {
  return withDatabase((db) => {
    finishDiscard(db);
    const find = db.prepare(
      `SELECT status FROM services LEFT JOIN last_checks ON service_id = id
       WHERE id = ?`,
    );
    const save = db.prepare(
      `INSERT OR REPLACE INTO last_checks (service_id, status, checked_at)
       VALUES (:serviceId, :status, :checkedAt)`,
    );
    const recordHistory = historyRecorder(db);
    const recordAlert = alertRecorder(db, alertsOn);
    let discarded = 0;
    transaction(db, () => {
      for (const result of results) {
        // O serviço pode não existir mais, se o arquivo foi trocado.
        const service = find.get(result.serviceId);
        if (!service) continue;
        save.run(result);
        recordHistory(result);
        discarded += recordAlert(
          result,
          (service.status as Status | null) ?? undefined,
        );
      }
    });
    return discarded;
  });
}

/**
 * Arquivo vazio ao lado do banco. Indica que a fila foi desativada quando o
 * banco não aceitava escrita, e que o descarte ainda precisa ser feito. Sem ele,
 * a próxima ativação pareceria um reinício comum, que mantém os pendentes.
 */
const discardMark = () => `${databasePath()}.descartar-avisos`;

function discardAlerts(db: DatabaseSync): void {
  if (db.prepare("SELECT 1 FROM alerts LIMIT 1").get()) {
    db.exec("DELETE FROM alerts");
  }
  rmSync(discardMark(), { force: true });
}

/** Precisa vir antes de gravar ou enviar avisos, para não perder os novos. */
function finishDiscard(db: DatabaseSync): void {
  if (existsSync(discardMark())) discardAlerts(db);
}

/** Descarta os avisos pendentes. Se não conseguir, deixa marcado e falha. */
export function dropAlerts(): void {
  try {
    withDatabase(discardAlerts);
  } catch (error) {
    try {
      writeFileSync(discardMark(), "");
    } catch {
      // Sem escrita também na pasta, não há onde registrar.
    }
    throw error;
  }
}

/**
 * Remove os avisos entregues e reserva os que devem sair agora: o mais antigo
 * de cada serviço, se ele não está em envio. A tentativa é contada antes do
 * envio, para que nem um encerramento abrupto nem um banco sem escrita façam o
 * mesmo aviso sair sem fim. Devolve também os serviços com aviso abandonado.
 */
export function claimAlerts(
  now: number,
  delivered: string[],
  sending: ReadonlySet<number>,
): { due: Alert[]; abandoned: number[] } {
  return withDatabase((db) => {
    const due: Alert[] = [];
    const abandoned: number[] = [];
    finishDiscard(db);
    // Evita gravar a cada segundo com a fila vazia.
    if (!db.prepare("SELECT 1 FROM alerts LIMIT 1").get()) {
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
       WHERE sequence IN (SELECT min(sequence) FROM alerts GROUP BY service_id)
         AND (next_attempt_at <= :now OR next_attempt_at > :now + ${MAX_RETRY_MS})`,
    );
    transaction(db, () => {
      for (const id of delivered) remove.run(id);
      for (const row of findDue.all({ now })) {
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

function readStatuses(
  db: DatabaseSync,
  now: number,
  id: number | null = null,
): Statuses {
  const overlap = (start: string) =>
    `max(0, min(ended_at, :now) - max(started_at, ${start}))`;
  const rows = db
    .prepare(
      `SELECT c.service_id, status, checked_at,
         total(${overlap(":week")}) AS week,
         total(${overlap(":week")} * down) AS week_down,
         total(${overlap(":month")}) AS month,
         total(${overlap(":month")} * down) AS month_down
       FROM last_checks AS c
       LEFT JOIN history AS h
         ON h.service_id = c.service_id AND started_at < :now
       WHERE :id IS NULL OR c.service_id = :id
       GROUP BY c.service_id`,
    )
    .all({ now, week: now - WEEK_MS, month: now - MONTH_MS, id });

  const statuses: Statuses = {};
  for (const row of rows) {
    statuses[Number(row.service_id)] = {
      status: row.status as Status,
      checkedAt: Number(row.checked_at),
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
  return withDatabase((db) => readStatuses(db, now));
}

/** Só o que qualquer pessoa pode ver: nunca inclua aqui a URL do serviço. */
export function readPublicStatus(now: number): PublicStatus {
  return withDatabase((db) => {
    const statuses = readStatuses(db, now);
    const services = db
      .prepare("SELECT id, name FROM services ORDER BY id DESC")
      .all()
      .map((row) => ({
        name: String(row.name),
        status: statuses[Number(row.id)] ?? null,
      }));
    return { now, services };
  });
}

/** Nulo se o serviço não existe. */
export function getHistory(id: number, now: number): ServiceHistory | null {
  return withDatabase((db) => {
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
      name: String(service.name),
      url: String(service.url),
      status: readStatuses(db, now, id)[id] ?? null,
      outages: outages.slice(-OUTAGES_SHOWN).reverse(),
      totalOutages: outages.length,
      now,
    };
  });
}
