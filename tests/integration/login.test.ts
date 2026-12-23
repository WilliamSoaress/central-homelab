import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { POST as loginRoute } from "@/app/api/login/route";
import { POST as logoutRoute } from "@/app/api/logout/route";
import { POST as servicesRoute } from "@/app/api/services/route";
import { hasSession } from "@/lib/access";
import { hasPassword, setPassword } from "@/lib/admin";
import {
  createService,
  getHistory,
  listServices,
  saveChecks,
} from "@/lib/db";
import { passwordError } from "@/lib/password";
import { VALID } from "../cases";
import { openSession, PASSWORD } from "../session";
import { tempDatabase } from "../temp-database";

const OTHER_PASSWORD = "outra senha ficticia";
const DAY = 24 * 60 * 60_000;

let database: ReturnType<typeof tempDatabase>;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  database = tempDatabase();
  vi.stubEnv("DATABASE_PATH", database.path);
  log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  // Só a data é controlada, para os cálculos da senha seguirem normais.
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  database.remove();
});

function request(path: string, body?: unknown, headers: HeadersInit = {}) {
  const text = body === undefined ? "" : JSON.stringify(body);
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(text)),
      ...headers,
    },
    body: text || undefined,
  });
}

const login = (password: unknown, headers?: HeadersInit) =>
  loginRoute(request("/api/login", { password }, headers));

const cookieOf = (response: Response) =>
  response.headers.get("set-cookie")?.split(";")[0] ?? "";

async function enter(password = PASSWORD): Promise<string> {
  const response = await login(password);
  expect(response.status).toBe(204);
  return cookieOf(response);
}

const messageOf = async (response: Response) =>
  ((await response.json()) as { message: string }).message;

