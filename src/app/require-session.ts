import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { hasSession } from "@/lib/access";
import { describeFailure } from "@/lib/failure";

/**
 * Leva ao login quem não tem sessão. Se não for possível conferir, devolve o
 * erro, e a página não pode mostrar nenhum dado. Use em toda página protegida,
 * antes de ler qualquer dado.
 */
export async function requireSession(
  fallback: string,
): Promise<{ failure: string } | null> {
  const cookie = (await headers()).get("cookie");
  try {
    if (hasSession(cookie)) return null;
  } catch (error) {
    return { failure: describeFailure(error, fallback) };
  }
  redirect("/login");
}
