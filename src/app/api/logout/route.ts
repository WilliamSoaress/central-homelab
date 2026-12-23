import { expiredCookies, refuseOtherSite, sessionTokens } from "@/lib/access";
import { endSession } from "@/lib/admin";
import { describeFailure } from "@/lib/failure";

export function POST(request: Request): Response {
  const refused = refuseOtherSite(request);
  if (refused) return refused;

  try {
    sessionTokens(request.headers.get("cookie")).forEach(endSession);
  } catch (error) {
    // O cookie é mantido, porque a sessão ainda vale e é preciso repetir.
    const message = describeFailure(
      error,
      "Não foi possível sair agora. Tente novamente.",
    );
    return Response.json({ message }, { status: 500 });
  }
  const headers = new Headers();
  for (const cookie of expiredCookies()) headers.append("set-cookie", cookie);
  return new Response(null, { status: 204, headers });
}
