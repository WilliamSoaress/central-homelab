import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Alert } from "@/lib/alerts";
import {
  createService,
  deleteService,
  getHistory,
  getService,
  listStatuses,
  readPublicStatus,
  saveChecks,
  transaction,
  updateService,
  withAlerts,
} from "@/lib/db";
import { Notifier } from "@/lib/notifier";
import { Scheduler } from "@/lib/scheduler";
import type { NewService, Status } from "@/lib/service";
import { checksBetween, HOUR, MINUTE } from "../checks";
import { tempDatabase } from "../temp-database";

const SECOND = 1_000;
const NOW = Date.parse("2026-03-01T12:00:00Z");

let database: ReturnType<typeof tempDatabase>;
let runs = 0;
const running: { stop: () => void }[] = [];

beforeEach(() => {
  database = tempDatabase();
  vi.stubEnv("DATABASE_PATH", database.path);
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
});

afterEach(() => {
  stopApp();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  database.remove();
});

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function stopApp() {
  for (const part of running.splice(0)) part.stop();
}

const urlOf = (name: string) => `https://${name}.example.test`;

/** Serviço que estava no ar na última hora e cuja próxima verificação é agora. */
function addUp(name = "exemplo", intervalMinutes = 5): number {
  const { id } = createService({ name, url: urlOf(name), intervalMinutes });
  const step = intervalMinutes * MINUTE;
  saveChecks(checksBetween(id, "up", NOW - 12 * step, NOW, step));
  return id;
}

/** Sobe o app. Guarda a hora de cada verificação e os avisos enviados. */
function startApp(check: (url: string) => Status | Promise<Status>) {
  const run = `execucao-${++runs}`;
  const checks: { url: string; at: number }[] = [];
  const sent: Alert[] = [];
  const notifier = new Notifier(
    run,
    { state: "on", url: "http://127.0.0.1:9/" },
    async (_url, alert) => {
      sent.push(alert);
      return true;
    },
  );
  const scheduler = new Scheduler(async (url) => {
    checks.push({ url, at: Date.now() - NOW });
    return check(url);
  }, run);
  running.push(notifier, scheduler);
  notifier.start();
  scheduler.start();
  return {
    sent,
    times: (name = "exemplo") =>
      checks.filter(({ url }) => url === urlOf(name)).map(({ at }) => at),
  };
}

const statusOf = (id: number) => listStatuses(Date.now())[id];
const outagesOf = (id: number) => getHistory(id, Date.now())?.outages;

function change(id: number, changes: Partial<NewService>) {
  withAlerts((db) =>
    transaction(db, () => {
      const known = getService(id)!;
      updateService(db, id, known, { ...known, ...changes }, Date.now());
    }),
  );
}

test.each([1, 5])(
  "critérios 1, 2, 4 e 6: com intervalo de %i min, confirma em 30 s e depois segue o intervalo",
  async (interval) => {
    const id = addUp("exemplo", interval);
    let status: Status = "down";
    const { sent, times } = startApp(() => status);

    await wait(29 * SECOND);
    expect(times()).toEqual([0]);
    expect(statusOf(id)?.status).toBe("confirming");
    expect(outagesOf(id)).toEqual([]);
    expect(sent).toEqual([]);

    await wait(2 * SECOND);
    expect(times()).toEqual([0, 30 * SECOND]);
    expect(statusOf(id)).toMatchObject({
      status: "down",
      checkedAt: NOW + 30 * SECOND,
      week: { downMs: 31 * SECOND },
    });
    expect(outagesOf(id)).toEqual([
      { startedAt: NOW, endedAt: null, hasGap: false },
    ]);
    await wait(SECOND);
    expect(sent).toMatchObject([{ startedAt: NOW, endedAt: null }]);

    // Já fora do ar: nenhuma verificação extra, e a primeira resposta encerra.
    const next = 30 * SECOND + interval * MINUTE;
    await wait(NOW + next + 40 * SECOND - Date.now());
    expect(times()).toEqual([0, 30 * SECOND, next]);
    expect(sent).toHaveLength(1);
    status = "up";
    await wait(interval * MINUTE);
    const endedAt = NOW + next + interval * MINUTE;
    expect(outagesOf(id)).toEqual([{ startedAt: NOW, endedAt, hasGap: false }]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ startedAt: NOW, endedAt });
  },
);

