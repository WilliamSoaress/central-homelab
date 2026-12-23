import { loadPublicStatus } from "@/lib/load-public-status";

export const dynamic = "force-dynamic";

/** Sem login: devolve só o que a página de status mostra. */
export function GET(): Response {
  const status = loadPublicStatus();
  return status
    ? Response.json(status)
    : Response.json(
        { message: "Não foi possível carregar os status." },
        { status: 500 },
      );
}
