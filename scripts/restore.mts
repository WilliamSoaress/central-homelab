import { createWriteStream, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";

/** Falha se o arquivo estiver incompleto ou não for um banco deste app. */
function validate(path: string): void {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare("PRAGMA integrity_check").get();
    if (row?.integrity_check !== "ok") throw new Error("O banco está danificado.");
    // Um arquivo vazio também é um banco válido para o SQLite.
    db.prepare("SELECT 1 FROM services LIMIT 1").get();
  } finally {
    db.close();
  }
}

/** Troca o banco pelo backup recebido na entrada. O app precisa estar parado. */
const configured = process.env.DATABASE_PATH?.trim();
try {
  if (!configured) {
    throw new Error("A variável de ambiente DATABASE_PATH não está definida.");
  }
  if (process.stdin.isTTY) throw new Error("Informe o arquivo com < backup.db.");
  const target = resolve(configured);
  // Na mesma pasta do banco, para a troca ser uma única operação.
  const temporary = mkdtempSync(join(dirname(target), "restore-"));
  try {
    const copy = join(temporary, "copy.db");
    await pipeline(process.stdin, createWriteStream(copy, { flush: true }));
    validate(copy);
    // Um journal do banco antigo seria aplicado ao novo.
    rmSync(`${target}-journal`, { force: true });
    renameSync(copy, target);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  process.stdout.write(`Backup restaurado em ${target}.\n`);
} catch (error) {
  const reason = error instanceof Error ? error.message : "causa desconhecida";
  process.stderr.write(`O banco atual não foi trocado. ${reason}\n`);
  process.exitCode = 1;
}
