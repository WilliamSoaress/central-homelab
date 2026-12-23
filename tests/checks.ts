import type { CheckResult } from "@/lib/db";
import type { Status } from "@/lib/service";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Verificações repetidas a cada intervalo, de from (inclusive) até to (exclusive). */
export function checksBetween(
  serviceId: number,
  status: Status,
  from: number,
  to: number,
  step: number,
): CheckResult[] {
  const results: CheckResult[] = [];
  for (let checkedAt = from; checkedAt < to; checkedAt += step) {
    results.push({ serviceId, status, checkedAt });
  }
  return results;
}
