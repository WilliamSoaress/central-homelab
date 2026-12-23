"use client";

import type { PublicStatus } from "@/lib/service";
import { StatusSummary } from "../status-summary";
import { usePolling } from "../use-polling";

const hasServices = ({ services }: Partial<PublicStatus>) =>
  Array.isArray(services);

/** initial é nulo se a primeira leitura falhou. */
export function StatusBoard({ initial }: { initial: PublicStatus | null }) {
  const { latest: status, stale } = usePolling(
    "/api/public-status",
    initial,
    hasServices,
  );

  if (!status) {
    return (
      <p className="failure" role="alert">
        Não foi possível carregar os status. A página tenta de novo sozinha.
      </p>
    );
  }
  return (
    <>
      <p role="status" className="failure">
        {stale &&
          "Não foi possível atualizar os status. Estes são os últimos recebidos."}
      </p>
      {status.services.length === 0 ? (
        <p>Ainda não há nenhum serviço para mostrar.</p>
      ) : (
        <ul className="services">
          {status.services.map((service, index) => (
            <li key={index}>
              <strong>{service.name}</strong>
              <StatusSummary status={service.status} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
