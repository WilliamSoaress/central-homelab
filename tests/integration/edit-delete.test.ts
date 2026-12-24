import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DELETE, PUT } from "@/app/api/services/[id]/route";
import * as admin from "@/lib/admin";
import type { Alert } from "@/lib/alerts";
import {
  createService,
  getHistory,
  getService,
  listServices,
  listStatuses,
  readPublicStatus,
  saveChecks,
} from "@/lib/db";
import { Notifier } from "@/lib/notifier";
import { Scheduler } from "@/lib/scheduler";
import type { Status } from "@/lib/service";
import { INVALID_CASES, LONGEST_URLS, VALID } from "../cases";
import { checksBetween, HOUR, MINUTE } from "../checks";
import { openSession } from "../session";
import { tempDatabase } from "../temp-database";

const NOW = Date.parse("2026-03-01T12:00:00Z");
const RUN = "execucao";
const GONE = { message: "Este serviço não existe mais." };
const KNOWN = {
  name: "Exemplo",
  url: "https://exemplo.example.test",
  intervalMinutes: 5,
};
const TABLES = [
  "alerts",
  "alerted_outages",
  "history",
  "last_checks",
  "url_edits",
  "pending_failures",
  "services",
];

let database: ReturnType<typeof tempDatabase>;
let cookie: string;
const running: { stop: () => void }[] = [];

beforeEach(() => {
  database = tempDatabase();
  vi.stubEnv("DATABASE_PATH", database.path);
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  cookie = openSession();
});

afterEach(() => {
  for (const part of running.splice(0)) part.stop();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  database.remove();
});

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

const context = (id: number | string) => ({
  params: Promise.resolve({ id: String(id) }),
});

function send(
  method: "PUT" | "DELETE",
  id: number | string,
  body?: string,
  headers: Record<string, string> = {},
) {
  const request = new Request(`http://localhost/api/services/${id}`, {
    method,
    headers: { "content-type": "application/json", cookie, ...headers },
    body,
  });
  return (method === "PUT" ? PUT : DELETE)(request, context(id));
}

function add(name: string, intervalMinutes = 5) {
  const url = `https://${name}.example.test`;
  return { ...createService({ name, url, intervalMinutes }), interval: intervalMinutes };
}

type Added = ReturnType<typeof add>;

/** O cadastro atual, como uma tela recém-aberta o mostra. */
const knownOf = (id: number) => getService(id) ?? KNOWN;

const deleteBody = (id: number) => JSON.stringify({ known: knownOf(id) });

const putBody = (id: number, input: object = VALID) =>
  JSON.stringify({ ...input, known: knownOf(id) });

async function edit(service: Added, change: object) {
  const { name, url, interval } = service;
  const body = putBody(service.id, { name, url, interval, ...change });
  const response = await send("PUT", service.id, body);
  expect(response.status).toBe(204);
}

async function remove(id: number) {
  expect((await send("DELETE", id, deleteBody(id))).status).toBe(204);
}

