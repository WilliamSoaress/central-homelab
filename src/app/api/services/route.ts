import {
  refuseAnonymous,
  refuseOtherSite,
  sessionTokens,
  signInFirst,
} from "@/lib/access";
import { createServiceInSession } from "@/lib/admin";
import { describeFailure } from "@/lib/failure";
import { validateService } from "@/lib/service";

const SAVE_FAILED = "Não foi possível salvar o serviço. Tente novamente.";

export async function POST(request: Request): Promise<Response> {
  const refused =
    refuseOtherSite(request) ?? refuseAnonymous(request, SAVE_FAILED);
  if (refused) return refused;

  // Exigir JSON impede que um formulário de outro site cadastre serviços.
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return Response.json(
      { message: "Envie os dados em JSON." },
      { status: 415 },
    );
  }

  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return Response.json({ message: "O JSON é inválido." }, { status: 400 });
  }

  const result = validateService(input);
  if (!result.ok) {
    return Response.json({ errors: result.errors }, { status: 400 });
  }

  try {
    const tokens = sessionTokens(request.headers.get("cookie"));
    const service = createServiceInSession(tokens, result.service);
    return service ? Response.json(service, { status: 201 }) : signInFirst();
  } catch (error) {
    const message = describeFailure(error, SAVE_FAILED);
    return Response.json({ message }, { status: 500 });
  }
}
