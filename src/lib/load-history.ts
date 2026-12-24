import { getHistory } from "./db";
import { describeFailure } from "./failure";
import { parseId, type ServiceHistory } from "./service";

export const HISTORY_FAILED = "Não foi possível carregar o histórico.";

/** history é nulo se o id é inválido ou se o serviço não existe. */
export function loadHistory(
  id: string,
): { history: ServiceHistory | null } | { failure: string } {
  const number = parseId(id);
  if (number === null) return { history: null };
  try {
    return { history: getHistory(number, Date.now()) };
  } catch (error) {
    return { failure: describeFailure(error, HISTORY_FAILED) };
  }
}