function query(sql: string) {
  const db = new DatabaseSync(database.path);
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

/** Tudo o que o banco guarda, de um serviço ou de todos. */
function dump(id?: number) {
  return TABLES.map((table) => {
    const key = table === "services" ? "id" : "service_id";
    return query(
      `SELECT * FROM ${table} ${id === undefined ? "" : `WHERE ${key} = ${id}`}`,
    );
  });
}

const statusOf = (id: number) => listStatuses(Date.now())[id];

function startScheduler(check: (url: string) => Promise<Status>) {
  const scheduler = new Scheduler(check, RUN);
  running.push(scheduler);
  scheduler.start();
}

function startNotifier(respond: () => Promise<boolean> = async () => true) {
  const sent: Alert[] = [];
  const notifier = new Notifier(
    RUN,
    { state: "on", url: "http://127.0.0.1:9/" },
    (_url, alert) => {
      sent.push(alert);
      return respond();
    },
  );
  running.push(notifier);
  notifier.start();
  return sent;
}

/** Verificações que só respondem quando o teste manda. */
function heldChecks() {
  const held: { url: string; respond: (status: Status) => void }[] = [];
  startScheduler(
    (url) => new Promise((respond) => held.push({ url, respond })),
  );
  return held;
}

/** Um serviço com queda, aviso pendente e histórico. */
function addBusy(name: string) {
  const service = add(name);
  saveChecks(
    [
      ...checksBetween(service.id, "up", NOW - HOUR, NOW - 5 * MINUTE, 5 * MINUTE),
      { serviceId: service.id, status: "down", checkedAt: NOW - MINUTE },
    ],
    RUN,
  );
  return service;
}

describe("critério 1: acesso", () => {
  test("sem sessão ou vindo de outro site, nada muda", async () => {
    const { id } = addBusy("protegido");
    const before = dump();
    const body = putBody(id);
    for (const [headers, status] of [
      [{ cookie: "" }, 401],
      [{ origin: "https://outro.example.test" }, 403],
      [{ "sec-fetch-site": "cross-site" }, 403],
    ] as const) {
      expect((await send("PUT", id, body, headers)).status).toBe(status);
      expect((await send("DELETE", id, body, headers)).status).toBe(status);
    }
    expect(dump()).toEqual(before);
  });

  test("a sessão é conferida na mesma transação que grava", () => {
    const { id } = addBusy("protegido");
    const before = dump();
    const tokens = ["valor-sem-sessao"];
    const service = { name: "Outro", url: VALID.url, intervalMinutes: 1 };
    expect(admin.updateServiceInSession(tokens, id, knownOf(id), service)).toBeNull();
    expect(admin.deleteServiceInSession(tokens, id, knownOf(id))).toBeNull();
    expect(dump()).toEqual(before);
  });
});

describe("critério 2: dados da edição", () => {
  test.each(INVALID_CASES)("recusa $title sem alterar", async ({ field, value }) => {
    const { id } = addBusy("exemplo");
    const before = dump();
    const response = await send(
      "PUT",
      id,
      putBody(id, { ...VALID, [field]: value }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      errors: { [field]: expect.stringMatching(/.+/) },
    });
    expect(dump()).toEqual(before);
  });

  test("recusa JSON inválido e envios que não são JSON", async () => {
    const { id } = add("exemplo");
    const before = dump();
    expect((await send("PUT", id, "{")).status).toBe(400);
    expect((await send("PUT", id, "null")).status).toBe(400);
    const text = { "content-type": "text/plain" };
    expect((await send("PUT", id, putBody(id), text)).status).toBe(415);
    expect((await send("DELETE", id, "{")).status).toBe(400);
    expect((await send("DELETE", id, deleteBody(id), text)).status).toBe(415);
    expect(dump()).toEqual(before);
  });

  test.each(LONGEST_URLS)("aceita $title", async ({ url }) => {
    const service = add("exemplo");
    await edit(service, { name: " Novo ", url, interval: "1440" });
    expect(listServices()).toMatchObject([
      { id: service.id, name: "Novo", url, intervalMinutes: 1440 },
    ]);
  });
});

describe("critério 3: só o nome ou o intervalo", () => {
  test("o nome não mexe em mais nada", async () => {
    const service = addBusy("exemplo");
    const before = dump().slice(0, -1);
    await edit(service, { name: "Outro nome" });
    expect(dump().slice(0, -1)).toEqual(before);
    expect(getHistory(service.id, NOW)?.name).toBe("Outro nome");
  });

  test.each([
    ["maior", 60],
    ["menor", 1],
  ])("intervalo %s mantém status e histórico", async (_title, interval) => {
    const service = addBusy("exemplo");
    const before = getHistory(service.id, NOW);
    await edit(service, { interval });
    expect(getHistory(service.id, NOW)).toEqual({
      ...before,
      reading: expect.anything(),
    });
  });

  test("o último resultado passa a valer pelo intervalo novo", async () => {
    const longer = add("maior", 1);
    const shorter = add("menor", 1440);
    saveChecks(
      [longer, shorter].map(({ id }) => ({
        serviceId: id,
        status: "up" as const,
        checkedAt: NOW - MINUTE,
      })),
    );
    await edit(longer, { interval: 60 });
    await edit(shorter, { interval: 1 });
    const later = listStatuses(NOW + 5 * HOUR);
    expect(later[longer.id]?.week.monitoredMs).toBe(120 * MINUTE);
    // Até 2 minutos depois da edição.
    expect(later[shorter.id]?.week.monitoredMs).toBe(3 * MINUTE);
  });

  test("um tempo sem dados que já passou não vira monitorado", async () => {
    const service = add("exemplo", 1);
    saveChecks([{ serviceId: service.id, status: "up", checkedAt: NOW - HOUR }]);
    const before = statusOf(service.id);
    expect(before?.week.monitoredMs).toBe(2 * MINUTE);
    await edit(service, { interval: 60 });
    expect(statusOf(service.id)).toEqual(before);
    saveChecks([{ serviceId: service.id, status: "up", checkedAt: NOW }]);
    expect(statusOf(service.id)?.week).toEqual(before?.week);
  });
});

describe("critério 4: troca da URL", () => {
  test("mantém o histórico e volta a aguardar até a próxima verificação", async () => {
    const service = addBusy("exemplo");
    const before = getHistory(service.id, NOW);
    expect(before?.totalOutages).toBe(1);
    await edit(service, { url: "https://nova.example.test" });

    expect(listServices()[0]?.lastCheck).toBeNull();
    const after = getHistory(service.id, NOW);
    expect(after).toMatchObject({
      outages: before?.outages,
      totalOutages: 1,
      status: { ...before?.status, status: null, checkedAt: null },
    });
    expect(readPublicStatus(NOW).services[0]?.status?.status).toBeNull();

    const checked: string[] = [];
    startScheduler(async (url) => {
      checked.push(url);
      return "up";
    });
    await wait(1_000);
    expect(checked).toEqual(["https://nova.example.test"]);
    expect(statusOf(service.id)?.status).toBe("up");
  });

  test("guarda no histórico um status que a fase 2 gravou sem ele", async () => {
    const service = add("exemplo");
    saveChecks([{ serviceId: service.id, status: "down", checkedAt: NOW - MINUTE }]);
    const db = new DatabaseSync(database.path);
    db.exec("DELETE FROM history");
    db.close();
    await edit(service, { url: "https://nova.example.test" });
    expect(getHistory(service.id, NOW)?.totalOutages).toBe(1);
  });

  test.each([
    ["trocada uma vez", ["https://nova.example.test"]],
    ["trocada e devolvida", ["https://nova.example.test", "https://exemplo.example.test"]],
  ])("ignora a verificação antiga em andamento, com a URL %s", async (_title, urls) => {
    const service = add("exemplo");
    const held = heldChecks();
    await wait(1_000);
    expect(held).toHaveLength(1);
    for (const url of urls) await edit(service, { url });

    held[0]?.respond("down");
    await wait(0);
    expect(statusOf(service.id)).toBeUndefined();
    expect(dump(service.id).slice(0, 4)).toEqual([[], [], [], []]);

    // A verificação da URL atual começa em seguida.
    expect(held.map(({ url }) => url)).toEqual([service.url, urls.at(-1)]);
    held[1]?.respond("up");
    await wait(0);
    expect(statusOf(service.id)?.status).toBe("up");
  });

  test("mudar só o nome não descarta a verificação em andamento", async () => {
    const service = add("exemplo");
    const held = heldChecks();
    await wait(0);
    await edit(service, { name: "Outro" });
    held[0]?.respond("up");
    await wait(0);
    expect(statusOf(service.id)?.status).toBe("up");
  });

  test("uma queda avisada segue até a volta, sem repetir o aviso", async () => {
    const service = addBusy("exemplo");
    const sent = startNotifier();
    await wait(1_000);
    expect(sent).toHaveLength(1);
    const startedAt = sent[0]?.startedAt;

    await edit(service, { url: "https://nova.example.test" });
    saveChecks([{ serviceId: service.id, status: "down", checkedAt: Date.now() }], RUN);
    await wait(2_000);
    expect(sent).toHaveLength(1);
    await edit(service, { url: "https://outra.example.test" });
    const endedAt = Date.now();
    saveChecks([{ serviceId: service.id, status: "up", checkedAt: endedAt }], RUN);
    await wait(2_000);

    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ startedAt, endedAt });
    expect(getHistory(service.id, Date.now())?.outages).toMatchObject([
      { startedAt, endedAt },
    ]);
  });

  test("uma queda que não foi avisada continua sem aviso", async () => {
    const service = add("exemplo");
    const check = (status: Status, checkedAt: number, run: string | null) =>
      saveChecks([{ serviceId: service.id, status, checkedAt }], run);
    check("down", NOW - MINUTE, null);
    await edit(service, { url: "https://nova.example.test" });
    check("down", NOW, RUN);
    check("up", NOW + MINUTE, RUN);
    expect(query("SELECT * FROM alerts")).toEqual([]);
  });

  test("uma queda avisada que já terminou não gera outra volta", async () => {
    const service = addBusy("exemplo");
    // Uma versão sem avisos viu a volta e não fechou a queda avisada.
    const db = new DatabaseSync(database.path);
    db.exec(`DELETE FROM alerts;
      UPDATE last_checks SET status = 'up', checked_at = ${NOW - 1_000}`);
    db.close();
    await edit(service, { url: "https://nova.example.test" });
    saveChecks([{ serviceId: service.id, status: "up", checkedAt: NOW }], RUN);
    expect(query("SELECT * FROM alerts")).toEqual([]);
  });
});

