import { MissingDatabasePathError } from "./db";

/** Escreve uma linha no terminal. O texto não pode conter dados sensíveis. */
export function logNotice(text: string): void {
  process.stderr.write(`[central-homelab] ${text}\n`);
}

/**
 * Registra a causa no terminal e devolve um texto seguro para a tela.
 * Usa stderr porque, em desenvolvimento, o Next repassa console.error do
 * servidor, com stack trace, para o navegador.
 */
export function describeFailure(error: unknown, fallback: string): string {
  const cause = error instanceof Error ? error.message : "erro desconhecido";
  logNotice(`${fallback} Causa: ${cause}`);

  if (error instanceof MissingDatabasePathError) {
    return `${error.message} Defina o caminho do banco e reinicie o app.`;
  }
  return fallback;
}
