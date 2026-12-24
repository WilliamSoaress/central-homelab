import { validateService, type NewService } from "./service";

/** Lê e valida o corpo de um cadastro ou de uma edição. */
export async function readServiceInput(
  request: Request,
): Promise<{ service: NewService } | { refused: Response }> {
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

  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return {
      refused: Response.json(
        { message: "O JSON é inválido." },
        { status: 400 },
      ),
    };
  }

  const result = validateService(input);
  if (result.ok) return { service: result.service };
  return {
    refused: Response.json({ errors: result.errors }, { status: 400 }),
  };
}
