import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { setPassword } from "../src/lib/admin.ts";
import { MissingDatabasePathError } from "../src/lib/db.ts";
import { passwordError } from "../src/lib/password.ts";

class Refused extends Error {}

/** Lê uma linha sem mostrar o que é digitado. */
async function askHidden(label: string): Promise<string> {
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const lines = createInterface({
    input: process.stdin,
    output: silent,
    terminal: true,
    historySize: 0,
  });
  try {
    // O terminal já está em modo oculto quando o pedido aparece.
    process.stdout.write(label);
    return await new Promise<string>((done, refuse) => {
      lines.once("line", done);
      lines.once("close", () => refuse(new Refused("Cancelado.")));
    });
  } finally {
    lines.close();
    process.stdout.write("\n");
  }
}

try {
  if (!process.stdin.isTTY) {
    throw new Refused("Execute este comando em um terminal.");
  }
  // Na mesma ordem do Next.js: vale o terminal, depois .env.local, depois .env.
  for (const file of [".env.local", ".env"]) {
    if (existsSync(file)) process.loadEnvFile(file);
  }
  if (!process.env.DATABASE_PATH?.trim()) throw new MissingDatabasePathError();

  const password = await askHidden("Nova senha (não aparece ao digitar): ");
  const problem = passwordError(password);
  if (problem) throw new Refused(problem);
  if ((await askHidden("Repita a senha: ")) !== password) {
    throw new Refused("As senhas não são iguais.");
  }
  await setPassword(password);
  process.stdout.write(
    `Senha definida no banco ${resolve(process.env.DATABASE_PATH.trim())}. As sessões abertas foram encerradas.\n`,
  );
} catch (error) {
  const reason =
    error instanceof Refused || error instanceof MissingDatabasePathError
      ? error.message
      : `Não foi possível gravar no banco. Causa: ${error instanceof Error ? error.message : "desconhecida"}`;
  process.stderr.write(`${reason} A senha não foi alterada.\n`);
  process.exitCode = 1;
}
