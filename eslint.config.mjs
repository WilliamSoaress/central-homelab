import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig([
  ...nextVitals,
  ...nextTypescript,
  {
    // A navegação interna do Next.js guarda a página aberta, e "voltar" a
    // mostraria sem conferir a sessão. Um link comum sempre passa pelo servidor.
    rules: {
      "@next/next/no-html-link-for-pages": "off",
      "no-restricted-imports": [
        "error",
        { name: "next/link", message: "Use <a>: veja o motivo em eslint.config.mjs." },
      ],
    },
  },
  {
    // O test do Playwright não reprova uma tentativa de sair do computador.
    files: ["tests/e2e/**"],
    ignores: ["tests/e2e/app.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          name: "@playwright/test",
          allowImportNames: ["chromium", "Page", "Route"],
          message: "Importe test de tests/e2e/app.ts.",
        },
      ],
    },
  },
  globalIgnores([
    ".next/**",
    "next-env.d.ts",
    "playwright-report/**",
    "test-results/**",
  ]),
]);
