import {
  refuseAnonymous,
  refuseOtherSite,
  sessionTokens,
  signInFirst,
} from "@/lib/access";
import { createServiceInSession } from "@/lib/admin";
import { describeFailure } from "@/lib/failure";
import { readServiceInput } from "@/lib/read-service-input";

const SAVE_FAILED = "Não foi possível salvar o serviço. Tente novamente.";

export async function POST(request: Request): Promise<Response> {
  const refused =
    refuseOtherSite(request) ?? refuseAnonymous(request, SAVE_FAILED);
  if (refused) return refused;

  const input = await readServiceInput(request);
  if ("refused" in input) return input.refused;

  try {
    const tokens = sessionTokens(request.headers.get("cookie"));
    const service = createServiceInSession(tokens, input.service);
    return service ? Response.json(service, { status: 201 }) : signInFirst();
  } catch (error) {
    const message = describeFailure(error, SAVE_FAILED);
    return Response.json({ message }, { status: 500 });
  }
}
