import suite from "../../playwright.config";

// Exemplos que tentam sair do computador, com a mesma configuração da suíte.
// Todos devem falhar: tests/e2e/local-only.spec.ts confere.
const config = { ...suite, testDir: ".", testMatch: "browser.ts", workers: 1 };
export default config;
