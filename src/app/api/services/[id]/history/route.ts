import { refuseAnonymous } from "@/lib/access";
import { HISTORY_FAILED, loadHistory } from "@/lib/load-history";

export const dynamic = "force-dynamic";

/** Histórico de um serviço, para a página aberta se atualizar sozinha. */
export async function GET(
  request: Request,
  { params }: RouteContext<"/api/services/[id]/history">,
): Promise<Response> {
  const refused = refuseAnonymous(request, HISTORY_FAILED);
  if (refused) return refused;

  const result = loadHistory((await params).id);
  if ("failure" in result) {
    return Response.json({ message: result.failure }, { status: 500 });
  }
  if (!result.history) {
    return Response.json(
      { message: "Serviço não encontrado." },
      { status: 404 },
    );
  }
  return Response.json(result.history);
}