test("critérios 1 e 2: confirma em 30 s também com o maior intervalo", async () => {
  const id = addUp("exemplo", 1440);
  const { sent, times } = startApp(() => "down");
  await wait(5 * MINUTE);
  expect(times()).toEqual([0, 30 * SECOND]);
  expect(outagesOf(id)).toMatchObject([{ startedAt: NOW, endedAt: null }]);
  expect(sent).toHaveLength(1);
});

test("critério 1: a espera conta do fim de uma falha demorada, e a queda começa no início dela", async () => {
  const id = addUp();
  const { times } = startApp(
    () =>
      new Promise((resolve) => setTimeout(() => resolve("down"), 10 * SECOND)),
  );
  await wait(55 * SECOND);
  expect(times()).toEqual([0, 40 * SECOND]);
  expect(outagesOf(id)?.[0]?.startedAt).toBe(NOW);
});

test.each(["up", "slow"] as const)(
  "critério 3: se a segunda verificação der %s, a falha isolada não deixa rastro",
  async (answer) => {
    const id = addUp();
    const answers: Status[] = ["down", answer];
    const { sent, times } = startApp(() => answers.shift() ?? "up");
    await wait(12 * MINUTE);
    expect(times()).toEqual([0, 0.5 * MINUTE, 5.5 * MINUTE, 10.5 * MINUTE]);
    expect(statusOf(id)).toMatchObject({
      status: "up",
      week: { monitoredMs: 72 * MINUTE, downMs: 0 },
    });
    expect(outagesOf(id)).toEqual([]);
    expect(sent).toEqual([]);
  },
);

test("critério 3: falhas isoladas repetidas nunca viram queda", async () => {
  const id = addUp("exemplo", 1);
  let count = 0;
  const { sent } = startApp(() => (count++ % 2 === 0 ? "down" : "up"));
  await wait(20 * MINUTE);
  expect(count).toBeGreaterThan(20);
  expect(outagesOf(id)).toEqual([]);
  expect(sent).toEqual([]);
});

test("critério 5: um serviço sem verificação anterior também aparece confirmando", async () => {
  const { id } = createService({
    name: "exemplo",
    url: urlOf("exemplo"),
    intervalMinutes: 5,
  });
  const { sent } = startApp(() => "down");
  await wait(10 * SECOND);
  const confirming = {
    status: "confirming",
    checkedAt: NOW,
    week: { monitoredMs: 0, downMs: 0 },
  };
  expect(statusOf(id)).toMatchObject(confirming);
  expect(readPublicStatus(Date.now()).services[0]?.status).toMatchObject(confirming);
  expect(getHistory(id, Date.now())).toMatchObject({ status: confirming, outages: [] });

  await wait(25 * SECOND);
  expect(statusOf(id)?.status).toBe("down");
  expect(sent).toHaveLength(1);
});

