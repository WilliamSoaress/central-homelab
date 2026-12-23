import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { test as base, expect, type Page } from "@playwright/test";
import { tempDatabase } from "../temp-database";

const START = ["node", "node_modules/next/dist/bin/next", "start"];

export type App = { url: string; stop: () => Promise<void> };

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, () => probe.close(() => resolve(true)));
  });
}

/** Porta livre a partir de 3100, em uma faixa separada para cada worker. */
async function freePort(): Promise<number> {
  const first = 3100 + base.info().parallelIndex * 50;
  for (let port = first; port < first + 50; port++) {
    if (await isFree(port)) return port;
  }
  throw new Error(`Nenhuma porta livre entre ${first} e ${first + 49}.`);
}

/** Sobe o app em um processo próprio. DATABASE_PATH vazio equivale a ausente. */
export async function startApp(
  databasePath: string,
  command: string[] = START,
  env: Record<string, string> = {},
): Promise<App> {
  const port = await freePort();
  const [file = "", ...args] = command;
  const child = spawn(file, args, {
    detached: true,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: databasePath,
      NEXT_TELEMETRY_DISABLED: "1",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const closed = once(child, "close");

  const stop = async () => {
    // Encerra o grupo inteiro, porque o pnpm sobe o Next como processo filho.
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      process.kill(-child.pid, "SIGTERM");
    }
    await closed;
  };

  const url = `http://localhost:${port}`;
  try {
    await expect(async () => {
      expect(child.exitCode, output).toBeNull();
      expect((await fetch(url)).status).toBe(200);
    }).toPass({ timeout: 25_000, intervals: [100] });
  } catch (error) {
    await stop();
    throw new Error(`O app não iniciou.\n${output}`, { cause: error });
  }
  return { url, stop };
}

export const test = base.extend<{ databasePath: string; app: App }>({
  databasePath: async ({}, provide) => {
    const database = tempDatabase();
    await provide(database.path);
    database.remove();
  },
  app: async ({ databasePath }, provide) => {
    const app = await startApp(databasePath);
    await provide(app);
    await app.stop();
  },
});

export { expect };

export function form(page: Page) {
  return {
    name: page.getByLabel("Nome"),
    url: page.getByLabel("URL"),
    interval: page.getByLabel("Intervalo de verificação (minutos)"),
    save: page.getByRole("button", { name: "Salvar" }),
  };
}

export const items = (page: Page) => page.getByRole("listitem");

export const emptyMessage = (page: Page) =>
  page.getByText("Ainda não há nenhum serviço cadastrado.");

export async function fill(
  page: Page,
  { name = "Serviço Exemplo", url = "https://servico.example.test", interval = "5" } = {},
) {
  const fields = form(page);
  await fields.name.fill(name);
  await fields.url.fill(url);
  await fields.interval.fill(interval);
}

export async function register(page: Page, name: string) {
  await fill(page, { name });
  await form(page).save.click();
  await expect(items(page).filter({ hasText: name })).toBeVisible();
}
