import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GET as getHistoryRoute } from "@/app/api/services/[id]/history/route";
import { GET as getStatusRoute } from "@/app/api/status/route";
import {
  createService,
  getHistory,
  listServices,
  listStatuses,
  readPublicStatus,
  readServices,
  saveChecks,
} from "@/lib/db";
import { formatPercent } from "@/lib/history";
import { Scheduler } from "@/lib/scheduler";
import type { Status } from "@/lib/service";
import { checksBetween, DAY, HOUR, MINUTE } from "../checks";
import { openSession } from "../session";
import { tempDatabase } from "../temp-database";

const NOW = new Date("2026-03-01T12:00:00Z").getTime();

let database: ReturnType<typeof tempDatabase>;
let scheduler: Scheduler | undefined;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  database = tempDatabase();
  vi.stubEnv("DATABASE_PATH", database.path);
  vi.useFakeTimers({ now: NOW });
  log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
});

afterEach(() => {
  scheduler?.stop();
  scheduler = undefined;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  database.remove();
});

function add(intervalMinutes: number, name = "servico"): number {
  const url = `https://${name}.example.test`;
  return createService({ name, url, intervalMinutes }).id;
}

/** Grava as verificações do período, de from (inclusive) até to (exclusive). */
function save(
  id: number,
  status: Status,
  from: number,
  to = from + 1,
  step = MINUTE,
) {
  saveChecks(checksBetween(id, status, from, to, step));
}

function percents(id: number, now = NOW) {
  const status = listStatuses(now)[id];
  if (!status) throw new Error("serviço sem status");
  return [formatPercent(status.week), formatPercent(status.month)];
}

function outages(id: number, now = NOW) {
  const history = getHistory(id, now);
  if (!history) throw new Error("serviço inexistente");
  return history.outages;
}

