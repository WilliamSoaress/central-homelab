import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": `${import.meta.dirname}/src` } },
  test: {
    include: ["tests/{unit,integration}/**/*.test.ts"],
    // Os testes não saem deste computador. --require alcança também os Workers.
    execArgv: ["--require=./tests/local-only.mjs"],
    setupFiles: ["tests/vitest-setup.ts"],
    // Os testes não dependem do webhook configurado no ambiente.
    env: { ALERT_WEBHOOK_URL: "" },
  },
});
