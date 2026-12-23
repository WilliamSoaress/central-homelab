import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { findOutages, MONTH_MS, WEEK_MS } from "./history";
import { markReading } from "./reading";
import type {
  Check,
  LastChecks,
  NewService,
  Service,
  ServiceHistory,
  ServiceStatus,
  Status,
  Statuses,
} from "./service";

const OUTAGES_SHOWN = 50;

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
`;

// Abre o banco a cada operação: o volume é mínimo, e uma falha de permissão ou
// a sua correção vale na próxima requisição, sem reiniciar o app.
function withDatabase<T>(run: (db: DatabaseSync) => T): T {
  const configured = process.env.DATABASE_PATH?.trim();
  if (!configured) throw new MissingDatabasePathError();

  const path = resolve(/* turbopackIgnore: true */ configured);
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path, { timeout: 5000 });
  try {
    db.exec(SCHEMA);
    return run(db);
  } finally {
    db.close();
  }
}

function transaction(db: DatabaseSync, run: () => void): void {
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

/** Grava o último status e o histórico juntos: ou os dois, ou nenhum. */
export function saveChecks(results: CheckResult[]): void {
  withDatabase((db) => {
    // O SELECT ignora serviços que não existem mais, se o arquivo foi trocado.
    const save = db.prepare(
      `INSERT OR REPLACE INTO last_checks (service_id, status, checked_at)
       SELECT id, :status, :checkedAt FROM services WHERE id = :serviceId`,
    );
    const record = historyRecorder(db);
    transaction(db, () => {
      // Antes que o novo resultado tome o lugar do que a fase 2 gravou.
      findUnrecorded(db).forEach(record);
      for (const result of results) {
        save.run(result);
        record(result);
      }
    });
  });
}

/**
 * Tempo monitorado e fora do ar de cada serviço, de start em diante. Os trechos
 * não se sobrepõem, então só o último que começou antes de start pode passar
 * dele. Isso evita recortar cada trecho nos dois lados e para cada período: com
 * uma troca de status por minuto, são 864 mil trechos a cada leitura.
 */
const timeFrom = (start: ":week" | ":month" | ":now") => `(
  SELECT c.service_id,
    total(ended_at - max(started_at, ${start})) AS monitored,
    total(ended_at - max(started_at, ${start})) FILTER (WHERE down) AS down
  FROM last_checks AS c
  LEFT JOIN history AS h
    ON h.service_id = c.service_id AND ended_at > ${start}
    AND started_at >= coalesce(
      (SELECT max(started_at) FROM history
       WHERE service_id = c.service_id AND started_at < ${start}),
      ${start})
  WHERE :id IS NULL OR c.service_id = :id
  GROUP BY c.service_id)`;

function readStatuses(
  db: DatabaseSync,
  now: number,
  id: number | null = null,
): Statuses {
  // O último resultado pode valer além de agora: essa parte é descontada.
  const rows = db
    .prepare(
      `SELECT service_id, status, checked_at,
         week.monitored - future.monitored AS week,
         week.down - future.down AS week_down,
         month.monitored - future.monitored AS month,
         month.down - future.down AS month_down
       FROM last_checks
       JOIN ${timeFrom(":week")} AS week USING (service_id)
       JOIN ${timeFrom(":month")} AS month USING (service_id)
       JOIN ${timeFrom(":now")} AS future USING (service_id)`,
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
