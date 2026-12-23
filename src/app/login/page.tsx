import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { hasSession } from "@/lib/access";
import { hasPassword } from "@/lib/admin";
import { describeFailure } from "@/lib/failure";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Entrar · Central Homelab" };

type State = "signed-in" | "ready" | "no-password" | { failure: string };

function readState(cookie: string | null): State {
  try {
    if (hasSession(cookie)) return "signed-in";
    return hasPassword() ? "ready" : "no-password";
  } catch (error) {
    return {
      failure: describeFailure(error, "Não foi possível abrir o login agora."),
    };
  }
}

export default async function LoginPage() {
  const state = readState((await headers()).get("cookie"));
  if (state === "signed-in") redirect("/");

  return (
    <main>
      <h1>Entrar</h1>
      {state === "ready" ? (
        <LoginForm />
      ) : state === "no-password" ? (
        <p>
          Nenhuma senha foi definida. No servidor, na pasta do app, execute{" "}
          <code>pnpm set-password</code> e recarregue esta página.
        </p>
      ) : (
        <p className="failure" role="alert">
          {state.failure}
        </p>
      )}
      <p>
        <Link href="/status" prefetch={false}>
          Página de status
        </Link>
      </p>
    </main>
  );
}
