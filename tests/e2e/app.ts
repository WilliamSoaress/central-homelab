import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { test as base, expect, type Page } from "@playwright/test";
import { fakeService, type FakeService } from "../fake-service";
import { openSession } from "../session";
import { tempDatabase } from "../temp-database";

export const START = ["node", "node_modules/next/dist/bin/next", "start"];

export type App = {
  url: string;
  stop: () => Promise<void>;
  output: () => string;
};

/** Apps do teste atual, se ele só aceita conexões locais. Senão, nulo. */
let guarded: App[] | null = null;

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

/**
 * Sobe o app em um processo próprio. DATABASE_PATH ou webhook vazio equivale a
 * ausente. output() devolve o que o app escreveu no terminal. fixedNow para o
 * relógio do servidor nesse instante.
 */
export async function startApp(
  databasePath: string,
  command: string[] = START,
  webhook = "",
  fixedNow?: number,
): Promise<App> {
  const port = await freePort();
  const preloads = [
    ...(guarded ? ["--import ./tests/local-only.mjs"] : []),
    ...(fixedNow === undefined ? [] : ["--import ./tests/fixed-clock.mjs"]),
  ];
  const [file = "", ...args] = command;
  const child = spawn(file, args, {
    detached: true,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: databasePath,
      ALERT_WEBHOOK_URL: webhook,
      NEXT_TELEMETRY_DISABLED: "1",
      ...(preloads.length > 0 && { NODE_OPTIONS: preloads.join(" ") }),
      ...(fixedNow !== undefined && { TEST_NOW: String(fixedNow) }),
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
  const app = { url, stop, output: () => output };
  guarded?.push(app);
  try {
    await expect(async () => {
      expect(child.exitCode, output).toBeNull();
      expect((await fetch(url)).status).toBe(200);
    }).toPass({ timeout: 25_000, intervals: [100] });
  } catch (error) {
    await stop();
    throw new Error(`O app não iniciou.\n${output}`, { cause: error });
  }
  return app;
}

/** Usa o banco do teste diretamente, sem passar pelo app. */
export async function inDatabase<T>(
  databasePath: string,
  run: () => T | Promise<T>,
): Promise<T> {
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = databasePath;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
  }
}

/** Navegador sem sessão. */
export const anonymousTest = base.extend<{
  localOnly: boolean;
  guard: void;
  databasePath: string;
  service: FakeService;
  app: App;
}>({
  /** Com test.use({ localOnly: true }), o teste falha se o app sair da máquina. */
  localOnly: [false, { option: true }],
  guard: [
    async ({ localOnly }, provide) => {
      const apps: App[] = [];
      guarded = localOnly ? apps : null;
      await provide();
      guarded = null;
      for (const { output } of apps) {
        expect(output()).toContain("[local-only] ativa");
        expect(output()).not.toContain("[local-only] recusada");
      }
    },
    { auto: true },
  ],
  /** Serviço falso local que responde 200. */
  service: async ({}, provide) => {
    const service = await fakeService((_request, response) => response.end("ok"));
    await provide(service);
    await service.close();
  },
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

/** Navegador com a sessão do administrador já aberta. */
export const test = anonymousTest.extend({
  context: async ({ context, databasePath }, provide) => {
    const cookie = await inDatabase(databasePath, openSession);
    const [name = "", value = ""] = cookie.split("=");
    // Um cookie de localhost vale para todas as portas.
    await context.addCookies([{ name, value, url: "http://localhost" }]);
    await provide(context);
  },
});

export { expect };

/** Cadastra direto pela API, com a sessão do navegador. */
export async function create(page: Page, app: App, name: string, url: string) {
  const response = await page.request.post(`${app.url}/api/services`, {
    data: { name, url, interval: "1" },
  });
  expect(response.status()).toBe(201);
}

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
