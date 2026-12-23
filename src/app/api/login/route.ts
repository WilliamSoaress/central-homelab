import { refuseOtherSite, sessionCookie } from "@/lib/access";
import { login, LOCK_MS, type LoginResult } from "@/lib/admin";
import { describeFailure } from "@/lib/failure";

const MAX_BODY_BYTES = 4_096;

const REFUSALS: Record<
  Exclude<LoginResult["state"], "ok">,
  { status: number; message: string }
> = {
  wrong: { status: 401, message: "Senha incorreta." },
  locked: {
    status: 429,
    message: "Muitas senhas erradas. Espere 1 minuto e tente de novo.",
  },
  "no-password": {
    status: 503,
    message:
      "Nenhuma senha foi definida. Defina a senha no servidor e recarregue a página.",
  },
};

const refuse = (status: number, message: string, headers?: HeadersInit) =>
  Response.json({ message }, { status, headers });

export async function POST(request: Request): Promise<Response> {
  const refused = refuseOtherSite(request);
  if (refused) return refused;

  // A rota é pública, então o tamanho é conferido antes de ler o corpo.
  const length = request.headers.get("content-length");
  if (length === null || Number(length) > MAX_BODY_BYTES) {
    return refuse(413, "Os dados enviados são grandes demais.");
  }
  const input = (await request.json().catch(() => null)) as {
    password?: unknown;
  } | null;
  const password = input?.password;
  if (typeof password !== "string" || password === "") {
    return refuse(400, "Informe a senha.");
  }

  try {
    const result = await login(password);
    if (result.state === "ok") {
      return new Response(null, {
        status: 204,
        headers: { "set-cookie": sessionCookie(request, result.token) },
      });
    }
    const { status, message } = REFUSALS[result.state];
    return refuse(
      status,
      message,
      status === 429 ? { "retry-after": String(LOCK_MS / 1_000) } : undefined,
    );
  } catch (error) {
    return refuse(
      500,
      describeFailure(error, "Não foi possível entrar agora. Tente novamente."),
    );
  }
}
