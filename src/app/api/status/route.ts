import { refuseAnonymous } from "@/lib/access";
import { readServices } from "@/lib/db";
import { describeFailure } from "@/lib/failure";

export const dynamic = "force-dynamic";

const LOAD_FAILED = "Não foi possível carregar os status.";

/** Últimos resultados, para a página aberta se atualizar sem recarregar. */
export function GET(request: Request): Response {
  const refused = refuseAnonymous(request, LOAD_FAILED);
  if (refused) return refused;

  try {
    return Response.json(readServices(Date.now()).latest);
  } catch (error) {
    const message = describeFailure(error, LOAD_FAILED);
    return Response.json({ message }, { status: 500 });
  }
}