describe("critérios 6, 7 e 9: exclusão", () => {
  test("apaga tudo do serviço", async () => {
    const service = addBusy("exemplo");
    await edit(service, { url: "https://nova.example.test" });
    await remove(service.id);
    expect(dump(service.id)).toEqual(TABLES.map(() => []));
    expect(getHistory(service.id, NOW)).toBeNull();
    expect(readPublicStatus(NOW).services).toEqual([]);
    expect(add("seguinte").id).toBeGreaterThan(service.id);
  });

  test("descarta o aviso pendente e o que aguarda nova tentativa", async () => {
    const waiting = addBusy("tentativa");
    const sent = startNotifier(async () => false);
    await wait(1_000);
    expect(sent).toHaveLength(1);
    await remove(waiting.id);

    const pending = addBusy("pendente");
    await remove(pending.id);
    await wait(2 * HOUR);
    expect(sent).toHaveLength(1);
  });

  test("um envio em andamento não deixa sair o aviso seguinte", async () => {
    const service = addBusy("exemplo");
    let finish: (delivered: boolean) => void = () => {};
    const sent = startNotifier(() => new Promise((resolve) => (finish = resolve)));
    saveChecks([{ serviceId: service.id, status: "up", checkedAt: NOW }], RUN);
    await wait(1_000);
    expect(sent).toHaveLength(1);

    await remove(service.id);
    finish(false);
    await wait(2 * HOUR);
    expect(sent).toHaveLength(1);
    expect(query("SELECT * FROM alerts")).toEqual([]);
  });

  test.each(["up", "down"] as const)(
    "uma verificação em andamento que termina em %s não recria nada",
    async (status) => {
      const service = add("exemplo");
      const held = heldChecks();
      await wait(0);
      expect(held).toHaveLength(1);
      await remove(service.id);
      held[0]?.respond(status);
      await wait(MINUTE);
      expect(held).toHaveLength(1);
      expect(dump()).toEqual(TABLES.map(() => []));
    },
  );
});

