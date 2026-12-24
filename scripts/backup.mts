import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Copia o banco para backup.db, na mesma pasta. O app pode estar em execução. */
const configured = process.env.DATABASE_PATH?.trim();
try {
  if (!configured) {
    throw new Error("A variável de ambiente DATABASE_PATH não está definida.");
  }
  const source = resolve(configured);
  const target = join(dirname(source), "backup.db");
  if (source === target) throw new Error("O banco já se chama backup.db.");
  if (!existsSync(source)) throw new Error(`O banco ${source} não existe.`);

  // O backup anterior só é trocado quando o novo está completo. A pasta é só
  // desta execução: outro backup simultâneo não mexe nela.
  const temporary = mkdtempSync(join(dirname(source), "backup-"));
  try {
    const copy = join(temporary, "copy.db");
    const db = new DatabaseSync(source, { readOnly: true, timeout: 5000 });
    try {
      // Lê tudo em uma só transação, então nenhuma gravação sai pela metade.
      db.prepare("VACUUM INTO ?").run(copy);
    } finally {
      db.close();
    }
    renameSync(copy, target);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  process.stdout.write(`Backup gravado em ${target}.\n`);
} catch (error) {
  const reason = error instanceof Error ? error.message : "causa desconhecida";
  process.stderr.write(`O backup não foi feito. ${reason}\n`);
  process.exitCode = 1;
}
