import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": `${import.meta.dirname}/src` } },
  test: {
    include: ["tests/{unit,integration}/**/*.test.ts"],
    // Os testes não dependem do webhook configurado no ambiente.
    env: { ALERT_WEBHOOK_URL: "" },
  },
});
