import { afterAll, afterEach } from "vitest";
import { assertLocalOnly, removeLogs } from "./refusals";

// Vale para todos os testes unitários e de integração (vitest.config.mts).
afterEach(assertLocalOnly);
afterAll(() => {
  assertLocalOnly();
  removeLogs();
});
