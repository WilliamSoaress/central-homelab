import { describe, expect, test } from "vitest";
import { findOutages, formatDuration, formatPercent } from "@/lib/history";
import { DAY, HOUR, MINUTE } from "../checks";

describe("formatPercent", () => {
  test.each([
    [{ monitoredMs: 10 * HOUR, downMs: HOUR }, "90,00%"],
    [{ monitoredMs: 10 * HOUR, downMs: 0 }, "100,00%"],
    [{ monitoredMs: HOUR, downMs: HOUR }, "0,00%"],
    [{ monitoredMs: 3 * HOUR, downMs: HOUR }, "66,66%"],
    [{ monitoredMs: 10_000, downMs: 9_995 }, "0,05%"],
    // Critério 6: até 1 ms fora do ar em 30 dias tira o 100%.
    [{ monitoredMs: 30 * DAY, downMs: MINUTE }, "99,99%"],
    [{ monitoredMs: 30 * DAY, downMs: 1 }, "99,99%"],
    [{ monitoredMs: 0, downMs: 0 }, "Sem dados"],
  ])("%o vira %s", (availability, text) => {
    expect(formatPercent(availability)).toBe(text);
  });
});

test.each([
  [0, "menos de 1 min"],
  [59_999, "menos de 1 min"],
  [MINUTE, "1 min"],
  [2 * HOUR, "2 h"],
  [DAY + 3 * HOUR + 5 * MINUTE + 59_000, "1 d 3 h 5 min"],
  [30 * DAY - 1, "29 d 23 h 59 min"],
])("formatDuration(%i) é %s", (ms, text) => {
  expect(formatDuration(ms)).toBe(text);
});

describe("findOutages", () => {
  test("sem trechos ou sem falhas, não há quedas", () => {
    expect(findOutages([], 10)).toEqual([]);
    expect(
      findOutages([{ startedAt: 0, endedAt: 20, down: false }], 10),
    ).toEqual([]);
  });

  test("marca o tempo sem dados no meio, antes do fim e até agora", () => {
    const down = (startedAt: number, endedAt: number) => ({
      startedAt,
      endedAt,
      down: true,
    });
    const up = { startedAt: 40, endedAt: 50, down: false };
    expect(findOutages([down(0, 10), down(20, 40), up], 50)).toEqual([
      { startedAt: 0, endedAt: 40, hasGap: true },
    ]);
    expect(findOutages([down(0, 10), up], 50)).toEqual([
      { startedAt: 0, endedAt: 40, hasGap: true },
    ]);
    expect(findOutages([down(0, 40), up], 50)).toEqual([
      { startedAt: 0, endedAt: 40, hasGap: false },
    ]);
    expect(findOutages([down(0, 10)], 5)).toEqual([
      { startedAt: 0, endedAt: null, hasGap: false },
    ]);
    expect(findOutages([down(0, 10)], 11)).toEqual([
      { startedAt: 0, endedAt: null, hasGap: true },
    ]);
  });
});