describe("critério 7: a falha pendente é descartada", () => {
  test("ao mudar a URL", async () => {
    const id = addUp();
    const { sent, times } = startApp(() => "down");
    await wait(20 * SECOND);
    change(id, { url: urlOf("nova") });
    expect(statusOf(id)?.status).toBeNull();

    // A nova URL precisa das próprias duas falhas.
    await wait(25 * SECOND);
    expect(times()).toEqual([0]);
    expect(times("nova")).toEqual([21 * SECOND]);
    expect(statusOf(id)?.status).toBe("confirming");
    expect(sent).toEqual([]);
    await wait(10 * SECOND);
    expect(times("nova")).toEqual([21 * SECOND, 51 * SECOND]);
    expect(outagesOf(id)?.[0]?.startedAt).toBe(NOW + 21 * SECOND);
  });

  test("ao mudar a URL com a segunda verificação em andamento", async () => {
    const id = addUp();
    const answers: ((status: Status) => void)[] = [];
    const { sent } = startApp((url) =>
      url === urlOf("nova")
        ? "up"
        : new Promise((resolve) => answers.push(resolve)),
    );
    answers[0]?.("down");
    await wait(31 * SECOND);
    expect(answers).toHaveLength(2);
    change(id, { url: urlOf("nova") });
    answers[1]?.("down");
    await wait(MINUTE);
    expect(statusOf(id)?.status).toBe("up");
    expect(outagesOf(id)).toEqual([]);
    expect(sent).toEqual([]);
  });

  test("ao excluir o serviço, também com a segunda em andamento", async () => {
    const ids = [addUp("um"), addUp("dois")];
    const answers: ((status: Status) => void)[] = [];
    const { sent } = startApp(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const remove = (id: number) =>
      withAlerts((db) =>
        transaction(db, () => deleteService(db, id, getService(id)!)),
      );
    answers.splice(0).forEach((answer) => answer("down"));
    await wait(10 * SECOND);
    remove(ids[0]!);
    await wait(21 * SECOND);
    expect(answers).toHaveLength(1);
    remove(ids[1]!);
    answers[0]?.("down");
    await wait(5 * MINUTE);
    expect(listStatuses(Date.now())).toEqual({});
    expect(sent).toEqual([]);
  });
});

test("editar só o nome ou o intervalo mantém a confirmação", async () => {
  const id = addUp();
  const { times } = startApp(() => "down");
  await wait(10 * SECOND);
  change(id, { name: "Outro nome", intervalMinutes: 1440 });
  await wait(21 * SECOND);
  expect(times()).toEqual([0, 30 * SECOND]);
  expect(outagesOf(id)?.[0]?.startedAt).toBe(NOW);
});

test("trocar a URL durante uma queda exige duas falhas da nova e continua a mesma queda", async () => {
  const id = addUp();
  const { sent } = startApp(() => "down");
  await wait(MINUTE);
  change(id, { url: urlOf("nova") });
  await wait(10 * SECOND);
  expect(statusOf(id)?.status).toBe("confirming");
  await wait(MINUTE);
  expect(statusOf(id)?.status).toBe("down");
  expect(outagesOf(id)).toMatchObject([{ startedAt: NOW, endedAt: null }]);
  expect(sent).toHaveLength(1);
});

test.each([
  ["logo", 5 * SECOND],
  ["horas", 6 * HOUR],
])("critério 8: reiniciar %s depois recomeça a contagem", async (_when, off) => {
  const id = addUp();
  startApp(() => "down");
  await wait(20 * SECOND);
  stopApp();
  await wait(off);

  const restarted = 20 * SECOND + off;
  const { sent, times } = startApp(() => "down");
  await wait(25 * SECOND);
  // Verifica logo, sem esperar o intervalo, e essa é de novo a primeira falha.
  expect(times()).toEqual([restarted]);
  expect(outagesOf(id)).toEqual([]);
  expect(sent).toEqual([]);

  await wait(10 * SECOND);
  expect(outagesOf(id)).toMatchObject([
    { startedAt: NOW + restarted, endedAt: null },
  ]);
  expect(sent).toHaveLength(1);
});

test("critério 9: a confirmação de um serviço não muda os outros", async () => {
  addUp("falha", 1);
  const other = addUp("outro", 1);
  const answers: Status[] = ["down"];
  const { times } = startApp((url) =>
    url === urlOf("outro")
      ? "up"
      : (answers.shift() ?? new Promise<Status>(() => {})),
  );
  // A segunda verificação do primeiro serviço nunca termina.
  await wait(3 * MINUTE + SECOND);
  expect(times("falha")).toEqual([0, 30 * SECOND]);
  expect(times("outro")).toEqual([0, 1, 2, 3].map((minute) => minute * MINUTE));
  expect(statusOf(other)).toMatchObject({ status: "up", week: { downMs: 0 } });
});

test("se o relógio recuar durante a confirmação, a contagem recomeça", async () => {
  const id = addUp();
  const { sent } = startApp(() => "down");
  await wait(10 * SECOND);
  vi.setSystemTime(NOW - HOUR);
  await wait(5 * SECOND);
  expect(statusOf(id)?.status).toBe("confirming");
  expect(sent).toEqual([]);
  await wait(35 * SECOND);
  expect(statusOf(id)?.status).toBe("down");
  expect(sent).toHaveLength(1);
});

test("a versão anterior abre o banco e exclui um serviço com falha pendente", async () => {
  const id = addUp();
  startApp(() => "down");
  await wait(10 * SECOND);
  stopApp();

  // Comandos da versão anterior, que não conhece a tabela nova.
  const previous = new DatabaseSync(database.path);
  for (const table of ["alerts", "alerted_outages", "history", "last_checks", "url_edits"]) {
    previous.prepare(`DELETE FROM ${table} WHERE service_id = ?`).run(id);
  }
  previous.prepare("DELETE FROM services WHERE id = ?").run(id);
  const left = previous.prepare("SELECT * FROM pending_failures").all();
  previous.close();
  expect(left).toEqual([]);
});
