"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { Service } from "@/lib/service";
import { useSession } from "./session-watch";

const DELETE_FAILED = "Não foi possível excluir o serviço. Tente novamente.";

export type DeleteOutcome = "deleted" | "missing" | "outdated";

/** Pede a confirmação da exclusão. Monte só enquanto ela estiver aberta. */
export function DeleteDialog({
  service,
  onCancel,
  onDone,
}: {
  service: Service;
  onCancel: () => void;
  onDone: (outcome: DeleteOutcome) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const deleting = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const { end } = useSession();

  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    // Fecha antes de sair da página, para o foco voltar ao botão que abriu.
    return () => dialog?.close();
  }, []);

  async function confirm() {
    // A ref bloqueia o segundo clique antes mesmo da próxima renderização.
    if (deleting.current) return;
    deleting.current = true;
    setPending(true);
    setFailure(undefined);
    try {
      const response = await fetch(`/api/services/${service.id}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        // Só exclui se o cadastro ainda for o que esta confirmação mostra.
        body: JSON.stringify({ known: service }),
      });
      if (response.ok) return onDone("deleted");
      if (response.status === 404) return onDone("missing");
      // Fecha, em vez de trocar o nome aqui: assim, um clique duplo não confirma
      // dados que ninguém leu.
      if (response.status === 409) return onDone("outdated");
      if (response.status === 401) return end();
      const { message } = (await response.json()) as { message?: string };
      setFailure(message ?? DELETE_FAILED);
    } catch {
      setFailure(DELETE_FAILED);
    } finally {
      deleting.current = false;
      setPending(false);
    }
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby="delete-title"
      aria-describedby="delete-text"
      onCancel={(event) => {
        // Esc. Durante o envio já não dá para cancelar.
        event.preventDefault();
        if (!deleting.current) onCancel();
      }}
    >
      <h2 id="delete-title">Excluir {service.name}?</h2>
      <p id="delete-text">
        O cadastro e o histórico serão apagados. Não é possível desfazer.
      </p>
      {failure && (
        <p className="failure" role="alert">
          {failure}
        </p>
      )}
      <div className="actions">
        <button type="button" disabled={pending} onClick={onCancel}>
          Cancelar
        </button>
        <button type="button" aria-disabled={pending} onClick={confirm}>
          {pending ? "Excluindo…" : "Excluir definitivamente"}
        </button>
      </div>
    </dialog>
  );
}