/** Linhas do histórico, para conferir o que é guardado. */
function rows(sql = "SELECT * FROM history ORDER BY service_id, started_at") {
  const db = new DatabaseSync(database.path);
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

function readAll(id: number) {
  const history = getHistory(id, NOW);
  // A ordem muda a cada leitura.
  return {
    statuses: listStatuses(NOW),
    history: history && { ...history, reading: null },
  };
}

/** Quantas transações de gravação foram abertas, mesmo sem mudar nada. */
function countWrites(run: () => unknown): number {
  const exec = vi.spyOn(DatabaseSync.prototype, "exec");
  try {
    run();
    return exec.mock.calls.filter(([sql]) => sql.startsWith("BEGIN")).length;
  } finally {
    exec.mockRestore();
  }
}

test("critério 2: 1 hora fora do ar em 10 horas é 90,00%", () => {
  const id = add(5);
  const start = NOW - 10 * HOUR;
  save(id, "up", start, start + 4 * HOUR, 5 * MINUTE);
  save(id, "down", start + 4 * HOUR, start + 5 * HOUR, 5 * MINUTE);
  save(id, "up", start + 5 * HOUR, NOW, 5 * MINUTE);
  expect(percents(id)).toEqual(["90,00%", "90,00%"]);
});

test("critério 3: Lento conta como disponível e encerra a queda", () => {
  const id = add(5);
  save(id, "slow", NOW - HOUR, NOW, 5 * MINUTE);
  expect(percents(id)).toEqual(["100,00%", "100,00%"]);

  save(id, "down", NOW);
  save(id, "slow", NOW + 5 * MINUTE);
  expect(outages(id, NOW + 5 * MINUTE)).toEqual([
    { startedAt: NOW, endedAt: NOW + 5 * MINUTE, hasGap: false },
  ]);
});

test("critério 4: conta só a parte da queda dentro do período", () => {
  const id = add(60);
  save(id, "up", NOW - 10 * DAY, NOW - 8 * DAY, HOUR);
  save(id, "down", NOW - 8 * DAY, NOW - 6 * DAY, HOUR);
  save(id, "up", NOW - 6 * DAY, NOW, HOUR);
  const status = listStatuses(NOW)[id];
  expect(status?.week).toEqual({ monitoredMs: 7 * DAY, downMs: DAY });
  expect(status?.month).toEqual({ monitoredMs: 10 * DAY, downMs: 2 * DAY });
});

test("critério 4: queda de 8 dias atrás afeta 30 dias, e não 7", () => {
  const id = add(60);
  save(id, "up", NOW - 10 * DAY, NOW - 8 * DAY, HOUR);
  save(id, "down", NOW - 8 * DAY, NOW - 8 * DAY + 3 * HOUR, HOUR);
  save(id, "up", NOW - 8 * DAY + 3 * HOUR, NOW, HOUR);
  expect(percents(id)).toEqual(["100,00%", "98,75%"]);
});

test("critérios 5 e 7: com o app desligado, só vale até 2 intervalos", () => {
  const id = add(5);
  save(id, "up", NOW - DAY);
  save(id, "down", NOW - 5 * MINUTE);
  const status = listStatuses(NOW)[id];
  expect(status?.week).toEqual({
    monitoredMs: 15 * MINUTE,
    downMs: 5 * MINUTE,
  });

  // Mais um dia sem o app: o último resultado também para de contar.
  expect(listStatuses(NOW + DAY)[id]?.week).toEqual({
    monitoredMs: 20 * MINUTE,
    downMs: 10 * MINUTE,
  });
  // Depois de 7 dias sem nenhum dado, não sobra nada para a semana.
  expect(percents(id, NOW + 8 * DAY)).toEqual(["Sem dados", "50,00%"]);
});

test("critério 6: um minuto fora do ar em 30 dias não é 100,00%", () => {
  const id = add(1);
  const failure = NOW - 15 * DAY;
  saveChecks([
    ...checksBetween(id, "up", NOW - 30 * DAY, failure, MINUTE),
    { serviceId: id, status: "down", checkedAt: failure },
    ...checksBetween(id, "up", failure + MINUTE, NOW, MINUTE),
  ]);
  expect(listStatuses(NOW)[id]?.month).toEqual({
    monitoredMs: 30 * DAY,
    downMs: MINUTE,
  });
  expect(percents(id)).toEqual(["100,00%", "99,99%"]);
});

test("critério 11: falhas seguidas são uma queda; intercaladas são duas", () => {
  const together = add(1, "seguidas");
  save(together, "down", NOW - 3 * MINUTE, NOW);
  save(together, "up", NOW);
  expect(outages(together)).toEqual([
    { startedAt: NOW - 3 * MINUTE, endedAt: NOW, hasGap: false },
  ]);

  const apart = add(1, "intercaladas");
  save(apart, "down", NOW - 2 * MINUTE);
  save(apart, "up", NOW - MINUTE);
  save(apart, "down", NOW);
  // Critérios 9 e 10: a mais recente primeiro, e ainda sem fim.
  expect(outages(apart)).toEqual([
    { startedAt: NOW, endedAt: null, hasGap: false },
    { startedAt: NOW - 2 * MINUTE, endedAt: NOW - MINUTE, hasGap: false },
  ]);
});

test("critério 12: marca a queda com tempo sem dados no meio", () => {
  const id = add(1);
  save(id, "down", NOW - HOUR);
  save(id, "down", NOW - 10 * MINUTE);
  save(id, "up", NOW - 9 * MINUTE);
  expect(outages(id)).toEqual([
    { startedAt: NOW - HOUR, endedAt: NOW - 9 * MINUTE, hasGap: true },
  ]);
  expect(listStatuses(NOW)[id]?.week.downMs).toBe(3 * MINUTE);
});

test("critério 13: mostra as 50 quedas mais recentes e o total", () => {
  const id = add(1);
  const start = NOW - 146 * MINUTE;
  for (let index = 0; index < 73; index++) {
    save(id, "down", start + 2 * index * MINUTE);
    save(id, "up", start + (2 * index + 1) * MINUTE);
  }
  const history = getHistory(id, NOW);
  expect(history?.totalOutages).toBe(73);
  expect(history?.outages).toHaveLength(50);
  expect(history?.outages[0]?.startedAt).toBe(NOW - 2 * MINUTE);
  expect(history?.outages[49]?.startedAt).toBe(NOW - 100 * MINUTE);
});

test("critério 9: só quedas que chegam aos últimos 30 dias", () => {
  const id = add(60);
  save(id, "down", NOW - 40 * DAY, NOW - 35 * DAY, HOUR);
  save(id, "up", NOW - 35 * DAY, NOW - 31 * DAY, HOUR);
  save(id, "down", NOW - 31 * DAY, NOW - 29 * DAY, HOUR);
  save(id, "up", NOW - 29 * DAY, NOW, HOUR);
  expect(outages(id)).toEqual([
    { startedAt: NOW - 31 * DAY, endedAt: NOW - 29 * DAY, hasGap: false },
  ]);
});

test("critério 19: sem escrita, status e histórico não divergem; depois retoma", async () => {
  const id = add(1);
  save(id, "up", NOW - MINUTE);
  const before = rows();
  chmodSync(database.path, 0o444);
  scheduler = new Scheduler(async () => "down");
  scheduler.start();
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(listServices()[0]?.lastCheck?.status).toBe("up");
  expect(rows()).toEqual(before);

  chmodSync(database.path, 0o644);
  await vi.advanceTimersByTimeAsync(2_000);
  const now = Date.now();
  expect(listServices()[0]?.lastCheck?.status).toBe("down");
  expect(outages(id, now)).toEqual([
    { startedAt: NOW, endedAt: null, hasGap: true },
  ]);
});

test.each(["last_checks", "history"])(
  "critério 19: falha ao gravar em %s desfaz os dois",
  (table) => {
    const id = add(1);
    const other = add(1, "outro");
    const db = new DatabaseSync(database.path);
    db.exec(`CREATE TRIGGER falha BEFORE INSERT ON ${table}
      WHEN NEW.service_id = ${other}
      BEGIN SELECT RAISE(ABORT, 'falha simulada'); END`);
    const results = [
      { serviceId: id, status: "down" as const, checkedAt: NOW },
      { serviceId: other, status: "down" as const, checkedAt: NOW },
    ];
    expect(() => saveChecks(results)).toThrow("falha simulada");
    expect(listStatuses(NOW)).toEqual({});
    expect(rows()).toEqual([]);

    db.exec("DROP TRIGGER falha");
    db.close();
    saveChecks(results);
    expect(Object.keys(listStatuses(NOW))).toHaveLength(2);
    expect(rows()).toHaveLength(2);
  },
);

// Esquemas e gravação copiados das fases 1 e 2.
const PHASE_1_SCHEMA = `
  CREATE TABLE IF NOT EXISTS services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    interval_minutes INTEGER NOT NULL
  ) STRICT;
`;
const PHASE_2_SCHEMA = `${PHASE_1_SCHEMA}
  CREATE TABLE IF NOT EXISTS last_checks (
    service_id INTEGER PRIMARY KEY REFERENCES services (id),
    status TEXT NOT NULL CHECK (status IN ('up', 'slow', 'down')),
    checked_at INTEGER NOT NULL
  ) STRICT;
`;

function phase2(run: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(database.path);
  db.exec(PHASE_2_SCHEMA);
  run(db);
  db.close();
}

function savePhase2(db: DatabaseSync, id: number, status: Status, at: number) {
  db.prepare(
    `INSERT OR REPLACE INTO last_checks (service_id, status, checked_at)
     SELECT id, :status, :at FROM services WHERE id = :id`,
  ).run({ id, status, at });
}

test("critério 21: banco da fase 2 começa pelo último status, sem inventar", () => {
  phase2((db) => {
    const insert = db.prepare(
      "INSERT INTO services (name, url, interval_minutes) VALUES (?, ?, 5)",
    );
    insert.run("Caído", "https://caido.example.test");
    insert.run("Novo", "https://novo.example.test");
    savePhase2(db, 1, "down", NOW - 4 * MINUTE);
  });

  expect(listServices().map(({ name, lastCheck }) => [name, lastCheck])).toEqual(
    [
      ["Novo", null],
      ["Caído", { status: "down", checkedAt: NOW - 4 * MINUTE }],
    ],
  );
  expect(listStatuses(NOW)).toEqual({
    1: {
      status: "down",
      checkedAt: NOW - 4 * MINUTE,
      week: { monitoredMs: 4 * MINUTE, downMs: 4 * MINUTE },
      month: { monitoredMs: 4 * MINUTE, downMs: 4 * MINUTE },
    },
  });
  expect(outages(1)).toEqual([
    { startedAt: NOW - 4 * MINUTE, endedAt: null, hasGap: false },
  ]);
});

test("critério 21: banco da fase 1 abre sem histórico", () => {
  const db = new DatabaseSync(database.path);
  db.exec(PHASE_1_SCHEMA);
  db.exec(
    "INSERT INTO services (name, url, interval_minutes) VALUES ('Antigo', 'https://antigo.example.test', 7)",
  );
  db.close();
  expect(getHistory(1, NOW)).toEqual({
    reading: expect.anything(),
    name: "Antigo",
    url: "https://antigo.example.test",
    status: null,
    outages: [],
    totalOutages: 0,
    now: NOW,
  });
});

test("reversão: o tempo em que a fase 2 rodou fica sem dados", () => {
  const id = add(1);
  save(id, "up", NOW - 3 * HOUR, NOW - 2 * HOUR);
  phase2((db) => {
    for (let at = NOW - 2 * HOUR; at < NOW; at += MINUTE) {
      savePhase2(db, id, "up", at);
    }
  });
  // 1 hora da fase 3, mais 1 minuto do limite, mais o último resultado.
  expect(listStatuses(NOW)[id]?.week).toEqual({
    monitoredMs: HOUR + 2 * MINUTE,
    downMs: 0,
  });
});

test("reversão: uma falha vista só pela fase 2 entra no histórico", () => {
  const id = add(1);
  save(id, "up", NOW - 2 * MINUTE);
  // Dentro do tempo em que o resultado da fase 3 ainda valeria.
  phase2((db) => savePhase2(db, id, "down", NOW - MINUTE));
  expect(outages(id)).toEqual([
    { startedAt: NOW - MINUTE, endedAt: null, hasGap: false },
  ]);
  expect(percents(id)).toEqual(["50,00%", "50,00%"]);
});

test.each(["up", "down"] as const)(
  "critérios 5, 12 e 21: na volta da fase 2 com o mesmo estado (%s), o último resultado vale inteiro",
  (status) => {
    const id = add(5);
    save(id, status, NOW - 12 * MINUTE);
    // Dentro do tempo em que o resultado da fase 3 ainda valeria.
    phase2((db) => savePhase2(db, id, status, NOW - 7 * MINUTE));

    const downMs = (ms: number) => (status === "down" ? ms : 0);
    expect(listStatuses(NOW)[id]?.week).toEqual({
      monitoredMs: 12 * MINUTE,
      downMs: downMs(12 * MINUTE),
    });
    expect(outages(id)).toEqual(
      status === "down"
        ? [{ startedAt: NOW - 12 * MINUTE, endedAt: null, hasGap: false }]
        : [],
    );
    // E não passa do limite de 2 intervalos.
    expect(listStatuses(NOW + HOUR)[id]?.week.monitoredMs).toBe(15 * MINUTE);
  },
);

test("critério 21: uma verificação nova não apaga o que a fase 2 viu por último", () => {
  const id = add(5);
  save(id, "up", NOW - 12 * MINUTE);
  phase2((db) => savePhase2(db, id, "down", NOW - 7 * MINUTE));
  save(id, "up", NOW - 2 * MINUTE);
  expect(outages(id)).toEqual([
    {
      startedAt: NOW - 7 * MINUTE,
      endedAt: NOW - 2 * MINUTE,
      hasGap: false,
    },
  ]);
});

/** Deixa um último resultado da fase 2, ainda fora do histórico. */
const pendingImports: [string, Status][] = [
  ["mesmo estado", "up"],
  ["estado diferente", "down"],
];

test.each(pendingImports)(
  "critério 21: a volta da fase 2 grava uma vez só (%s)",
  (_title, status) => {
    const id = add(5);
    save(id, "up", NOW - 12 * MINUTE);
    phase2((db) => savePhase2(db, id, status, NOW - 7 * MINUTE));
    expect(countWrites(() => listStatuses(NOW))).toBe(1);
    expect(countWrites(() => readAll(id))).toBe(0);
  },
);

test.each(pendingImports)(
  "critérios 18, 19 e 21: a volta da fase 2 é lida com o banco sem escrita (%s)",
  (_title, status) => {
    const id = add(5);
    save(id, "up", NOW - 12 * MINUTE);
    phase2((db) => savePhase2(db, id, status, NOW - 7 * MINUTE));
    const before = rows();

    chmodSync(database.path, 0o444);
    const readOnly = readAll(id);
    expect(readOnly.statuses[id]?.week).toEqual({
      monitoredMs: 12 * MINUTE,
      downMs: status === "down" ? 7 * MINUTE : 0,
    });
    expect(readOnly.history?.totalOutages).toBe(status === "down" ? 1 : 0);
    expect(rows()).toEqual(before);
    expect(() => save(id, "up", NOW)).toThrow("readonly");

    // Corrigida a permissão, o mesmo resultado passa a ficar gravado.
    chmodSync(database.path, 0o644);
    expect(readAll(id)).toEqual(readOnly);
    expect(rows()).not.toEqual(before);
  },
);

test.each(pendingImports)(
  "critério 15 do login: a página pública inclui a volta da fase 2 (%s)",
  (_title, status) => {
    const id = add(5);
    save(id, "up", NOW - 12 * MINUTE);
    phase2((db) => savePhase2(db, id, status, NOW - 7 * MINUTE));

    // A leitura pública vem primeiro, com o resultado ainda fora do histórico.
    const [open] = readPublicStatus(NOW).services;
    expect(open?.status?.week.downMs).toBe(status === "down" ? 7 * MINUTE : 0);
    expect(open?.status).toEqual(readServices(NOW).latest.checks[id]);
  },
);

test("trechos encurtados pelo relógio recuado são lidos sem gravar", () => {
  const id = add(5);
  save(id, "up", NOW);
  // Antes do trecho existente, que limita a validade deste resultado.
  save(id, "down", NOW - 3 * MINUTE);
  const other = add(5, "outro");
  save(other, "up", NOW - HOUR, NOW, 5 * MINUTE);
  // No meio do trecho existente, que é cortado aqui.
  save(other, "down", NOW - 8 * MINUTE);
  const before = rows();

  expect(countWrites(() => [readAll(id), readAll(other)])).toBe(0);
  chmodSync(database.path, 0o444);
  expect(listStatuses(NOW)[id]?.week).toEqual({
    monitoredMs: 3 * MINUTE,
    downMs: 3 * MINUTE,
  });
  expect(outages(id)).toHaveLength(1);
  expect(rows()).toEqual(before);
});

test("critério 22: reiniciar não cria nem divide quedas", async () => {
  const id = add(5);
  const restart = () => {
    scheduler?.stop();
    scheduler = new Scheduler(async () => "down");
    scheduler.start();
  };
  restart();
  await vi.advanceTimersByTimeAsync(12 * MINUTE);
  restart();
  await vi.advanceTimersByTimeAsync(12 * MINUTE);
  restart();
  await vi.advanceTimersByTimeAsync(12 * MINUTE);

  expect(outages(id, Date.now())).toEqual([
    { startedAt: NOW, endedAt: null, hasGap: false },
  ]);
  expect(listStatuses(Date.now())[id]?.week).toEqual({
    monitoredMs: 36 * MINUTE,
    downMs: 36 * MINUTE,
  });
});

test("critério 23: descarta o que passou de 30 dias e não toca nos cadastros", () => {
  const id = add(60);
  const idle = add(60, "parado");
  const services = rows("SELECT * FROM services");
  save(idle, "up", NOW - 100 * DAY);
  // Uma queda de uma hora por dia, durante 100 dias.
  for (let day = 100; day > 0; day--) {
    save(id, "down", NOW - day * DAY);
    save(id, "up", NOW - day * DAY + HOUR, NOW - (day - 1) * DAY, HOUR);
  }
  const kept = rows(`SELECT * FROM history WHERE service_id = ${id}`);
  // Dois trechos por dia, mais o que cruza o início dos 30 dias.
  expect(kept.length).toBeGreaterThanOrEqual(60);
  expect(kept.length).toBeLessThanOrEqual(62);
  expect(getHistory(id, NOW)?.totalOutages).toBe(30);
  expect(listStatuses(NOW)[id]?.month).toEqual({
    monitoredMs: 30 * DAY,
    downMs: 30 * HOUR,
  });
  expect(rows("SELECT * FROM services")).toEqual(services);
});

test("critério 23: mantém o início de uma queda antiga e em andamento", () => {
  const id = add(60);
  const start = NOW - 90 * DAY;
  save(id, "up", start - DAY, start, HOUR);
  // O app é desligado por 12 horas todos os dias.
  for (let day = 0; day < 90; day++) {
    save(id, "down", start + day * DAY, start + day * DAY + 12 * HOUR, HOUR);
  }
  expect(outages(id)).toEqual([
    { startedAt: start, endedAt: null, hasGap: true },
  ]);
  expect(rows().length).toBeLessThanOrEqual(32);

  // Terminada, continua no histórico por 30 dias e depois é descartada.
  save(id, "up", NOW, NOW + 29 * DAY, HOUR);
  expect(outages(id, NOW + 29 * DAY)).toEqual([
    { startedAt: start, endedAt: NOW, hasGap: true },
  ]);
  save(id, "up", NOW + 29 * DAY, NOW + 32 * DAY, HOUR);
  expect(getHistory(id, NOW + 32 * DAY)?.totalOutages).toBe(0);
  expect(rows()).toHaveLength(1);
});

test("relógio do servidor que volta não apaga nem duplica o histórico", () => {
  const id = add(5);
  save(id, "up", NOW - HOUR, NOW, 5 * MINUTE);
  // Volta alguns segundos, dentro do trecho atual.
  save(id, "up", NOW - 6 * MINUTE);
  expect(rows()).toHaveLength(1);
  save(id, "down", NOW - 5 * MINUTE + 1);
  save(id, "down", NOW);
  expect(listStatuses(NOW)[id]?.week).toEqual({
    monitoredMs: HOUR,
    downMs: 5 * MINUTE - 1,
  });

  // Volta para antes de tudo: o que já existia continua lá.
  save(id, "down", NOW - DAY);
  expect(outages(id).at(-1)).toEqual({
    startedAt: NOW - DAY,
    endedAt: NOW - HOUR,
    hasGap: true,
  });
  expect(listStatuses(NOW)[id]?.week.monitoredMs).toBe(HOUR + 10 * MINUTE);
});

test("critérios 2 a 7: a soma dos períodos é a de cada trecho recortado", () => {
  /** A regra da issue, trecho a trecho, sem os atalhos da consulta. */
  const expected = (id: number, now: number, days: number) => {
    const sum = { monitoredMs: 0, downMs: 0 };
    for (const row of stretches) {
      if (row.service_id !== id) continue;
      const start = Math.max(Number(row.started_at), now - days * DAY);
      const time = Math.max(0, Math.min(Number(row.ended_at), now) - start);
      sum.monitoredMs += time;
      if (row.down === 1) sum.downMs += time;
    }
    return sum;
  };
  // Sorteio com semente fixa, para o resultado ser sempre o mesmo.
  let seed = 7;
  const draw = (limit: number) =>
    (seed = (seed * 48_271) % 2_147_483_647) % limit;

  const ids = [add(1), add(60, "outro"), add(1_440, "diario")];
  const results = [];
  let at = NOW - 40 * DAY;
  for (let step = 0; step < 600; step++) {
    // Às vezes o app fica desligado, e às vezes o relógio recua.
    at += (draw(10) === 0 ? 2 * DAY : 3 * HOUR) - draw(5 * HOUR);
    if (at > NOW) at = NOW - 35 * DAY;
    const status = (["up", "slow", "down"] as const)[draw(3)] ?? "up";
    results.push({ serviceId: ids[step % 3] ?? 0, status, checkedAt: at });
  }
  saveChecks(results);

  const stretches = rows();
  const starts = stretches.map((row) => Number(row.started_at));
  // Instantes quaisquer e outros bem no limite de um trecho.
  const instants = [NOW, NOW - 5 * DAY, NOW - 20 * DAY, NOW + 3 * DAY];
  for (let step = 0; step < 40; step++) {
    const start = starts[draw(starts.length)] ?? NOW;
    instants.push(start, start + 7 * DAY, start + 30 * DAY + 1);
  }
  for (const now of instants) {
    const statuses = listStatuses(now);
    for (const id of ids) {
      const { week, month } = getHistory(id, now)?.status ?? {};
      expect({ week, month }).toEqual({
        week: expected(id, now, 7),
        month: expected(id, now, 30),
      });
      expect(statuses[id]).toMatchObject({ week, month });
    }
  }
});

test("critérios 17 e 18: a API responde 404 e não expõe a falha", async () => {
  const headers = { cookie: openSession() };
  const request = new Request("http://localhost/", { headers });
  const call = (id: string) =>
    getHistoryRoute(request, {
      params: Promise.resolve({ id }),
    });
  const id = add(1);
  expect((await call(String(id))).status).toBe(200);
  for (const invalid of ["99", "0", "-1", "1.5", "1e0", "abc", "9".repeat(30)]) {
    const response = await call(invalid);
    expect(response.status, invalid).toBe(404);
    expect(await response.json()).toEqual({
      message: "Serviço não encontrado.",
    });
  }

  chmodSync(database.path, 0o000);
  for (const response of [await call(String(id)), getStatusRoute(request)]) {
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).toContain("Não foi possível carregar");
    expect(body).not.toMatch(/SELECT|sqlite|unable|\.db|\n\s+at /i);
  }
  expect(log).toHaveBeenCalled();
});
