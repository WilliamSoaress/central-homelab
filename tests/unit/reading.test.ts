import { expect, test } from "vitest";
import { markReading, replaces } from "@/lib/reading";

test("uma leitura antiga não substitui uma mais nova", () => {
  const first = markReading();
  const second = markReading();
  expect(replaces(second, first)).toBe(true);
  expect(replaces({ server: 1, at: 10 }, { server: 1, at: 20 })).toBe(false);
});

test("depois de reiniciar o app, vale a leitura do novo processo", () => {
  expect(replaces({ server: 2, at: 10 }, { server: 1, at: 20 })).toBe(true);
  // Também quando o relógio recuou antes do reinício.
  expect(replaces({ server: 0, at: 10 }, { server: 1, at: 20 })).toBe(true);
});