test("critério 8: editar e excluir não alteram os outros serviços", async () => {
  const other = addBusy("vizinho");
  const target = addBusy("exemplo");
  const before = dump(other.id);
  await edit(target, { name: "Outro", interval: 60 });
  await edit(target, { url: "https://nova.example.test" });
  expect(dump(other.id)).toEqual(before);
  await remove(target.id);
  expect(dump(other.id)).toEqual(before);
});

describe("tela desatualizada", () => {
  test.each([
    ["nome", { name: "Produção" }],
    ["URL", { url: "https://nova.example.test" }],
    ["intervalo", { interval: 60 }],
  ])("com outro %s, recusa editar e excluir sem alterar", async (_title, change) => {
    const service = addBusy("exemplo");
    const stale = putBody(service.id, { ...VALID, name: "Da outra aba" });
    await edit(service, change);
    const before = dump();
    for (const method of ["PUT", "DELETE"] as const) {
      const response = await send(method, service.id, stale);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        message: expect.stringContaining("foi alterado em outro lugar"),
      });
    }
    expect(dump()).toEqual(before);
    await remove(service.id);
  });

  test("repetir um envio que já foi gravado não é recusado", async () => {
    const { id } = addBusy("exemplo");
    const body = putBody(id);
    expect((await send("PUT", id, body)).status).toBe(204);
    const before = dump();
    expect((await send("PUT", id, body)).status).toBe(204);
    expect(dump()).toEqual(before);
  });

  test.each([
    undefined,
    null,
    "texto",
    {},
    { name: "Exemplo", url: "https://exemplo.example.test" },
  ])("exige o cadastro que estava na tela: %j", async (known) => {
    const { id } = addBusy("exemplo");
    const before = dump();
    const body = JSON.stringify({ ...VALID, known });
    expect((await send("PUT", id, body)).status).toBe(400);
    expect((await send("DELETE", id, body)).status).toBe(400);
    expect(dump()).toEqual(before);
  });
});