function query(sql: string) {
  const db = new DatabaseSync(database.path);
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

/** Executa pnpm set-password em um terminal de verdade e responde aos pedidos. */
async function runCommand(answers: string[]) {
  const child = spawn("script", ["-qec", "pnpm set-password", "/dev/null"], {
    env: { ...process.env, DATABASE_PATH: database.path },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const prompts = ["Nova senha", "Repita a senha"];
  let output = "";
  let sent = 0;
  child.stdout.on("data", (chunk) => {
    output += chunk;
    const prompt = prompts[sent];
    if (prompt && output.includes(prompt) && sent < answers.length) {
      child.stdin.write(`${answers[sent++]}\r`);
    }
  });
  const code = await new Promise((resolve) => child.once("close", resolve));
  return { code, output };
}

describe("comando set-password", () => {
  test("critérios 1, 3 e 7: define em banco novo, troca, encerra sessões e libera o login", async () => {
    const first = await runCommand([PASSWORD, PASSWORD]);
    expect(first.code, first.output).toBe(0);
    expect(first.output).toContain("Senha definida");
    expect(first.output).not.toContain(PASSWORD);
    const cookie = await enter();
    for (let i = 0; i < 5; i++) await login("senha ficticia errada");
    expect((await login(PASSWORD)).status).toBe(429);

    const second = await runCommand([OTHER_PASSWORD, OTHER_PASSWORD]);
    expect(second.code, second.output).toBe(0);
    expect(hasSession(cookie)).toBe(false);
    expect((await login(PASSWORD)).status).toBe(401);
    await enter(OTHER_PASSWORD);
  }, 30_000);

  test("critério 2: recusa senha curta, longa ou repetida errada e mantém a anterior", async () => {
    await setPassword(PASSWORD);
    const cases = [
      [["a".repeat(11)], "de 12 a 128 caracteres"],
      [["a".repeat(129)], "de 12 a 128 caracteres"],
      [[OTHER_PASSWORD, `${OTHER_PASSWORD}!`], "não são iguais"],
    ] as const;
    const results = await Promise.all(
      cases.map(([answers]) => runCommand([...answers])),
    );
    results.forEach(({ code, output }, index) => {
      expect(code).toBe(1);
      expect(output).toContain(cases[index]?.[1]);
      expect(output).toContain("A senha não foi alterada.");
    });
    await enter();
  }, 30_000);
});

test("critério 2: limites da senha, com todos os caracteres considerados", async () => {
  expect(passwordError("a".repeat(11))).toBeDefined();
  expect(passwordError("a".repeat(12))).toBeUndefined();
  expect(passwordError("a".repeat(128))).toBeUndefined();
  expect(passwordError("a".repeat(129))).toBeDefined();

  await setPassword(`${"a".repeat(127)}b`);
  expect((await login(`${"a".repeat(127)}c`)).status).toBe(401);
  expect((await login("a".repeat(127))).status).toBe(401);
  await enter(`${"a".repeat(127)}b`);
});

test("a mesma senha acentuada vale nas duas formas Unicode", async () => {
  await setPassword("sessão fictícia".normalize("NFD"));
  await enter("sessão fictícia".normalize("NFC"));
});

test("critério 4: o banco não guarda a senha nem valor que sirva de sessão", async () => {
  await setPassword(PASSWORD);
  const [first] = query("SELECT password_hash FROM admin");
  await setPassword(PASSWORD);
  const [second] = query("SELECT password_hash FROM admin");
  expect(first).not.toEqual(second);
  expect(query("SELECT * FROM admin")).toHaveLength(1);

  const token = (await enter()).split("=")[1] ?? "";
  expect(token).toHaveLength(43);
  const content = readFileSync(database.path);
  expect(content.includes(PASSWORD)).toBe(false);
  expect(content.includes(token)).toBe(false);
  for (const row of query("SELECT * FROM sessions")) {
    expect(hasSession(`homelab_session=${String(row.token_hash)}`)).toBe(false);
  }
});

test("critério 5: sem senha definida, ninguém entra", async () => {
  expect(hasPassword()).toBe(false);
  for (const password of [PASSWORD, "undefined", "null"]) {
    const response = await login(password);
    expect(response.status).toBe(503);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await messageOf(response)).toContain("Defina a senha no servidor");
  }
});

test("critério 6: senha errada, vazia ou de outro tipo não entra", async () => {
  await setPassword(PASSWORD);
  for (const [password, status, message] of [
    ["senha ficticia errada", 401, "Senha incorreta."],
    [`${PASSWORD} `, 401, "Senha incorreta."],
    ["", 400, "Informe a senha."],
    [undefined, 400, "Informe a senha."],
    [{ $ne: null }, 400, "Informe a senha."],
    ["a".repeat(5_000), 413, "grandes demais"],
  ] as const) {
    const response = await login(password);
    expect(response.status).toBe(status);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await messageOf(response)).toContain(message);
  }
});

describe("critério 7: limite de tentativas", () => {
  test("bloqueia após 5 erros, libera em 1 minuto e não afeta sessões abertas", async () => {
    await setPassword(PASSWORD);
    const cookie = await enter();
    for (let i = 0; i < 5; i++) expect((await login("errada")).status).toBe(401);

    vi.setSystemTime(Date.now() + 59_000);
    const refused = await login(PASSWORD);
    expect(refused.status).toBe(429);
    expect(await messageOf(refused)).toContain("Espere 1 minuto");
    expect(hasSession(cookie)).toBe(true);

    vi.setSystemTime(Date.now() + 1_000);
    await enter();
  });

  test("um acerto zera a contagem", async () => {
    await setPassword(PASSWORD);
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 4; i++) expect((await login("errada")).status).toBe(401);
      await enter();
    }
  });

  test("depois da espera, são necessários outros 5 erros", async () => {
    await setPassword(PASSWORD);
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 5; i++) expect((await login("errada")).status).toBe(401);
      expect((await login("errada")).status).toBe(429);
      vi.setSystemTime(Date.now() + 60_000);
    }
  });

  test("tentativas simultâneas não passam do limite", async () => {
    await setPassword(PASSWORD);
    const responses = await Promise.all(
      Array.from({ length: 12 }, () => login("senha ficticia errada")),
    );
    const statuses = responses.map(({ status }) => status);
    expect(statuses.filter((status) => status === 401)).toHaveLength(5);
    expect(statuses.filter((status) => status === 429)).toHaveLength(7);
  });

  test("um relógio que volta não prolonga a espera", async () => {
    await setPassword(PASSWORD);
    for (let i = 0; i < 5; i++) await login("errada");
    vi.setSystemTime(Date.now() - DAY);
    await enter();
  });
});

