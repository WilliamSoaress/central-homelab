// Carregado no processo do app: o relógio do servidor recua 1 hora assim que o
// arquivo TEST_CLOCK_BACK existe. Os temporizadores seguem normais.
import { existsSync } from "node:fs";

const realNow = Date.now;
Date.now = () =>
  realNow() - (existsSync(process.env.TEST_CLOCK_BACK) ? 3_600_000 : 0);
