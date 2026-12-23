import { readServices } from "@/lib/db";
import { describeFailure } from "@/lib/failure";

export const dynamic = "force-dynamic";

/** Últimos resultados, para a página aberta se atualizar sem recarregar. */
export function GET(): Response {
  try {
    return Response.json(readServices(Date.now()).latest);
  } catch (error) {
    const message = describeFailure(
      error,
      "Não foi possível carregar os status.",
    );
    return Response.json({ message }, { status: 500 });
  }
}
