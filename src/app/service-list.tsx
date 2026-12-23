"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { replaces } from "@/lib/reading";
import type { LastChecks, Service } from "@/lib/service";
import { StatusSummary } from "./status-summary";

const POLL_MS = 10_000;

async function fetchChecks(): Promise<LastChecks> {
  const response = await fetch("/api/status", {
    cache: "no-store",
    signal: AbortSignal.timeout(POLL_MS),
  });
  if (!response.ok) throw new Error("status indisponível");
  return (await response.json()) as LastChecks;
}

function newest(current: LastChecks, next: LastChecks): LastChecks {
  return replaces(next.reading, current.reading) ? next : current;
}

/** latest muda quando a página é atualizada, por exemplo após um cadastro. */
export function ServiceList({
  services,
  latest,
}: {
  services: Service[];
  latest: LastChecks;
}) {
  const [received, setReceived] = useState(latest);
  const [shown, setShown] = useState(latest);
  if (received !== latest) {
    setReceived(latest);
    setShown(newest(shown, latest));
  }
  const [stale, setStale] = useState(false);

  useEffect(() => {
    let active = true;
    const timer = setInterval(async () => {
      try {
        const next = await fetchChecks();
        if (!active) return;
        setShown((current) => newest(current, next));
        setStale(false);
      } catch {
        if (active) setStale(true);
      }
    }, POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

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
            <StatusSummary status={shown.checks[service.id] ?? null} />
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
