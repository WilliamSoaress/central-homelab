import { chmodSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createService, listServices, saveChecks } from "@/lib/db";
import { Scheduler } from "@/lib/scheduler";
import type { Status } from "@/lib/service";
import { fakeService } from "../fake-service";
import { tempDatabase } from "../temp-database";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const START = new Date("2026-01-01T12:00:00Z").getTime();

let database: ReturnType<typeof tempDatabase>;
let scheduler: Scheduler | undefined;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  database = tempDatabase();
  vi.stubEnv("DATABASE_PATH", database.path);
  vi.useFakeTimers({ now: START });
  log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
});

afterEach(() => {
  scheduler?.stop();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  database.remove();
});

function add(name: string, intervalMinutes: number) {
  const url = `https://${name}.example.test`;
  return { url, id: createService({ name, url, intervalMinutes }).id };
}

function start(check: (url: string) => Promise<Status> = async () => "up") {
  const spy = vi.fn(check);
  scheduler?.stop();
  scheduler = new Scheduler(spy);
  scheduler.start();
  return {
    count: (url: string) => spy.mock.calls.filter(([u]) => u === url).length,
    total: () => spy.mock.calls.length,
  };
}

const lastCheck = (id: number) =>
  listServices().find((service) => service.id === id)?.lastCheck;

test("critério 8: verifica um serviço novo em até 10 segundos", async () => {
  const checks = start();
  await vi.advanceTimersByTimeAsync(5 * SECOND);
  const { id, url } = add("novo", 1440);
  expect(lastCheck(id)).toBeNull();

  await vi.advanceTimersByTimeAsync(10 * SECOND);
  expect(checks.count(url)).toBe(1);
  expect(lastCheck(id)?.status).toBe("up");
});

test("critério 9: cada serviço segue o próprio intervalo", async () => {
  const oneMinute = add("um-minuto", 1);
  const fiveMinutes = add("cinco-minutos", 5);
  const checks = start();

  await vi.advanceTimersByTimeAsync(5 * MINUTE - SECOND);
  expect(checks.count(oneMinute.url)).toBe(5);
  expect(checks.count(fiveMinutes.url)).toBe(1);

  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(checks.count(oneMinute.url)).toBe(10);
  expect(checks.count(fiveMinutes.url)).toBe(2);
});

test("critério 11: ao reiniciar, mantém o status e só verifica os vencidos", async () => {
  const overdue = add("vencido", 5);
  const recent = add("recente", 5);
  saveChecks([
    { serviceId: overdue.id, status: "down", checkedAt: START - 6 * MINUTE },
    { serviceId: recent.id, status: "slow", checkedAt: START - 2 * MINUTE },
  ]);
  expect(lastCheck(overdue.id)?.status).toBe("down");

  const checks = start();
  await vi.advanceTimersByTimeAsync(10 * SECOND);
  expect(checks.count(overdue.url)).toBe(1);
  expect(checks.count(recent.url)).toBe(0);
  expect(lastCheck(recent.id)).toEqual({
    status: "slow",
    checkedAt: START - 2 * MINUTE,
  });

  await vi.advanceTimersByTimeAsync(3 * MINUTE);
  expect(checks.count(recent.url)).toBe(1);
});

test("verifica de novo se o relógio do servidor voltar no tempo", async () => {
  const { id, url } = add("relogio", 5);
  saveChecks([{ serviceId: id, status: "up", checkedAt: START + 60 * MINUTE }]);
  const checks = start();
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(checks.count(url)).toBe(1);
});

test("critérios 12 e 13: serviço travado não atrasa outros nem se repete", async () => {
  const stuck = add("travado", 1);
  const healthy = add("saudavel", 1);
  const checks = start((url) =>
    url === stuck.url ? new Promise(() => {}) : Promise.resolve("up"),
  );

  await vi.advanceTimersByTimeAsync(3 * MINUTE - SECOND);
  expect(checks.count(stuck.url)).toBe(1);
  expect(checks.count(healthy.url)).toBe(3);
  expect(lastCheck(stuck.id)).toBeNull();
});

