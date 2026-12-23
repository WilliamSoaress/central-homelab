import { listServices } from "@/lib/db";
import { describeFailure } from "@/lib/failure";
import type { LastChecks } from "@/lib/service";

export const dynamic = "force-dynamic";

/** Últimos resultados, para a página aberta se atualizar sem recarregar. */
export function GET(): Response {
  try {
    const checks: LastChecks = {};
    for (const { id, lastCheck } of listServices()) {
      if (lastCheck) checks[id] = lastCheck;
    }
    return Response.json(checks);
  } catch (error) {
    const message = describeFailure(
      error,
      "Não foi possível carregar os status.",
    );
    return Response.json({ message }, { status: 500 });
  }
}
