import "./local-only.mjs";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Cada processo que executa testes tem a própria pasta de anotações. Os
// programas que ele inicia herdam a proteção e anotam na mesma pasta.
const directory = mkdtempSync(join(tmpdir(), "central-homelab-rede-"));
const ownLog = join(directory, "testes.log");
process.env.LOCAL_ONLY_LOG = ownLog;
process.env.NODE_OPTIONS = [
  process.env.NODE_OPTIONS,
  // --import não alcança os Workers.
  "--require ./tests/local-only.mjs",
]
  .filter(Boolean)
  .join(" ");

export function removeLogs() {
  rmSync(directory, { recursive: true, force: true });
}
process.once("exit", removeLogs);

/** Arquivo de anotações separado, para um app. */
export const appLog = (name: string) => join(directory, `${name}.log`);

const linesOf = (file: string) =>
  readFileSync(file, { encoding: "utf8", flag: "a+" }).split("\n").slice(0, -1);

/** Anota uma tentativa que não passou por um processo Node, como a do navegador. */
export function noteRefusal(destination: string) {
  appendFileSync(ownLog, `recusada ${destination}\n`);
}

/** Linhas já conferidas de cada arquivo. */
const checked = new Map<string, number>();

/** Falha se houve tentativa de sair do computador desde a última conferência. */
export function assertLocalOnly() {
  const refused = readdirSync(directory).flatMap((name) => {
    const lines = linesOf(join(directory, name));
    const fresh = lines.slice(checked.get(name) ?? 0);
    checked.set(name, lines.length);
    return fresh.filter((line) => line.startsWith("recusada "));
  });
  if (refused.length > 0) {
    const destinations = [...new Set(refused.map((line) => line.slice(9)))];
    throw new Error(
      `O teste tentou sair do computador: ${destinations.join(", ")}`,
    );
  }
}

/** Falha se o app não carregou a proteção. */
export function assertGuarded(log: string) {
  if (!linesOf(log).includes("ativa")) {
    throw new Error("O app do teste iniciou sem a proteção de rede.");
  }
}
