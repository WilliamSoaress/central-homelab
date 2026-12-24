import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  deleteService,
  insertService,
  transaction,
  updateService,
  withAlerts,
  withDatabase,
} from "./db.ts";
import { hashPassword, verifyPassword } from "./password.ts";
import type { NewService, Service } from "./service";

export const SESSION_MS = 7 * 24 * 60 * 60_000;
export const MAX_FAILURES = 5;
export const LOCK_MS = 60_000;

const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

/** Define ou troca a senha. Encerra todas as sessões e libera o login. */
export async function setPassword(password: string): Promise<void> {
  const hash = await hashPassword(password);
  withDatabase((db) =>
    transaction(db, () => {
      db.prepare(
        "INSERT OR REPLACE INTO admin (id, password_hash) VALUES (1, ?)",
      ).run(hash);
      db.exec("DELETE FROM sessions");
    }),
  );
}

type Admin = { hash: string; failures: number; lastFailureAt: number };

function readAdmin(): Admin | null {
  const row = withDatabase((db) =>
    db.prepare("SELECT * FROM admin WHERE id = 1").get(),
  );
  if (!row) return null;
  return {
    hash: String(row.password_hash),
    failures: Number(row.failures),
    lastFailureAt: Number(row.last_failure_at),
  };
}

export const hasPassword = () => readAdmin() !== null;

/** Uma falha no futuro, por ajuste do relógio, não prolonga a espera. */
function isLocked({ failures, lastFailureAt }: Admin): boolean {
  const elapsed = Date.now() - lastFailureAt;
  return failures >= MAX_FAILURES && elapsed >= 0 && elapsed < LOCK_MS;
}

export type LoginResult =
  | { state: "ok"; token: string }
  | { state: "wrong" | "locked" | "no-password" };

async function tryLogin(password: string): Promise<LoginResult> {
  const admin = readAdmin();
  if (!admin) return { state: "no-password" };
  if (isLocked(admin)) return { state: "locked" };

  const correct = await verifyPassword(password, admin.hash);
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  // A condição no hash cobre uma troca de senha durante a conferência.
  const saved = withDatabase((db) => {
    let changes = 0;
    transaction(db, () => {
      // Depois da espera, a contagem recomeça.
      const failures = correct ? 0 : (admin.failures % MAX_FAILURES) + 1;
      changes = Number(
        db
          .prepare(
            `UPDATE admin SET failures = ?, last_failure_at = ?
             WHERE password_hash = ?`,
          )
          .run(failures, now, admin.hash).changes,
      );
      if (!correct || changes === 0) return;
      db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
      db.prepare(
        "INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)",
      ).run(hashToken(token), now + SESSION_MS);
    });
    return changes > 0;
  });
  return correct && saved ? { state: "ok", token } : { state: "wrong" };
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Confere uma senha por vez. Assim, tentativas simultâneas não passam do limite
 * nem ocupam a memória do servidor.
 */
export function login(password: string): Promise<LoginResult> {
  const result = queue.then(() => tryLogin(password));
  queue = result.catch(() => {});
  return result;
}

function findSession(db: DatabaseSync, token: string): boolean {
  const session = db
    .prepare("SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?")
    .get(hashToken(token), Date.now());
  return session !== undefined;
}

export function isSessionValid(token: string): boolean {
  return withDatabase((db) => findSession(db, token));
}

/**
 * Grava só se um dos valores ainda for uma sessão, ou devolve nulo. Confere e
 * grava na mesma transação, porque a sessão pode terminar durante o envio.
 */
function inSession<T>(
  tokens: string[],
  change: (db: DatabaseSync) => T,
): T | null {
  return withAlerts((db) =>
    transaction(db, () =>
      tokens.some((token) => findSession(db, token)) ? change(db) : null,
    ),
  );
}

export function createServiceInSession(
  tokens: string[],
  service: NewService,
): Service | null {
  return inSession(tokens, (db) => insertService(db, service));
}

/** Falso se o serviço não existe e nulo se não há sessão. */
export function updateServiceInSession(
  tokens: string[],
  id: number,
  service: NewService,
): boolean | null {
  return inSession(tokens, (db) => updateService(db, id, service, Date.now()));
}

/** Falso se o serviço não existe e nulo se não há sessão. */
export function deleteServiceInSession(
  tokens: string[],
  id: number,
): boolean | null {
  return inSession(tokens, (db) => deleteService(db, id));
}

export function endSession(token: string): void {
  withDatabase((db) =>
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token)),
  );
}
