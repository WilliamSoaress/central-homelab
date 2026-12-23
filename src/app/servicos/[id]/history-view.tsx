"use client";

import { formatDuration } from "@/lib/history";
import type { Outage, ServiceHistory } from "@/lib/service";
import { LocalTime } from "../../local-time";
import { useSession } from "../../session-watch";
import { SignInAgain } from "../../sign-in-again";
import { StatusSummary } from "../../status-summary";
import { usePolling } from "../../use-polling";

const hasHistory = (history: Partial<ServiceHistory>) =>
  typeof history.name === "string" &&
  typeof history.url === "string" &&
  history.status !== undefined &&
  Array.isArray(history.outages) &&
  typeof history.totalOutages === "number" &&
  typeof history.now === "number";

export function HistoryView({
  id,
  initial,
}: {
  id: string;
  initial: ServiceHistory;
}) {
  const { expired } = useSession();
  const { latest: history, stale } = usePolling(
    `/api/services/${id}/history`,
    initial,
    hasHistory,
  );
  const { outages, totalOutages } = history;

  if (expired) {
    return (
      <>
        <h1>Histórico</h1>
        <SignInAgain>A sua sessão terminou.</SignInAgain>
      </>
    );
  }

  return (
    <>
      <h1>{history.name}</h1>
      <p className="service-url">{history.url}</p>
      <p role="status" className="failure">
        {stale &&
          "Não foi possível atualizar o histórico. Estes são os últimos dados recebidos."}
      </p>
      <StatusSummary status={history.status} />

      <section aria-labelledby="outages-title">
        <h2 id="outages-title">Quedas nos últimos 30 dias</h2>
        <p>{describeTotal(history)}</p>
        {totalOutages > 0 && (
          <ol className="outages">
            {outages.map((outage) => (
              <OutageItem
                key={outage.startedAt}
                outage={outage}
                now={history.now}
              />
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

function describeTotal({ status, outages, totalOutages }: ServiceHistory) {
  if (!status) return "Sem dados: nenhuma verificação foi concluída ainda.";
  if (totalOutages === 0) return "Nenhuma queda registrada no período.";
  if (totalOutages > outages.length) {
    return `Mostrando as ${outages.length} quedas mais recentes, de um total de ${totalOutages}.`;
  }
  return `Total: ${totalOutages} ${totalOutages === 1 ? "queda" : "quedas"}.`;
}

function OutageItem({ outage, now }: { outage: Outage; now: number }) {
  const { startedAt, endedAt, hasGap } = outage;
  return (
    <li>
      <span>
        Início: <LocalTime at={startedAt} />
      </span>
      <span>
        Fim:{" "}
        {endedAt === null ? (
          <strong className="status-down">Em andamento</strong>
        ) : (
          <LocalTime at={endedAt} />
        )}
      </span>
      <span>Duração: {formatDuration((endedAt ?? now) - startedAt)}</span>
      {hasGap && (
        <span>
          Houve tempo sem dados durante esta queda. O fim real pode ter sido
          antes.
        </span>
      )}
    </li>
  );
}