test("critério 8: sair encerra só aquela sessão, também no servidor", async () => {
  await setPassword(PASSWORD);
  const [cookie, other] = [await enter(), await enter()];
  const response = logoutRoute(request("/api/logout", undefined, { cookie }));
  expect(response.status).toBe(204);
  expect(response.headers.getSetCookie()).toHaveLength(2);
  for (const value of response.headers.getSetCookie()) {
    expect(value).toContain("Max-Age=0");
  }
  expect(hasSession(cookie)).toBe(false);
  expect(hasSession(other)).toBe(true);
});

test.each<[string, (cookie: string) => unknown]>([
  ["a troca da senha", () => setPassword(OTHER_PASSWORD)],
  [
    "a saída",
    (cookie) => logoutRoute(request("/api/logout", undefined, { cookie })),
  ],
])(
  "critérios 3, 8, 10 e 12: %s durante um cadastro impede a gravação",
  async (_title, endSessions) => {
    await setPassword(PASSWORD);
    const cookie = await enter();
    const existing = createService({
      name: "Existente",
      url: VALID.url,
      intervalMinutes: 5,
    });

    // O envio começa com a sessão válida e só termina depois que ela acaba.
    let send = () => {};
    const waiting = Promise.withResolvers<void>();
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          send = () => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(VALID)));
            controller.close();
          };
          waiting.resolve();
        },
      },
      // Sem adiantar a leitura: pull só é chamado quando a rota lê o corpo.
      { highWaterMark: 0 },
    );
    const pending = servicesRoute(
      new Request("http://localhost/api/services", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body,
        // Exigido pelo Node, mas ausente dos tipos do navegador.
        ...{ duplex: "half" },
      }),
    );
    await waiting.promise;
    await endSessions(cookie);
    send();

    const response = await pending;
    expect(response.status).toBe(401);
    expect(await messageOf(response)).toBe("Entre para continuar.");
    expect(listServices().map(({ id }) => id)).toEqual([existing.id]);
  },
);

test("critério 10: a sessão é conferida na mesma transação que grava", async () => {
  const cookie = openSession();
  // Outra conexão encerra as sessões, mas só confirma depois que o cadastro já
  // passou pela primeira conferência e espera a vez dele de gravar.
  const other = new Worker(
    `const { parentPort, workerData } = require("node:worker_threads");
     const { DatabaseSync } = require("node:sqlite");
     const db = new DatabaseSync(workerData, { timeout: 5000 });
     db.exec("BEGIN IMMEDIATE; DELETE FROM sessions");
     parentPort.postMessage("pronto");
     setTimeout(() => { db.exec("COMMIT"); db.close(); }, 500);`,
    { eval: true, workerData: database.path },
  );
  const ended = once(other, "exit");
  await once(other, "message");
  expect(hasSession(cookie)).toBe(true);

  const response = await servicesRoute(
    request("/api/services", VALID, { cookie }),
  );
  expect(response.status).toBe(401);
  expect(listServices()).toEqual([]);
  expect(await ended).toEqual([0]);
});

test("critério 9: a sessão vale 7 dias, nem mais nem menos", async () => {
  await setPassword(PASSWORD);
  const start = Date.now();
  const cookie = await enter();
  const later = Date.now();
  vi.setSystemTime(start + 7 * DAY - 1);
  expect(hasSession(cookie)).toBe(true);
  vi.setSystemTime(later + 7 * DAY);
  expect(hasSession(cookie)).toBe(false);

  // A entrada seguinte descarta do banco as sessões vencidas.
  await enter();
  expect(query("SELECT * FROM sessions")).toHaveLength(1);
});

