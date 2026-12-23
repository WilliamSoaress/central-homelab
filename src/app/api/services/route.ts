import { createService } from "@/lib/db";
import { describeFailure } from "@/lib/failure";
import { validateService } from "@/lib/service";

export async function POST(request: Request): Promise<Response> {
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
    return Response.json(createService(result.service), { status: 201 });
  } catch (error) {
    const message = describeFailure(
      error,
      "Não foi possível salvar o serviço. Tente novamente.",
    );
    return Response.json({ message }, { status: 500 });
  }
}