describe("critério 10: erros", () => {
  test.each(["99", "0", "abc", "1.5", "9".repeat(20)])(
    "o serviço %s não existe",
    async (id) => {
      addBusy("exemplo");
      const before = dump();
      for (const response of [
        await send("PUT", id, JSON.stringify({ ...VALID, known: KNOWN })),
        await send("DELETE", id, JSON.stringify({ known: KNOWN })),
      ]) {
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual(GONE);
      }
      expect(dump()).toEqual(before);
    },
  );

  test("banco sem escrita: informa sem expor detalhes e não altera", async () => {
    const { id } = addBusy("exemplo");
    const before = dump();
    const body = putBody(id);
    chmodSync(database.path, 0o444);
    const saved = await send("PUT", id, body);
    const deleted = await send("DELETE", id, body);
    chmodSync(database.path, 0o644);

    expect([saved.status, deleted.status]).toEqual([500, 500]);
    expect(await saved.json()).toEqual({
      message: "Não foi possível salvar o serviço. Tente novamente.",
    });
    expect(await deleted.json()).toEqual({
      message: "Não foi possível excluir o serviço. Tente novamente.",
    });
    expect(dump()).toEqual(before);
  });

  test("uma falha no meio desfaz o que já tinha mudado", async () => {
    const { id } = addBusy("exemplo");
    // Falham no último comando da exclusão e no da troca de URL.
    const db = new DatabaseSync(database.path);
    db.exec(`
      CREATE TRIGGER no_delete BEFORE DELETE ON services
        BEGIN SELECT raise(ABORT, 'falha ficticia'); END;
      CREATE TRIGGER no_edit BEFORE INSERT ON url_edits
        BEGIN SELECT raise(ABORT, 'falha ficticia'); END;`);
    db.close();
    const before = dump();
    expect((await send("PUT", id, putBody(id))).status).toBe(500);
    expect((await send("DELETE", id, deleteBody(id))).status).toBe(500);
    expect(dump()).toEqual(before);
  });
});
