import { randomUUID } from "node:crypto";
import { chmodSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Alert, AlertConfig } from "@/lib/alerts";
import {
  createService,
  getHistory,
  listStatuses,
  saveChecks,
  type CheckResult,
} from "@/lib/db";
import { Notifier } from "@/lib/notifier";
import { Scheduler } from "@/lib/scheduler";
import type { Status } from "@/lib/service";
import { DAY, HOUR, MINUTE } from "../checks";
import { fakeService } from "../fake-service";
import { fakeWebhook } from "../fake-webhook";
import { tempDatabase } from "../temp-database";

const SECOND = 1_000;
// Espera de 30 segundos para confirmar a queda, com folga.
const CONFIRMED = 35 * SECOND;
// A primeira nova tentativa ocorre em 1 minuto, e a última em 61.
const FIRST_RETRY = 2 * MINUTE;
const ALL_RETRIES = 63 * MINUTE;
const NOW = Date.parse("2026-03-01T12:00:00Z");
const WEBHOOK = "http://127.0.0.1:9/token-ficticio";
const ON: AlertConfig = { state: "on", url: WEBHOOK };
const OFF: AlertConfig = { state: "off" };

let database: ReturnType<typeof tempDatabase>;
let log: ReturnType<typeof vi.spyOn>;
// Identifica a execução do app. Muda a cada reinício.
let run: string;
const running: { stop: () => void }[] = [];

beforeEach(() => {
  run = randomUUID();
  database = tempDatabase();
  vi.stubEnv("DATABASE_PATH", database.path);
  vi.useFakeTimers({ now: NOW });
  log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
});

afterEach(() => {
  stopApp();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  database.remove();
});

/** Encerra o app. O que vier depois já é outra execução. */
function stopApp() {
  for (const part of running.splice(0)) part.stop();
  run = randomUUID();
}

/** Tira ou devolve a escrita do banco e da pasta dele. */
function setWritable(writable: boolean) {
  chmodSync(database.path, writable ? 0o644 : 0o444);
  chmodSync(dirname(database.path), writable ? 0o755 : 0o555);
}

function add(name = "Exemplo", intervalMinutes = 1): number {
  const url = `https://${name.toLowerCase()}.example.test`;
  return createService({ name, url, intervalMinutes }).id;
}

type Sent = Alert & { at: number };

/** Sobe só o envio de avisos, com um destino falso. */
function notify(
  respond: (alert: Alert) => Promise<boolean> = async () => true,
  config = ON,
): Sent[] {
  const sent: Sent[] = [];
  const notifier = new Notifier(run, config, (_url, alert) => {
    sent.push({ ...alert, at: Date.now() });
    return respond(alert);
  });
  running.push(notifier);
  notifier.start();
  return sent;
}

