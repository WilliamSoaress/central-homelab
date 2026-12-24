"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { LastChecks, Service } from "@/lib/service";
import { DeleteDialog, type DeleteOutcome } from "./delete-dialog";
import { useSession } from "./session-watch";
import { SignInAgain } from "./sign-in-again";
import { StatusSummary } from "./status-summary";
import { useHydrated } from "./use-hydrated";
import { usePolling } from "./use-polling";

const hasChecks = ({ checks }: Partial<LastChecks>) =>
  typeof checks === "object" && checks !== null;

const NOTICES: Record<DeleteOutcome, (name: string) => string> = {
  deleted: (name) => `Serviço excluído: ${name}.`,
  missing: (name) => `Este serviço não existe mais: ${name}.`,
  outdated: (name) =>
    `Nada foi excluído, porque este serviço foi alterado em outro lugar: ${name}. Confira os dados atuais na lista antes de excluir.`,
};

export function ServiceList({
  services,
  initial,
}: {
  services: Service[];
  initial: LastChecks;
}) {
  const { expired } = useSession();
  const { latest, stale } = usePolling("/api/status", initial, hasChecks);
  const router = useRouter();
  const ready = useHydrated();
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const [deleting, setDeleting] = useState<Service>();
  const [finished, setFinished] = useState<{
    name: string;
    outcome: DeleteOutcome;
  }>();

  function finishDelete({ name }: Service, outcome: DeleteOutcome) {
    setDeleting(undefined);
    setFinished({ name, outcome });
    router.refresh();
  }

  // O botão que abriu a confirmação vai sumir junto com o serviço. Espera a
  // confirmação fechar, porque ela não deixa o foco sair.
  useEffect(() => {
    if (finished) noticeRef.current?.focus();
  }, [finished]);

  if (expired) return <SignInAgain>A sua sessão terminou.</SignInAgain>;
  const notice = (
    <p
      ref={noticeRef}
      role="status"
      tabIndex={-1}
      className={finished && finished.outcome !== "deleted" ? "failure" : undefined}
    >
      {finished && NOTICES[finished.outcome](finished.name)}
    </p>
  );
  if (services.length === 0) {
    return (
      <>
        {notice}
        <p>Ainda não há nenhum serviço cadastrado.</p>
      </>
    );
  }
  return (
    <>
      {notice}
      <p role="status" className="failure">
        {stale &&
          "Não foi possível atualizar os status. Estes são os últimos recebidos."}
      </p>
      <ul className="services">
        {services.map((service) => (
          <li key={service.id}>
            <strong>{service.name}</strong>
            {/* Texto, e não link, para o navegador nunca consultar a URL. */}
            <span>{service.url}</span>
            <span>
              A cada {service.intervalMinutes}{" "}
              {service.intervalMinutes === 1 ? "minuto" : "minutos"}
            </span>
            <StatusSummary status={latest.checks[service.id] ?? null} />
            <a
              href={`/servicos/${service.id}`}
              aria-label={`Ver histórico de ${service.name}`}
            >
              Ver histórico
            </a>
            <div className="actions">
              <a
                href={`/servicos/${service.id}/editar`}
                aria-label={`Editar ${service.name}`}
              >
                Editar
              </a>
              <button
                type="button"
                disabled={!ready}
                aria-label={`Excluir ${service.name}`}
                onClick={() => {
                  setFinished(undefined);
                  setDeleting(service);
                }}
              >
                Excluir
              </button>
            </div>
          </li>
        ))}
      </ul>
      {deleting && (
        <DeleteDialog
          service={deleting}
          onCancel={() => setDeleting(undefined)}
          onDone={(outcome) => finishDelete(deleting, outcome)}
        />
      )}
    </>
  );
}
