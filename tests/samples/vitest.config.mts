import { mergeConfig } from "vitest/config";
import suite from "../../vitest.config.mts";

// Exemplos que tentam sair do computador, com a mesma configuração da suíte.
// Todos devem falhar: tests/integration/local-only.test.ts confere.
const config = mergeConfig(suite, {});
config.test.include = ["tests/samples/node.ts"];
export default config;
