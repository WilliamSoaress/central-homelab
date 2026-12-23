"use client";

import { useEffect, useState } from "react";
import { signedInTab } from "./signed-in-tab";
import { useHydrated } from "./use-hydrated";

const LOGOUT_FAILED = "Não foi possível sair agora. Tente novamente.";

/** Presente em toda página protegida. */
export function AdminFooter() {
  const [failure, setFailure] = useState(false);
  const ready = useHydrated();

  useEffect(() => signedInTab.mark(), []);

  async function logout() {
    setFailure(false);
    const response = await fetch("/api/logout", { method: "POST" }).catch(
      () => null,
    );
    // Uma carga completa descarta os dados que a página guardava.
    if (response?.ok) {
      signedInTab.clear();
      window.location.replace("/login");
    } else setFailure(true);
  }

  return (
    <footer>
      <a href="/status">Página de status</a>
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
