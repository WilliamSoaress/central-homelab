"use client";

import { useEffect } from "react";

/**
 * Voltar ou avançar pode trazer de volta uma página já aberta, sem perguntar ao
 * servidor se a sessão ainda vale. Aqui ela fica oculta e é carregada de novo.
 * Está no layout, porque o destino pode ser protegido mesmo que a página atual
 * não seja.
 */
export function RestoreGuard() {
  useEffect(() => {
    const reload = () => {
      document.body.hidden = true;
      window.location.reload();
    };
    // Página guardada pelo Next.js, dentro do mesmo documento.
    window.addEventListener("popstate", reload);
    // Página guardada pelo navegador. Já sai oculta, para não voltar visível.
    const leave = (event: PageTransitionEvent) => {
      if (event.persisted) document.body.hidden = true;
    };
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) reload();
    };
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", show);
    return () => {
      window.removeEventListener("popstate", reload);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", show);
    };
  }, []);
  return null;
}