describe("critério 13: requisições de outro site", () => {
  const FOREIGN = [
    { origin: "https://malicioso.example.test", host: "localhost" },
    { origin: "http://localhost:9999", host: "localhost" },
    { origin: "null", host: "localhost" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
  ] as Record<string, string>[];

  test.each(FOREIGN)("recusa cadastro, login e logout com %j", async (headers) => {
    await setPassword(PASSWORD);
    const cookie = await enter();
    const signed = { ...headers, cookie };
    const responses = [
      await servicesRoute(request("/api/services", VALID, signed)),
      await login(PASSWORD, headers),
      logoutRoute(request("/api/logout", undefined, signed)),
    ];
    for (const response of responses) {
      expect(response.status).toBe(403);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
    expect(listServices()).toEqual([]);
    expect(hasSession(cookie)).toBe(true);
  });

  test.each([
    { origin: "http://localhost", host: "localhost" },
    { "sec-fetch-site": "same-origin" },
    // Um proxy pode trocar o Host e informar o original à parte.
    {
      origin: "https://painel.example.test",
      host: "127.0.0.1:3100",
      "x-forwarded-host": "painel.example.test",
    },
  ] as Record<string, string>[])("aceita o próprio site com %j", async (headers) => {
    await setPassword(PASSWORD);
    expect((await login(PASSWORD, headers)).status).toBe(204);
  });
});

test("critério 14: proteções do cookie em HTTP e em HTTPS", async () => {
  await setPassword(PASSWORD);
  const plain = (await login(PASSWORD)).headers.get("set-cookie");
  expect(plain).toMatch(/^homelab_session=/);
  expect(plain).toContain("; Path=/; Max-Age=604800; HttpOnly; SameSite=Strict");
  expect(plain).not.toContain("Secure");

  for (const headers of [
    { "x-forwarded-proto": "https" },
    { origin: "https://painel.example.test", "sec-fetch-site": "same-origin" },
  ] as Record<string, string>[]) {
    const response = await login(PASSWORD, headers);
    expect(response.headers.get("set-cookie")).toMatch(
      /^__Host-homelab_session=.+; Path=\/; .*HttpOnly; SameSite=Strict; Secure$/,
    );
    expect(hasSession(cookieOf(response))).toBe(true);
  }
});

test("critério 20: banco sem escrita não deixa entrar nem expõe detalhes", async () => {
  await setPassword(PASSWORD);
  const cookie = await enter();
  chmodSync(database.path, 0o444);
  for (const response of [
    await login(PASSWORD),
    logoutRoute(request("/api/logout", undefined, { cookie })),
  ]) {
    expect(response.status).toBe(500);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await messageOf(response)).toMatch(
      /^Não foi possível (entrar|sair) agora\. Tente novamente\.$/,
    );
  }
  expect(log).toHaveBeenCalledWith(expect.stringContaining("readonly"));
  expect(JSON.stringify(log.mock.calls)).not.toContain(PASSWORD);
  expect(query("SELECT * FROM sessions")).toHaveLength(1);
});

test("critério 22: banco da fase 4 só precisa da senha e mantém os dados", async () => {
  const { id } = createService({ name: "Antigo", url: VALID.url, intervalMinutes: 5 });
  const now = Date.now();
  saveChecks([{ serviceId: id, status: "down", checkedAt: now - 60_000 }]);
  const db = new DatabaseSync(database.path);
  db.exec(`
    DROP TABLE admin;
    DROP TABLE sessions;
    INSERT INTO alerted_outages (service_id, started_at)
      VALUES (${id}, ${now - 60_000});
  `);
  const tables = ["services", "last_checks", "history", "alerts", "alerted_outages"];
  const dump = () => tables.map((table) => query(`SELECT * FROM ${table}`));
  db.close();
  const before = dump();
  expect(before[4]).toHaveLength(1);

  expect(hasPassword()).toBe(false);
  await setPassword(PASSWORD);
  expect(hasSession(await enter())).toBe(true);
  expect(dump()).toEqual(before);
  expect(getHistory(id, now)?.totalOutages).toBe(1);
});

test("cookie repetido: vale se algum dos valores for uma sessão", () => {
  expect(hasSession(`homelab_session=velho; ${openSession()}`)).toBe(true);
  expect(hasSession("homelab_session=; homelab_session")).toBe(false);
});
