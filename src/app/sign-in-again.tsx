import type { ReactNode } from "react";

/** Aviso de sessão encerrada, com o caminho para entrar de novo. */
export function SignInAgain({ children }: { children: ReactNode }) {
  return (
    <p className="failure" role="alert">
      {children} <a href="/login">Entrar de novo</a>
    </p>
  );
}
