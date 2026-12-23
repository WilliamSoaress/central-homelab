import { isSessionValid, SESSION_MS } from "./admin";
import { describeFailure } from "./failure";

// Nomes diferentes, porque o navegador não deixa uma página HTTP trocar um
// cookie criado por HTTPS. O prefixo __Host- exige HTTPS e este mesmo endereço.
const SECURE_COOKIE = "__Host-homelab_session";
const PLAIN_COOKIE = "homelab_session";

/** Valores de sessão enviados pelo navegador, ainda não conferidos. */
export function sessionTokens(cookieHeader: string | null): string[] {
  return (cookieHeader ?? "").split(";").flatMap((pair) => {
    const [name, value] = pair.trim().split("=");
    const known = name === SECURE_COOKIE || name === PLAIN_COOKIE;
    return known && value ? [value] : [];
  });
}

export function hasSession(cookieHeader: string | null): boolean {
  return sessionTokens(cookieHeader).some(isSessionValid);
}

/**
 * O endereço de origem mostra se o acesso é por HTTPS mesmo quando quem cuida
 * dele é um proxy na frente do app.
 */
function isHttps(request: Request): boolean {
  return (
    (request.headers.get("origin") ?? "").startsWith("https://") ||
    (request.headers.get("x-forwarded-proto") ?? "").startsWith("https")
  );
}

export function sessionCookie(request: Request, token: string): string {
  const secure = isHttps(request);
  const name = secure ? SECURE_COOKIE : PLAIN_COOKIE;
  const maxAge = SESSION_MS / 1_000;
  return `${name}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
}

export function expiredCookies(): string[] {
  const end = "Path=/; Max-Age=0; HttpOnly; SameSite=Strict";
  return [
    `${PLAIN_COOKIE}=; ${end}`,
    `${SECURE_COOKIE}=; ${end}; Secure`,
  ];
}

export function signInFirst(): Response {
  return Response.json({ message: "Entre para continuar." }, { status: 401 });
}

/** Resposta de recusa se a requisição não tem sessão válida. */
export function refuseAnonymous(
  request: Request,
  fallback: string,
): Response | null {
  try {
    if (hasSession(request.headers.get("cookie"))) return null;
  } catch (error) {
    const message = describeFailure(error, fallback);
    return Response.json({ message }, { status: 500 });
  }
  return signInFirst();
}

function isOtherSite({ headers }: Request): boolean {
  // Definido pelo próprio navegador, só em HTTPS e em localhost.
  const site = headers.get("sec-fetch-site");
  if (site) return site !== "same-origin";
  const origin = headers.get("origin");
  // Fora do navegador não há origem, nem o cookie de outra pessoa para abusar.
  if (origin === null) return false;
  const host = URL.canParse(origin) ? new URL(origin).host : "";
  return (
    host === "" ||
    (host !== headers.get("host") && host !== headers.get("x-forwarded-host"))
  );
}

/** Resposta de recusa se a requisição partiu de uma página de outro endereço. */
export function refuseOtherSite(request: Request): Response | null {
  if (!isOtherSite(request)) return null;
  return Response.json(
    { message: "Requisição de outro site recusada." },
    { status: 403 },
  );
}
