import { validateService, type NewService } from "./service";

type Refused = { refused: Response };

export async function readJson(
  request: Request,
): Promise<{ input: unknown } | Refused> {
  // Exigir JSON impede que um formulário de outro site grave serviços.
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return {
      refused: Response.json(
        { message: "Envie os dados em JSON." },
        { status: 415 },
      ),
    };
  }

  try {
    return { input: await request.json() };
  } catch {
    return {
      refused: Response.json(
        { message: "O JSON é inválido." },
        { status: 400 },
      ),
    };
  }
}

/** Lê e valida o corpo de um cadastro ou de uma edição. */
export async function readServiceInput(
  request: Request,
): Promise<{ service: NewService; input: unknown } | Refused> {
  const body = await readJson(request);
  if ("refused" in body) return body;
  const result = validateService(body.input);
  if (result.ok) return { service: result.service, input: body.input };
  return {
    refused: Response.json({ errors: result.errors }, { status: 400 }),
  };
}
