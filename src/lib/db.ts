import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { NewService, Service } from "./service";

export class MissingDatabasePathError extends Error {
  constructor() {
    super("A variável de ambiente DATABASE_PATH não está definida.");
    this.name = "MissingDatabasePathError";
  }
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    interval_minutes INTEGER NOT NULL
  ) STRICT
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
        "SELECT id, name, url, interval_minutes FROM services ORDER BY id DESC",
      )
      .all()
      .map((row) => ({
        id: Number(row.id),
        name: String(row.name),
        url: String(row.url),
        intervalMinutes: Number(row.interval_minutes),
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
    return { id: Number(lastInsertRowid), ...service };
  });
}
