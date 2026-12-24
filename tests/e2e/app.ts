import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { test as base, expect, type Page } from "@playwright/test";
import { fakeService, type FakeService } from "../fake-service";
import {
  appLog,
  assertGuarded,
  assertLocalOnly,
  noteRefusal,
} from "../refusals";
import { openSession } from "../session";
import { tempDatabase } from "../temp-database";

export const START = ["node", "node_modules/next/dist/bin/next", "start"];

export type App = {
  url: string;
  stop: (signal?: NodeJS.Signals) => Promise<void>;
  output: () => string;
};

/** Anotações de rede de cada app do teste atual. */
let appLogs: string[] = [];
let apps = 0;

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, () => probe.close(() => resolve(true)));
  });
}

/** Porta livre a partir de 3100, em uma faixa separada para cada worker. */
async function freePort(): Promise<number> {
  // A verificação da proteção roda outro Playwright ao mesmo tempo, em outra faixa.
  const start = Number(process.env.FIRST_TEST_PORT ?? 3100);
  const first = start + base.info().parallelIndex * 50;
  for (let port = first; port < first + 50; port++) {
    if (await isFree(port)) return port;
  }
  throw new Error(`Nenhuma porta livre entre ${first} e ${first + 49}.`);
}

/**
 * Sobe o app em um processo próprio. DATABASE_PATH vazio equivale a ausente, e
 * os avisos ficam desligados se env não os ligar. output() devolve o que o app
 * escreveu no terminal. O app herda a proteção de tests/local-only.mjs.
 */
export async function startApp(
  databasePath: string,
  command: string[] = START,
  env: Record<string, string> = {},
): Promise<App> {
  const port = await freePort();
  const nodeOptions = [process.env.NODE_OPTIONS, env.NODE_OPTIONS];
  const log = appLog(`app-${++apps}`);
  appLogs.push(log);
  const [file = "", ...args] = command;
  const child = spawn(file, args, {
    detached: true,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: databasePath,
      ALERT_WEBHOOK_URL: "",
      NEXT_TELEMETRY_DISABLED: "1",
      ...env,
      NODE_OPTIONS: nodeOptions.filter(Boolean).join(" "),
      LOCAL_ONLY_LOG: log,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const closed = once(child, "close");

  const stop = async (signal: NodeJS.Signals = "SIGTERM") => {
    // Encerra o grupo inteiro, porque o pnpm sobe o Next como processo filho.
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      process.kill(-child.pid, signal);
    }
    await closed;
  };

  const url = `http://localhost:${port}`;
  const app = { url, stop, output: () => output };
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

/**
 * Espera a primeira falha de cada um dos count serviços e vence a espera da
 * confirmação, para o teste não levar mais 30 segundos.
 */
export async function skipConfirmation(databasePath: string, count = 1) {
  let skipped = 0;
  await expect
    .poll(
      () => {
        const database = new DatabaseSync(databasePath, { timeout: 5_000 });
        try {
          const skip = database.prepare(
            "UPDATE pending_failures SET confirm_at = 0 WHERE confirm_at > 0",
          );
          return (skipped += Number(skip.run().changes));
        } finally {
          database.close();
        }
      },
      { timeout: 15_000 },
    )
    .toBe(count);
}

/** Navegador sem sessão. */
export const anonymousTest = base.extend<
  {
    guard: void;
    databasePath: string;
    service: FakeService;
    app: App;
  },
  { refusingProxy: string }
>({
  /** Proxy que recusa e anota o que o navegador pede fora deste computador. */
  refusingProxy: [
    async ({}, provide) => {
      const proxy = createHttpServer((request, response) => {
        noteRefusal(new URL(request.url ?? "").host);
        response.writeHead(403).end();
      });
      // HTTPS e WebSocket pedem um túnel.
      proxy.on("connect", (request, socket) => {
        noteRefusal(request.url ?? "");
        socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      });
      proxy.listen(0, "127.0.0.1");
      await once(proxy, "listening");
      await provide(`127.0.0.1:${(proxy.address() as AddressInfo).port}`);
      proxy.closeAllConnections();
      proxy.close();
    },
    { scope: "worker" },
  ],
  /** Vale também para chromium.launch e browser.newContext dentro de um teste. */
  launchOptions: [
    async ({ launchOptions, refusingProxy }, provide) => {
      await provide({
        ...launchOptions,
        args: [
          ...(launchOptions.args ?? []),
          `--proxy-server=${refusingProxy}`,
          // Só estes endereços dispensam o proxy, como em tests/local-only.mjs.
          // <-loopback> tira as exceções que o Chromium cria sozinho, como
          // 169.254.0.0/16 e fe80::/10, que seriam barradas sem anotação.
          "--proxy-bypass-list=<-loopback>;localhost;127.0.0.0/8;[::1]",
          "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.*, EXCLUDE ::1",
          // O Chromium completo consulta o Google sobre os campos de formulário.
          "--autofill-server-url=http://127.0.0.1:9/",
          "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        ],
      });
    },
    { scope: "worker" },
  ],
  /** Todo teste falha se ele, o app ou o navegador tentar sair do computador. */
  guard: [
    async ({}, provide) => {
      appLogs = [];
      await provide();
      assertLocalOnly();
      appLogs.forEach(assertGuarded);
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

/** Endereço local em que nada escuta, para quando a verificação não importa. */
export const LOCAL_URL = "https://localhost:9/servico-exemplo";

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
  { name = "Serviço Exemplo", url = LOCAL_URL, interval = "5" } = {},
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
