import { createHash, randomBytes } from "node:crypto";
import { withDatabase } from "@/lib/db";

/** Senha fictícia, usada só em bancos temporários. */
export const PASSWORD = "senha ficticia de teste";

/** Grava uma sessão no banco de DATABASE_PATH e devolve o cookie dela. */
export function openSession(expiresAt = Date.now() + 60 * 60_000): string {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  withDatabase((db) =>
    db.prepare("INSERT INTO sessions VALUES (?, ?)").run(hash, expiresAt),
  );
  return `homelab_session=${token}`;
}
