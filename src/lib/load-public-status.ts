import { readPublicStatus } from "./db";
import { describeFailure } from "./failure";
import type { PublicStatus } from "./service";

/** Nulo se a leitura falhar. A causa vai só para o terminal, nunca para a página. */
export function loadPublicStatus(): PublicStatus | null {
  try {
    return readPublicStatus(Date.now());
  } catch (error) {
    describeFailure(error, "Não foi possível carregar a página de status.");
    return null;
  }
}
