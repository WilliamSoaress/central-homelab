import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { markReading } from "./reading";
import type {
  Check,
  LastChecks,
  NewService,
  Service,
  Status,
} from "./service";

export type CheckResult = Check & { serviceId: number };

export class MissingDatabasePathError extends Error {
  constructor() {
    super("A variável de ambiente DATABASE_PATH não está definida.");
    this.name = "MissingDatabasePathError";
  }
}

// last_checks é uma tabela à parte, sem alterar services: assim o app da fase 1
// abre um banco já usado por esta versão, e vice-versa.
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

/** Lista e últimos resultados de uma mesma leitura, com a ordem dela. */
export function readServices(): { services: Service[]; latest: LastChecks } {
  const reading = markReading();
  const services = listServices();
  const checks: LastChecks["checks"] = {};
  for (const { id, lastCheck } of services) {
    if (lastCheck) checks[id] = lastCheck;
  }
  return { services, latest: { reading, checks } };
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

export function saveChecks(results: CheckResult[]): void {
  withDatabase((db) => {
    // O SELECT ignora serviços que não existem mais, se o arquivo foi trocado.
    const save = db.prepare(
      `INSERT OR REPLACE INTO last_checks (service_id, status, checked_at)
       SELECT id, :status, :checkedAt FROM services WHERE id = :serviceId`,
    );
    for (const result of results) save.run(result);
  });
}
