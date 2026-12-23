/**
 * Ordem de uma leitura do banco. Não usa a hora do relógio, que pode recuar:
 * server identifica o processo do app, e at só cresce dentro dele.
 */
export type Reading = { server: number; at: number };

/** Chame logo antes de ler o banco. */
export function markReading(): Reading {
  return { server: performance.timeOrigin, at: performance.now() };
}

/**
 * Diz se next, recebida depois, deve substituir current. Entre processos
 * diferentes vale a ordem de chegada, porque o app foi reiniciado.
 */
export function replaces(next: Reading, current: Reading): boolean {
  return next.server !== current.server || next.at >= current.at;
}
