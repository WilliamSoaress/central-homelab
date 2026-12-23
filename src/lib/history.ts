import type { Availability, Outage } from "./service";

const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;
export const WEEK_MS = 7 * DAY_MS;
export const MONTH_MS = 30 * DAY_MS;

/**
 * Trecho contínuo em que todas as verificações deram "Fora do ar" (down) ou
 * nenhuma deu. endedAt é até quando o último resultado vale. O que não está
 * em nenhum trecho é tempo sem dados.
 */
export type Stretch = { startedAt: number; endedAt: number; down: boolean };

/** Quedas em ordem de início, a partir dos trechos também em ordem. */
export function findOutages(stretches: Stretch[], now: number): Outage[] {
  const outages: Outage[] = [];
  let open: Outage | undefined;
  let knownUntil = 0;
  for (const { startedAt, endedAt, down } of stretches) {
    if (open && startedAt > knownUntil) open.hasGap = true;
    if (open && !down) {
      open.endedAt = startedAt;
      open = undefined;
    } else if (!open && down) {
      open = { startedAt, endedAt: null, hasGap: false };
      outages.push(open);
    }
    knownUntil = endedAt;
  }
  if (open && now > knownUntil) open.hasGap = true;
  return outages;
}

/** Arredonda para baixo: só há "100,00%" se não houve tempo fora do ar. */
export function formatPercent({ monitoredMs, downMs }: Availability): string {
  if (monitoredMs <= 0) return "Sem dados";
  const hundredths = Math.floor(
    ((monitoredMs - downMs) * 10_000) / monitoredMs,
  );
  const decimals = String(hundredths % 100).padStart(2, "0");
  return `${Math.floor(hundredths / 100)},${decimals}%`;
}

export function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / MINUTE_MS);
  if (minutes < 1) return "menos de 1 min";
  return [
    [Math.floor(minutes / 1440), "d"] as const,
    [Math.floor(minutes / 60) % 24, "h"] as const,
    [minutes % 60, "min"] as const,
  ]
    .filter(([amount]) => amount > 0)
    .map(([amount, unit]) => `${amount} ${unit}`)
    .join(" ");
}
