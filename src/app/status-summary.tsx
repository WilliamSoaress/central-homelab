import {
  formatDuration,
  formatPercent,
  MONTH_MS,
  WEEK_MS,
} from "@/lib/history";
import type { Availability, ServiceStatus, Status } from "@/lib/service";
import { LocalTime } from "./local-time";
import { useHydrated } from "./use-hydrated";

const STATUS_LABEL: Record<Status | "confirming", string> = {
  up: "No ar",
  slow: "Lento",
  down: "Fora do ar",
  confirming: "Confirmando falha",
};

const NO_DATA: Availability = { monitoredMs: 0, downMs: 0 };

/** Último resultado e disponibilidade, na lista e no histórico. */
export function StatusSummary({ status }: { status: ServiceStatus | null }) {
  const hydrated = useHydrated();
  return (
    <div className="summary">
      {status?.status ? (
        <span>
          <span className={`status-${status.status}`}>
            {STATUS_LABEL[status.status]}
          </span>
          {hydrated && (
            <>
              {" · Última verificação: "}
              <LocalTime at={status.checkedAt} />
            </>
          )}
        </span>
      ) : (
        <span>Aguardando</span>
      )}
      <Period days={7} length={WEEK_MS} value={status?.week ?? NO_DATA} />
      <Period days={30} length={MONTH_MS} value={status?.month ?? NO_DATA} />
    </div>
  );
}

function Period(props: { days: number; length: number; value: Availability }) {
  const { days, length, value } = props;
  const partial = value.monitoredMs > 0 && value.monitoredMs < length;
  return (
    <span>
      Disponibilidade em {days} dias: <strong>{formatPercent(value)}</strong>
      {partial && ` (monitorado por ${formatDuration(value.monitoredMs)})`}
    </span>
  );
}
