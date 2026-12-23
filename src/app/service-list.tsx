"use client";

import { useEffect, useState } from "react";
import { replaces } from "@/lib/reading";
import type { Check, LastChecks, Service, Status } from "@/lib/service";
import { useHydrated } from "./use-hydrated";

const POLL_MS = 10_000;

const STATUS_LABEL: Record<Status, string> = {
  up: "No ar",
  slow: "Lento",
  down: "Fora do ar",
};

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
            <LastCheck check={shown.checks[service.id] ?? null} />
          </li>
        ))}
      </ul>
    </>
  );
}

function LastCheck({ check }: { check: Check | null }) {
  // O servidor não sabe o fuso do navegador, então a hora só aparece nele.
  const hydrated = useHydrated();
  if (!check) return <span>Aguardando</span>;

  const checkedAt = new Date(check.checkedAt);
  return (
    <span>
      <span className={`status-${check.status}`}>
        {STATUS_LABEL[check.status]}
      </span>
      {hydrated && (
        <>
          {" · Última verificação: "}
          <time dateTime={checkedAt.toISOString()}>
            {checkedAt.toLocaleString("pt-BR")}
          </time>
        </>
      )}
    </span>
  );
}
