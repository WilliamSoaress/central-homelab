import {
  refuseAnonymous,
  refuseOtherSite,
  sessionTokens,
  signInFirst,
} from "@/lib/access";
import { deleteServiceInSession, updateServiceInSession } from "@/lib/admin";
import type { ChangeResult } from "@/lib/db";
import { describeFailure } from "@/lib/failure";
import { readJson, readServiceInput } from "@/lib/read-service-input";
import { parseId, parseKnown, type NewService } from "@/lib/service";

type Context = RouteContext<"/api/services/[id]">;

const SAVE_FAILED = "Não foi possível salvar o serviço. Tente novamente.";
const DELETE_FAILED = "Não foi possível excluir o serviço. Tente novamente.";

/** change devolve nulo se não há sessão. */
async function changeService(
  request: Request,
  { params }: Context,
  input: unknown,
  fallback: string,
  change: (
    tokens: string[],
    id: number,
    known: NewService,
  ) => ChangeResult | null,
): Promise<Response> {
  const id = parseId((await params).id);
  const known = parseKnown(input);
  if (!known) {
    return Response.json(
      { message: "Informe em known o cadastro atual do serviço." },
      { status: 400 },
    );
  }
  try {
    const tokens = sessionTokens(request.headers.get("cookie"));
    const result = id === null ? "missing" : change(tokens, id, known);
    if (result === null) return signInFirst();
    if (result === "done") return new Response(null, { status: 204 });
    if (result === "outdated") {
      return Response.json(
        {
          message:
            "Este serviço foi alterado em outro lugar, e nada foi mudado agora. Recarregue a página para ver os dados atuais.",
        },
        { status: 409 },
      );
    }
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

  const body = await readServiceInput(request);
  if ("refused" in body) return body.refused;
  return changeService(
    request,
    context,
    body.input,
    SAVE_FAILED,
    (tokens, id, known) =>
      updateServiceInSession(tokens, id, known, body.service),
  );
}

export async function DELETE(
  request: Request,
  context: Context,
): Promise<Response> {
  const refused =
    refuseOtherSite(request) ?? refuseAnonymous(request, DELETE_FAILED);
  if (refused) return refused;

  const body = await readJson(request);
  if ("refused" in body) return body.refused;
  return changeService(
    request,
    context,
    body.input,
    DELETE_FAILED,
    deleteServiceInSession,
  );
}