test("critério 13: iniciar de novo não repete um GET pendente", async () => {
  vi.useRealTimers();
  let respond = () => {};
  const service = await fakeService((_request, response) => {
    respond = () => response.end("ok");
  });
  const shared = globalThis as { homelabScheduler?: Scheduler };
  try {
    const { id } = createService({
      name: "Pendente",
      url: service.url,
      intervalMinutes: 1,
    });
    (await import("@/lib/scheduler")).startScheduler("execucao");
    await vi.waitFor(() => expect(service.requests).toHaveLength(1));

    // Como no modo dev, o módulo é carregado outra vez.
    vi.resetModules();
    (await import("@/lib/scheduler")).startScheduler("execucao");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(service.requests).toHaveLength(1);

    // O primeiro GET termina, e o novo agendador segue o trabalho.
    respond();
    await vi.waitFor(() => expect(service.requests).toHaveLength(2), 3_000);
    respond();
    await vi.waitFor(() => expect(lastCheck(id)?.status).toBe("up"), 3_000);
  } finally {
    shared.homelabScheduler?.stop();
    await service.close();
  }
});

test("critério 14: ignora o resultado que chega depois de parar", async () => {
  const { id } = add("tardio", 1);
  let respond: (status: Status) => void = () => {};
  start(() => new Promise((resolve) => (respond = resolve)));
  scheduler?.stop();
  respond("down");
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(lastCheck(id)).toBeNull();
});

test("critério 15: sem serviços, não faz nenhuma requisição", async () => {
  const checks = start();
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(checks.total()).toBe(0);
});

test("critério 16: sem escrita, não mostra o resultado; depois retoma", async () => {
  const { id, url } = add("sem-escrita", 1);
  chmodSync(database.path, 0o444);
  const checks = start();

  await vi.advanceTimersByTimeAsync(3 * MINUTE);
  expect(lastCheck(id)).toBeNull();
  expect(checks.count(url)).toBe(1);
  expect(log).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("readonly"));
  expect(log).not.toHaveBeenCalledWith(expect.stringContaining(url));

  chmodSync(database.path, 0o644);
  await vi.advanceTimersByTimeAsync(2 * SECOND);
  expect(checks.count(url)).toBe(2);
  expect(lastCheck(id)?.checkedAt).toBeGreaterThan(START + 3 * MINUTE);
});

test("critério 16: sem leitura, continua rodando e retoma", async () => {
  const { id, url } = add("sem-leitura", 1);
  chmodSync(database.path, 0o000);
  const checks = start();
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(checks.total()).toBe(0);
  expect(log).toHaveBeenCalledTimes(1);

  chmodSync(database.path, 0o644);
  await vi.advanceTimersByTimeAsync(2 * SECOND);
  expect(checks.count(url)).toBe(1);
  expect(lastCheck(id)?.status).toBe("up");
});

test("critério 17: sem DATABASE_PATH, avisa uma vez e não falha", async () => {
  vi.stubEnv("DATABASE_PATH", undefined);
  const checks = start();
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(checks.total()).toBe(0);
  expect(log).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("DATABASE_PATH"));
});

test("critério 22: abre um banco da fase 1, que segue compatível com ela", async () => {
  // Esquema e comandos copiados da fase 1.
  const phase1 = new DatabaseSync(database.path);
  phase1.exec(`CREATE TABLE IF NOT EXISTS services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    interval_minutes INTEGER NOT NULL
  ) STRICT`);
  const insert =
    "INSERT INTO services (name, url, interval_minutes) VALUES (?, ?, ?)";
  phase1.prepare(insert).run("Antigo", "https://antigo.example.test", 7);
  phase1.close();

  expect(listServices()).toEqual([
    {
      id: 1,
      name: "Antigo",
      url: "https://antigo.example.test",
      intervalMinutes: 7,
      lastCheck: null,
    },
  ]);
  start();
  await vi.advanceTimersByTimeAsync(SECOND);
  expect(lastCheck(1)?.status).toBe("up");

  const reverted = new DatabaseSync(database.path);
  reverted.prepare(insert).run("Novo", "https://novo.example.test", 5);
  const names = reverted
    .prepare(
      "SELECT id, name, url, interval_minutes FROM services ORDER BY id DESC",
    )
    .all()
    .map((row) => row.name);
  reverted.close();
  expect(names).toEqual(["Novo", "Antigo"]);
});

test("descarta o resultado de um serviço que não existe mais", () => {
  writeFileSync(database.path, "");
  expect(() =>
    saveChecks([{ serviceId: 99, status: "up", checkedAt: START }]),
  ).not.toThrow();
  expect(listServices()).toEqual([]);
});
