"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useHydrated } from "./use-hydrated";

const LOGOUT_FAILED = "Não foi possível sair agora. Tente novamente.";

/** Presente em toda página protegida. */
export function AdminFooter() {
  const [failure, setFailure] = useState(false);
  const ready = useHydrated();

  useEffect(() => {
    // O "voltar" pode trazer a página da memória do navegador. Recarregar
    // confere a sessão de novo, e até lá nada aparece.
    const recheck = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      document.body.hidden = true;
      window.location.reload();
    };
    window.addEventListener("pageshow", recheck);
    return () => window.removeEventListener("pageshow", recheck);
  }, []);

  async function logout() {
    setFailure(false);
    const response = await fetch("/api/logout", { method: "POST" }).catch(
      () => null,
    );
    // Uma carga completa descarta os dados que a página guardava.
    if (response?.ok) window.location.replace("/login");
    else setFailure(true);
  }

  return (
    <footer>
      <Link href="/status" prefetch={false}>
        Página de status
      </Link>
      <button type="button" disabled={!ready} onClick={logout}>
        Sair
      </button>
      {failure && (
        <p className="failure" role="alert">
          {LOGOUT_FAILED}
        </p>
      )}
    </footer>
  );
}
