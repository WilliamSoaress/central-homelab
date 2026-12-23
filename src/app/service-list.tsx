"use client";

import Link from "next/link";
import type { LastChecks, Service } from "@/lib/service";
import { StatusSummary } from "./status-summary";
import { usePolling } from "./use-polling";

export function ServiceList({
  services,
  initial,
}: {
  services: Service[];
  initial: LastChecks;
}) {
  const { latest, stale } = usePolling("/api/status", initial);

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
            <StatusSummary status={latest.checks[service.id] ?? null} />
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
