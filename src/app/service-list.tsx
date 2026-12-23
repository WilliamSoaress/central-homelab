"use client";

import Link from "next/link";
import type { Service, ServiceStatus, Statuses } from "@/lib/service";
import { SignInAgain } from "./sign-in-again";
import { StatusSummary } from "./status-summary";
import { usePolling } from "./use-polling";

function newest(
  a: ServiceStatus | undefined,
  b: ServiceStatus | undefined,
): ServiceStatus | null {
  if (!a || !b) return a ?? b ?? null;
  return b.checkedAt >= a.checkedAt ? b : a;
}

export function ServiceList({
  services,
  statuses,
}: {
  services: Service[];
  statuses: Statuses;
}) {
  const { latest, stale, expired } = usePolling<Statuses>("/api/status");

  if (expired) return <SignInAgain>A sua sessão terminou.</SignInAgain>;
  if (services.length === 0) {
    return <p>Ainda não há nenhum serviço cadastrado.</p>;
  }
  return (
    <>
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
            <StatusSummary
              status={newest(statuses[service.id], latest?.[service.id])}
            />
            <Link
              href={`/servicos/${service.id}`}
              prefetch={false}
              aria-label={`Ver histórico de ${service.name}`}
            >
              Ver histórico
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
