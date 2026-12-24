import {
  refuseAnonymous,
  refuseOtherSite,
  sessionTokens,
  signInFirst,
} from "@/lib/access";
import { deleteServiceInSession, updateServiceInSession } from "@/lib/admin";
import { describeFailure } from "@/lib/failure";
import { readServiceInput } from "@/lib/read-service-input";
import { parseId } from "@/lib/service";

type Context = RouteContext<"/api/services/[id]">;

const SAVE_FAILED = "Não foi possível salvar o serviço. Tente novamente.";
const DELETE_FAILED = "Não foi possível excluir o serviço. Tente novamente.";

/** change devolve falso se o serviço não existe e nulo se não há sessão. */
async function changeService(
  request: Request,
  { params }: Context,
  fallback: string,
  change: (tokens: string[], id: number) => boolean | null,
): Promise<Response> {
  const id = parseId((await params).id);
  try {
    const tokens = sessionTokens(request.headers.get("cookie"));
    const changed = id !== null && change(tokens, id);
    if (changed === null) return signInFirst();
    if (changed) return new Response(null, { status: 204 });
    return Response.json(
      { message: "Este serviço não existe mais." },
      { status: 404 },
    );
  } catch (error) {
    const message = describeFailure(error, fallback);
    return Response.json({ message }, { status: 500 });
  }
}

export async function PUT(
  request: Request,
  context: Context,
): Promise<Response> {
  const refused =
    refuseOtherSite(request) ?? refuseAnonymous(request, SAVE_FAILED);
  if (refused) return refused;

  const input = await readServiceInput(request);
  if ("refused" in input) return input.refused;
  return changeService(request, context, SAVE_FAILED, (tokens, id) =>
    updateServiceInSession(tokens, id, input.service),
  );
}

export async function DELETE(
  request: Request,
  context: Context,
): Promise<Response> {
  const refused =
    refuseOtherSite(request) ?? refuseAnonymous(request, DELETE_FAILED);
  if (refused) return refused;
  return changeService(request, context, DELETE_FAILED, deleteServiceInSession);
}
