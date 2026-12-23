"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useHydrated } from "../use-hydrated";

const LOGIN_FAILED = "Não foi possível entrar agora. Tente novamente.";

/** Nulo se entrou. Senão, a mensagem de erro. */
async function requestLogin(password: string): Promise<string | null> {
  try {
    const response = await fetch("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (response.ok) return null;
    const { message } = (await response.json()) as { message?: string };
    return message ?? LOGIN_FAILED;
  } catch {
    return LOGIN_FAILED;
  }
}

export function LoginForm() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Antes da hidratação, um envio recarregaria a página sem entrar.
  const ready = useHydrated();

  // Quem chega por um link de outro site não envia o cookie na primeira carga.
  // Esta segunda leitura já o envia e leva à lista quem tem sessão.
  useEffect(() => router.refresh(), [router]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setFailure(null);
    const message = await requestLogin(input.current?.value ?? "");
    if (message === null) {
      window.location.replace("/");
      return;
    }
    setFailure(message);
    setPending(false);
    input.current?.select();
  }

  return (
    <form method="post" onSubmit={handleSubmit} noValidate>
      <div className="field">
        <label htmlFor="password">Senha</label>
        <input
          ref={input}
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          aria-invalid={failure !== null}
          aria-describedby={failure ? "password-error" : undefined}
        />
        {failure && (
          <p className="field-error" id="password-error" role="alert">
            {failure}
          </p>
        )}
      </div>
      <button type="submit" disabled={!ready} aria-disabled={pending}>
        {pending ? "Entrando…" : "Entrar"}
      </button>
    </form>
  );
}