/** Sobe também as verificações. O status de cada serviço vem de status(). */
function startApp(
  status: (url: string) => Status,
  respond?: (alert: Alert) => Promise<boolean>,
  config = ON,
): Sent[] {
  const sent = notify(respond, config);
  const scheduler = new Scheduler(
    async (url) => status(url),
    config.state === "on" ? run : null,
  );
  running.push(scheduler);
  scheduler.start();
  return sent;
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

const events = (sent: Sent[]) =>
  sent.map(({ endedAt }) => (endedAt === null ? "down" : "up"));

function query(sql: string) {
  const db = new DatabaseSync(database.path);
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

const pending = () => query("SELECT * FROM alerts").length;

const notices = (): string[] => log.mock.calls.map(([text]: unknown[]) => String(text));

const discarded = (count: number) =>
  `[central-homelab] Avisos pendentes descartados porque o app reiniciou: ${count}.\n`;

/** Grava, nesta execução, uma verificação por minuto, com os avisos ligados. */
function saveSequence(id: number, statuses: Status[], start = NOW) {
  // Em uma só gravação, porque cada uma espera o disco.
  saveChecks(
    statuses.map((status, index) => ({
      serviceId: id,
      status,
      checkedAt: start + index * MINUTE,
    })),
    run,
  );
}

test("critérios 1, 2, 3 e 7: um aviso na queda e um na volta, iguais ao histórico", async () => {
  const id = add();
  let status: Status = "up";
  const sent = startApp(() => status);
  await wait(2 * MINUTE);
  expect(sent).toEqual([]);

  status = "down";
  await wait(5 * MINUTE);
  expect(events(sent)).toEqual(["down"]);

  status = "slow";
  await wait(5 * MINUTE);
  expect(events(sent)).toEqual(["down", "up"]);

  const outage = getHistory(id, Date.now())?.outages[0];
  expect(sent[0]).toMatchObject({
    serviceId: id,
    serviceName: "Exemplo",
    startedAt: outage?.startedAt,
  });
  expect(sent[1]).toMatchObject({
    startedAt: outage?.startedAt,
    endedAt: outage?.endedAt,
  });
  expect(sent[0]?.id).not.toBe(sent[1]?.id);
  expect(pending()).toBe(0);
});

test("um serviço que já começa fora do ar gera aviso depois da confirmação", async () => {
  add();
  const sent = startApp(() => "down");
  await wait(29 * SECOND);
  expect(sent).toEqual([]);
  await wait(3 * SECOND);
  expect(events(sent)).toEqual(["down"]);
});

test("critério 4: fora, no ar, fora, no ar gera quatro avisos em ordem", async () => {
  const id = add();
  saveSequence(id, ["down", "up", "down", "up"], NOW - 3 * MINUTE);
  const sent = notify();
  await wait(10 * SECOND);
  expect(events(sent)).toEqual(["down", "up", "down", "up"]);
  expect(sent.map(({ startedAt }) => (startedAt - NOW) / MINUTE)).toEqual([
    -3, -3, -1, -1,
  ]);
});

test("critério 5: entre No ar e Lento não há aviso", () => {
  saveSequence(add(), ["up", "slow", "up", "slow"]);
  expect(pending()).toBe(0);
});

test("critério 6: dois serviços que caem geram um aviso cada", async () => {
  const ids = [add("Um"), add("Dois")];
  const sent = startApp(() => "down");
  await wait(CONFIRMED);
  expect(sent.map(({ serviceId }) => serviceId).sort()).toEqual(ids);
});

test("critérios 8 e 9: desligado ou inválido, o app funciona e nada é enviado", async () => {
  const id = add();
  for (const config of [OFF, { state: "invalid" } as const]) {
    let status: Status = "down";
    const sent = startApp(() => status, undefined, config);
    await wait(2 * MINUTE);
    expect(listStatuses(Date.now())[id]?.status).toBe("down");
    status = "up";
    await wait(2 * MINUTE);
    expect(listStatuses(Date.now())[id]?.status).toBe("up");
    expect(sent).toEqual([]);
    expect(pending()).toBe(0);
    stopApp();
  }
});

test("critérios 9 e 21: registra a URL inválida uma vez, sem o valor", async () => {
  vi.stubEnv("ALERT_WEBHOOK_URL", "ftp://webhook.example.test/token-ficticio");
  const notifier = new Notifier(run);
  running.push(notifier);
  notifier.start();
  await wait(MINUTE);
  expect(log).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith(
    expect.stringContaining("ALERT_WEBHOOK_URL é inválida"),
  );
  expect(log).not.toHaveBeenCalledWith(expect.stringContaining("ficticio"));
});

test("critério 11: queda iniciada com avisos desligados não gera aviso nem volta", async () => {
  add();
  let status: Status = "down";
  startApp(() => status, undefined, OFF);
  await wait(3 * MINUTE);
  stopApp();

  const sent = startApp(() => status);
  await wait(3 * MINUTE);
  status = "up";
  await wait(3 * MINUTE);
  expect(sent).toEqual([]);

  status = "down";
  await wait(3 * MINUTE);
  status = "up";
  await wait(3 * MINUTE);
  expect(events(sent)).toEqual(["down", "up"]);
});

test("critério 12: desativar descarta os pendentes, mesmo sem escrita no início", async () => {
  saveSequence(add(), ["down", "up"]);
  expect(pending()).toBe(2);
  stopApp();

  chmodSync(database.path, 0o444);
  notify(undefined, OFF);
  await wait(MINUTE);
  expect(pending()).toBe(2);
  chmodSync(database.path, 0o644);
  await wait(2 * SECOND);
  expect(pending()).toBe(0);
  expect(notices()).toEqual([discarded(2)]);
  stopApp();

  const sent = notify();
  await wait(FIRST_RETRY);
  expect(sent).toEqual([]);
});

test.each([
  ["com a escrita de volta", true],
  ["ainda sem escrita", false],
])(
  "critério 12: banco e pasta sem escrita em toda a desativação, reativado %s",
  async (_case, writable) => {
    add();
    let status: Status = "down";
    const failed = startApp(() => status, async () => false);
    await wait(CONFIRMED);
    expect(events(failed)).toEqual(["down"]);
    stopApp();

    setWritable(false);
    const off = startApp(() => status, undefined, OFF);
    await wait(5 * MINUTE);
    expect(off).toEqual([]);
    stopApp();
    expect(pending()).toBe(1);

    setWritable(writable);
    const sent = startApp(() => status);
    await wait(10 * MINUTE);
    expect(sent).toEqual([]);
    expect(pending()).toBe(writable ? 0 : 1);

    // Com a escrita de volta, o app limpa a fila e avisa o que vier depois.
    setWritable(true);
    await wait(2 * MINUTE);
    expect(sent).toEqual([]);
    expect(pending()).toBe(0);
    for (status of ["up", "down"] as const) await wait(2 * MINUTE);
    expect(events(sent)).toEqual(["up", "down"]);
    expect(sent.map(({ id }) => id)).not.toContain(failed[0]?.id);
  },
);

test("critério 13: reiniciar na queda não repete, e a volta é avisada", async () => {
  add();
  let status: Status = "down";
  const before = startApp(() => status);
  await wait(3 * MINUTE);
  expect(events(before)).toEqual(["down"]);
  stopApp();

  const during = startApp(() => status);
  await wait(3 * MINUTE);
  expect(during).toEqual([]);
  stopApp();

  // O serviço volta com o app desligado.
  status = "up";
  await wait(HOUR);
  const after = startApp(() => status);
  await wait(3 * SECOND);
  expect(events(after)).toEqual(["up"]);
  expect(after[0]?.startedAt).toBe(before[0]?.startedAt);
});

test("critério 13: a volta é avisada mesmo se o aviso da queda foi descartado", async () => {
  add();
  let status: Status = "down";
  const failed = startApp(() => status, async () => false);
  await wait(CONFIRMED);
  expect(events(failed)).toEqual(["down"]);
  stopApp();

  const sent = startApp(() => status);
  await wait(5 * MINUTE);
  expect(sent).toEqual([]);
  status = "up";
  await wait(2 * MINUTE);
  expect(events(sent)).toEqual(["up"]);
  expect(sent[0]?.startedAt).toBe(failed[0]?.startedAt);
});

const OTHER: AlertConfig = { state: "on", url: "http://127.0.0.1:9/outro-ficticio" };

test.each([
  ["mantido", ON],
  ["trocado", OTHER],
  ["desativado", OFF],
  ["inválido", { state: "invalid" }],
] as const)(
  "critério 14: com o webhook %s, o pendente não sai depois do reinício",
  async (_case, config) => {
    // Um aviso espera nova tentativa, outro está em envio, e a volta espera a vez.
    const waiting = add("Espera");
    const stuck = add("Travado");
    saveSequence(waiting, ["down", "up"], NOW - MINUTE);
    saveSequence(stuck, ["down"]);
    const before = notify(({ serviceId }) =>
      serviceId === stuck ? new Promise(() => {}) : Promise.resolve(false),
    );
    await wait(2 * MINUTE);
    expect(before).toHaveLength(3);
    expect(pending()).toBe(3);
    stopApp();

    const after = notify(undefined, config);
    await wait(ALL_RETRIES);
    expect(after).toEqual([]);
    expect(pending()).toBe(0);
    expect(notices().filter((text) => text.includes("descartados"))).toEqual([
      discarded(3),
    ]);
    stopApp();

    // Sem descarte, nada é informado. O que é detectado agora é avisado.
    log.mockClear();
    saveSequence(waiting, ["down", "up"], Date.now() - MINUTE);
    const next = notify();
    await wait(5 * SECOND);
    expect(events(next)).toEqual(["down", "up"]);
    expect(log).not.toHaveBeenCalled();
  },
);

test("critério 14: o descarte e a contagem não dependem de gravar", async () => {
  saveSequence(add(), ["down"]);
  stopApp();
  setWritable(false);
  const sent = notify();
  await wait(ALL_RETRIES);
  expect(sent).toEqual([]);
  expect(notices()).toEqual([discarded(1)]);
  expect(pending()).toBe(1);
});

test("critério 14: um aviso novo não espera nem é descartado com os antigos", async () => {
  const id = add();
  saveSequence(id, ["down"], NOW - MINUTE);
  stopApp();
  // As verificações podem gravar antes do primeiro ciclo de envio.
  saveSequence(id, ["up"]);
  expect(pending()).toBe(2);
  const sent = notify();
  await wait(5 * SECOND);
  expect(events(sent)).toEqual(["up"]);
  expect(notices()).toEqual([discarded(1)]);
});

test("critério 15: 5 tentativas em cerca de 1 hora, com espera crescente e o mesmo id", async () => {
  const id = add();
  saveSequence(id, ["down"]);
  const sent = notify(async () => false);
  await wait(ALL_RETRIES);

  expect(sent.map(({ at }) => (at - NOW) / MINUTE)).toEqual([0, 1, 6, 21, 61]);
  expect(new Set(sent.map((alert) => alert.id)).size).toBe(1);
  expect(pending()).toBe(0);
  expect(log).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith(
    expect.stringContaining(`serviço ${id} foi abandonado`),
  );
  expect(log).not.toHaveBeenCalledWith(expect.stringContaining("ficticio"));
});

test("critério 16: aviso entregue não é repetido depois do reinício", async () => {
  saveSequence(add(), ["down"]);
  const delivered = notify();
  await wait(2 * SECOND);
  expect(delivered).toHaveLength(1);
  stopApp();
  const repeated = notify();
  await wait(FIRST_RETRY);
  expect(repeated).toEqual([]);
});

test("critério 16: sem resposta a tempo, repete com o mesmo id só na mesma execução", async () => {
  saveSequence(add(), ["down"]);
  // O destino recebeu, mas a resposta não chegou no prazo.
  const sent = notify(async () => false);
  await wait(FIRST_RETRY);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.id).toBe(sent[0]?.id);
  stopApp();
  const restarted = notify();
  await wait(ALL_RETRIES);
  expect(restarted).toEqual([]);
});

test("critério 16: entregue sem conseguir gravar não é enviado de novo", async () => {
  saveSequence(add(), ["down"]);
  const sent = notify(async () => {
    chmodSync(database.path, 0o444);
    return true;
  });
  await wait(FIRST_RETRY);
  expect(sent).toHaveLength(1);
  expect(log).toHaveBeenCalledTimes(1);

  chmodSync(database.path, 0o644);
  await wait(FIRST_RETRY);
  expect(sent).toHaveLength(1);
  expect(pending()).toBe(0);
});

test("critério 16: entregue sem conseguir gravar também não sai depois do reinício", async () => {
  saveSequence(add(), ["down"]);
  const sent = notify(async () => {
    setWritable(false);
    return true;
  });
  await wait(5 * SECOND);
  expect(sent).toHaveLength(1);
  stopApp();
  setWritable(true);
  const restarted = notify();
  await wait(ALL_RETRIES);
  expect(restarted).toEqual([]);
});

test("critério 17: a volta espera a queda ser entregue ou abandonada", async () => {
  const id = add();
  saveSequence(id, ["down", "up"]);
  let failures = 2;
  const retried = notify(async () => failures-- <= 0);
  await wait(10 * MINUTE);
  expect(events(retried)).toEqual(["down", "down", "down", "up"]);
  stopApp();

  saveSequence(id, ["down", "up"], Date.now());
  const abandoned = notify(async ({ endedAt }) => endedAt !== null);
  await wait(ALL_RETRIES);
  expect(events(abandoned)).toEqual([...Array(5).fill("down"), "up"]);
});

test("critério 16: iniciar de novo no mesmo processo não envia nada em dobro", async () => {
  vi.useRealTimers();
  const pendingChecks: (() => void)[] = [];
  const service = await fakeService((_request, response) => {
    pendingChecks.push(() => response.writeHead(500).end());
  });
  const pendingAlerts: (() => void)[] = [];
  const webhook = await fakeWebhook((_request, response) => {
    pendingAlerts.push(() => response.end("ok"));
  });
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("ALERT_WEBHOOK_URL", webhook.url);
  // Como no modo dev, o código é carregado outra vez no mesmo processo.
  const restart = async () => {
    vi.resetModules();
    await (await import("@/instrumentation")).register();
  };
  const shared = globalThis as {
    homelabScheduler?: Scheduler;
    homelabNotifier?: Notifier;
  };
  try {
    createService({ name: "Exemplo", url: service.url, intervalMinutes: 1 });
    await restart();
    await vi.waitFor(() => expect(pendingChecks).toHaveLength(1));

    // Reinicia com a verificação em andamento: só a nova gera o aviso.
    await restart();
    pendingChecks[0]?.();
    await vi.waitFor(() => expect(pendingChecks).toHaveLength(2), 3_000);
    pendingChecks[1]?.();
    // Vence a espera da confirmação, para não esperar 30 segundos.
    await vi.waitFor(() => {
      expect(query("SELECT * FROM pending_failures")).toHaveLength(1);
    }, 3_000);
    query("UPDATE pending_failures SET confirm_at = 0");
    await vi.waitFor(() => expect(pendingChecks).toHaveLength(3), 3_000);
    pendingChecks[2]?.();
    await vi.waitFor(() => expect(webhook.received).toHaveLength(1), 3_000);

    // Reinicia com o aviso em envio: ele não sai outra vez.
    await restart();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    pendingAlerts[0]?.();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(webhook.received.map(({ alert }) => alert.event)).toEqual(["down"]);
    expect(pendingChecks).toHaveLength(3);
    expect(pending()).toBe(0);
  } finally {
    shared.homelabScheduler?.stop();
    shared.homelabNotifier?.stop();
    await Promise.all([service.close(), webhook.close()]);
  }
}, 15_000);

test("critério 18: um envio travado não atrasa verificações nem outros serviços", async () => {
  const stuck = add("Travado");
  const other = add("Outro");
  let checks = 0;
  const sent = startApp(
    () => {
      checks++;
      return "down";
    },
    ({ serviceId }) =>
      serviceId === stuck ? new Promise(() => {}) : Promise.resolve(true),
  );
  await wait(5 * MINUTE - SECOND);
  // Cada serviço: a primeira, a confirmação aos 30 segundos e mais 4.
  expect(checks).toBe(12);
  expect(sent.map(({ serviceId }) => serviceId).sort()).toEqual([stuck, other]);
  expect(query("SELECT service_id FROM alerts")).toEqual([
    { service_id: stuck },
  ]);
});

test("critério 19: sem escrita não há aviso; corrigida, sai um só", async () => {
  const id = add();
  saveSequence(id, ["up"], NOW - MINUTE);
  setWritable(false);
  const sent = startApp(() => "down");
  await wait(5 * MINUTE);
  expect(listStatuses(Date.now())[id]?.status).toBe("up");
  expect(sent).toEqual([]);

  setWritable(true);
  await wait(5 * MINUTE);
  expect(events(sent)).toEqual(["down"]);
  expect(sent[0]?.startedAt).toBe(NOW);
});

test("critério 19: se o aviso não puder ser gravado, o resultado também não é", () => {
  const id = add();
  const db = new DatabaseSync(database.path);
  db.exec(`CREATE TRIGGER falha BEFORE INSERT ON alerts
    BEGIN SELECT RAISE(ABORT, 'falha simulada'); END`);
  expect(() => saveSequence(id, ["down"])).toThrow("falha simulada");
  expect(listStatuses(NOW)).toEqual({});
  db.exec("DROP TRIGGER falha");
  db.close();
  saveSequence(id, ["down"]);
  expect(pending()).toBe(1);
});

test("critério 21: a URL do webhook não é gravada no banco", async () => {
  saveSequence(add(), ["down"]);
  notify(async () => false);
  await wait(2 * SECOND);
  for (const table of ["services", "last_checks", "history", "alerts"]) {
    expect(JSON.stringify(query(`SELECT * FROM ${table}`))).not.toContain(
      "ficticio",
    );
  }
  expect(pending()).toBe(1);
});

test("critério 25: a fila de cada serviço tem limite e mantém os mais novos", async () => {
  const id = add();
  const other = add("Outro");
  saveSequence(other, ["down"]);
  const statuses = Array.from({ length: 240 }, (_, index): Status =>
    index % 2 === 0 ? "down" : "up",
  );
  saveSequence(id, statuses);
  expect(
    query(`SELECT count(*) AS total, max(ended_at) AS last FROM alerts
           GROUP BY service_id ORDER BY service_id`),
  ).toEqual([
    { total: 100, last: NOW + 239 * MINUTE },
    { total: 1, last: null },
  ]);
  expect(
    saveChecks(
      [{ serviceId: id, status: "down", checkedAt: NOW + 240 * MINUTE }],
      run,
    ),
  ).toBe(1);
});

// Tabelas da fase 3, com uma queda em andamento.
const PHASE_3 = `
  CREATE TABLE services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    interval_minutes INTEGER NOT NULL
  ) STRICT;
  INSERT INTO services VALUES (1, 'Antigo', 'https://antigo.example.test', 1);
  CREATE TABLE last_checks (
    service_id INTEGER PRIMARY KEY REFERENCES services (id),
    status TEXT NOT NULL CHECK (status IN ('up', 'slow', 'down')),
    checked_at INTEGER NOT NULL
  ) STRICT;
  INSERT INTO last_checks VALUES (1, 'down', ${NOW - MINUTE});
  CREATE TABLE history (
    service_id INTEGER NOT NULL REFERENCES services (id),
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    down INTEGER NOT NULL CHECK (down IN (0, 1)),
    PRIMARY KEY (service_id, started_at)
  ) STRICT, WITHOUT ROWID;
  INSERT INTO history VALUES (1, ${NOW - DAY}, ${NOW + MINUTE}, 1);
`;

test.each([
  ["1", "CREATE TABLE last_checks", "down"],
  ["2", "CREATE TABLE history", null],
  ["3", undefined, null],
] as const)(
  "critério 25: banco da fase %s abre e não avisa quedas antigas",
  async (_phase, until, firstEvent) => {
    const db = new DatabaseSync(database.path);
    db.exec(PHASE_3.slice(0, until && PHASE_3.indexOf(until)));
    db.close();

    let status: Status = "down";
    const sent = startApp(() => status);
    await wait(3 * MINUTE);
    // Na fase 1 não havia status: a queda começa agora, e não é antiga.
    expect(events(sent)).toEqual(firstEvent ? [firstEvent] : []);
    status = "up";
    await wait(3 * MINUTE);
    expect(events(sent)).toEqual(firstEvent ? [firstEvent, "up"] : []);
    expect(getHistory(1, Date.now())?.name).toBe("Antigo");
  },
);

test("critério 14: a fila de uma versão anterior deste PR é descartada e contada", async () => {
  const id = add();
  const db = new DatabaseSync(database.path);
  db.exec(`DROP TABLE alerts;
    CREATE TABLE alerts (
      sequence INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      service_id INTEGER NOT NULL REFERENCES services (id),
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL
    ) STRICT;
    INSERT INTO alerts VALUES (1, 'antigo', ${id}, ${NOW - HOUR}, NULL, 1, 0)`);
  db.close();
  const sent = startApp(() => "down");
  await wait(CONFIRMED);
  expect(events(sent)).toEqual(["down"]);
  expect(sent[0]?.id).not.toBe("antigo");
  expect(notices()).toEqual([discarded(1)]);
  expect(pending()).toBe(0);
});

/** Grava como a fase 3: sem avisos e sem mexer nas tabelas deles. */
function saveAsPhase3(results: CheckResult[]) {
  const db = new DatabaseSync(database.path);
  db.exec("CREATE TABLE marks AS SELECT * FROM alerted_outages");
  saveChecks(results);
  db.exec(`DELETE FROM alerted_outages;
    INSERT INTO alerted_outages SELECT * FROM marks;
    DROP TABLE marks`);
  db.close();
}

function saveInPhase3(id: number, statuses: Status[], start: number, step: number) {
  saveAsPhase3(
    statuses.map((status, index) => ({
      serviceId: id,
      status,
      checkedAt: start + index * step,
    })),
  );
}

test.each([
  ["poucos minutos", 1, MINUTE],
  ["mais de 30 dias", 1440, DAY],
] as const)(
  "critérios 7 e 11: queda iniciada na fase 3 não gera volta depois de %s",
  async (_case, interval, step) => {
    const id = add("Exemplo", interval);
    saveSequence(id, ["down"]);
    // A queda avisada termina no passo 1, e outra vai do passo 2 ao 32.
    saveInPhase3(id, ["up", ...Array(31).fill("down")], NOW + step, step);
    stopApp();

    const back = NOW + 33 * step;
    vi.setSystemTime(back);
    saveSequence(id, ["up"], back);
    const sent = notify();
    await wait(5 * SECOND);
    expect(sent).toEqual([]);
    expect(query("SELECT * FROM alerted_outages")).toEqual([]);
    expect(getHistory(id, back)?.outages[0]).toMatchObject({
      startedAt: NOW + 2 * step,
      endedAt: back,
    });

    // A queda seguinte já é desta fase e gera os dois avisos.
    saveSequence(id, ["down", "up"], back + MINUTE);
    await wait(3 * MINUTE);
    expect(events(sent)).toEqual(["down", "up"]);
  },
);

test.each([
  ["verificada todo dia", 1],
  ["com dias sem verificação", 35],
])(
  "critérios 2 e 7: uma queda única com mais de 30 dias, %s, gera a volta",
  async (_case, stepDays) => {
    const id = add("Exemplo", 1440);
    const sent = notify();
    saveSequence(id, ["down"]);
    await wait(2 * SECOND);
    expect(events(sent)).toEqual(["down"]);

    // Na mesma execução, com o aviso da queda já entregue.
    for (let day = stepDays; day < 70; day += stepDays) {
      saveSequence(id, ["down"], NOW + day * DAY);
    }
    const back = NOW + 70 * DAY;
    vi.setSystemTime(back);
    saveSequence(id, ["up"], back);
    await wait(2 * SECOND);
    expect(events(sent)).toEqual(["down", "up"]);
    expect(sent[1]).toMatchObject({ startedAt: NOW, endedAt: back });
    expect(getHistory(id, back)?.outages).toMatchObject([
      { startedAt: NOW, endedAt: back },
    ]);
  },
);

/**
 * Avisos ainda na fila, na ordem de criação: serviço, início e fim. Com o
 * relógio recuado, o histórico pode divergir deles: é um limite aceito.
 */
const queued = () =>
  query("SELECT service_id, started_at, ended_at FROM alerts ORDER BY sequence").map(
    (row) => [row.service_id, row.started_at, row.ended_at],
  );

// Minutos a partir de NOW, com o relógio do servidor recuando no caminho.
test.each<[string, [number, Status][]]>([
  ["volta antes do início da queda", [[-30, "up"], [0, "down"], [1, "down"], [-10, "up"]]],
  ["volta no instante do início da queda", [[-30, "up"], [0, "down"], [1, "down"], [0, "up"]]],
  ["primeira verificação do serviço, com a volta no mesmo instante", [[0, "down"], [0, "up"]]],
  ["nova falha antes do início e volta no início", [[0, "down"], [-10, "down"], [0, "up"]]],
  ["nova falha no início e volta no início", [[0, "down"], [1, "down"], [0, "down"], [0, "up"]]],
  ["nova falha e volta no mesmo instante", [[0, "down"], [-10, "down"], [-10, "up"]]],
  ["falhas que atravessam um período no ar já gravado", [[20, "up"], [0, "down"], [19, "down"], [21, "down"], [30, "up"]]],
  ["falha no início de um período no ar já gravado", [[-5, "up"], [0, "down"], [-5, "down"], [5, "up"]]],
  ["recuo de mais de 30 dias", [[0, "down"], [-50_000, "down"], [-49_999, "up"]]],
])("critério 2: com o relógio recuado, a volta é avisada: %s", async (_case, checks) => {
  const id = add();
  saveChecks(
    checks.map(([minute, status]) => ({
      serviceId: id,
      status,
      checkedAt: NOW + minute * MINUTE,
    })),
    run,
  );
  const back = NOW + (checks.at(-1)?.[0] ?? 0) * MINUTE;
  expect(queued()).toEqual([
    [id, NOW, null],
    [id, NOW, back],
  ]);

  vi.setSystemTime(NOW + HOUR);
  const sent = notify();
  await wait(5 * SECOND);
  expect(sent).toMatchObject([
    { startedAt: NOW, endedAt: null },
    { startedAt: NOW, endedAt: back },
  ]);
});

test("critério 2: uma queda marcada por uma versão anterior deste PR gera a volta", () => {
  const id = add();
  saveSequence(id, ["down", "down"]);
  const db = new DatabaseSync(database.path);
  db.exec("ALTER TABLE alerted_outages DROP COLUMN checked_at");
  db.close();
  saveSequence(id, ["down", "up"], NOW + 2 * MINUTE);
  expect(queued()).toEqual([
    [id, NOW, null],
    [id, NOW, NOW + 3 * MINUTE],
  ]);
});

test("critérios 1 a 4: em sequências variadas, a fila tem os avisos de queda e de volta esperados", () => {
  let seed = 11;
  const draw = (limit: number) =>
    (seed = (seed * 48_271) % 2_147_483_647) % limit;

  const expected: unknown[] = [];
  for (let sequence = 0; sequence < 25; sequence++) {
    const id = add(`Servico${sequence}`, draw(2) === 0 ? 1 : 1440);
    let at = NOW;
    let latest = NOW;
    let previous: Status | null = null;
    // Início da queda avisada em andamento.
    let startedAt: number | null = null;
    for (let block = 0; block < 6; block++) {
      // A fase 3 não conhece a marca. Se o relógio recuou, o que ela grava se
      // mistura no histórico com o que já havia, e a volta pode se perder ou
      // sair errada. É um limite aceito: aqui, nela o relógio só avança.
      const phase3 = block % 2 === 1 && draw(2) === 0 && at === latest;
      const results = Array.from({ length: 1 + draw(8) }, () => {
        const step = [0, 1, 1, 2, 5, 1440, 50_000][draw(7)] ?? 1;
        at += (!phase3 && draw(3) === 0 ? -step : phase3 ? step || 1 : step) * MINUTE;
        latest = Math.max(latest, at);
        const status = (["up", "slow", "down", "down", "down"] as const)[draw(5)] ?? "up";
        if (status !== "down") {
          if (startedAt !== null && !phase3) expected.push([id, startedAt, at]);
          startedAt = null;
        } else if (previous !== "down" && !phase3) {
          startedAt = at;
          expected.push([id, at, null]);
        }
        previous = status;
        return { serviceId: id, status, checkedAt: at };
      });
      if (phase3) saveAsPhase3(results);
      else saveChecks(results, run);
    }
  }
  expect(expected.length).toBeGreaterThan(100);
  expect(queued()).toEqual(expected);
}, 30_000);
