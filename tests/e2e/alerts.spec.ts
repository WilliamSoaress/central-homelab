import { chmodSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fakeService } from "../fake-service";
import { fakeWebhook } from "../fake-webhook";
import { expect, items, START, startApp, test, type App } from "./app";

const TOKEN = "token-ficticio";

async function create(app: App, name: string, url: string) {
  const response = await fetch(`${app.url}/api/services`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, url, interval: "1" }),
  });
  expect(response.status).toBe(201);
}

/** Recua um minuto em tudo o que foi gravado, para não esperar o intervalo. */
function skipMinute(databasePath: string) {
  const database = new DatabaseSync(databasePath, { timeout: 5_000 });
  database.exec(`BEGIN IMMEDIATE;
    UPDATE last_checks SET checked_at = checked_at - 60000;
    UPDATE history SET started_at = started_at - 60000, ended_at = ended_at - 60000;
    UPDATE alerted_outages SET started_at = started_at - 60000;
    COMMIT`);
  database.close();
}

test("critérios 1, 2, 7, 10, 21, 22 e 23: ciclo completo de queda e volta", async ({
  page,
  databasePath,
}) => {
  test.setTimeout(60_000);
  let code = 200;
  const service = await fakeService((_request, response) =>
    response.writeHead(code).end("detalhe interno"),
  );
  const webhook = await fakeWebhook((_request, response) =>
    response.end("resposta do webhook"),
  );
  const address = `${webhook.url}${TOKEN}`;
  const app = await startApp(databasePath, START, { ALERT_WEBHOOK_URL: address });
  const name = 'Serviço "1" <b>🚀</b>';
  try {
    await create(app, name, service.url);
    await page.goto(app.url);
    await expect(page.getByText("Avisos de queda e de volta: ativados.")).toBeVisible();
    await expect(items(page)).toContainText("No ar", { timeout: 30_000 });
    expect(webhook.received).toEqual([]);

    code = 500;
    skipMinute(databasePath);
    await expect.poll(() => webhook.received.length, { timeout: 10_000 }).toBe(1);
    await expect(items(page)).toContainText("Fora do ar", { timeout: 30_000 });

    code = 200;
    skipMinute(databasePath);
    await expect.poll(() => webhook.received.length, { timeout: 10_000 }).toBe(2);

    const [down, up] = webhook.received.map(({ alert }) => alert);
    expect(down).toMatchObject({ event: "down", service: { id: 1, name }, endedAt: null });
    expect(up).toMatchObject({ event: "up", service: { id: 1, name } });
    // A queda recuou um minuto junto com o banco.
    expect(Date.parse(up?.startedAt ?? "")).toBe(
      Date.parse(down?.startedAt ?? "") - 60_000,
    );

    await page.goto(`${app.url}/servicos/1`);
    const times = items(page).getByRole("time");
    await expect(times).toHaveCount(2);
    await expect(times.first()).toHaveAttribute("datetime", up?.startedAt ?? "");
    await expect(times.last()).toHaveAttribute("datetime", up?.endedAt ?? "");

    for (const { headers, body } of webhook.received) {
      expect(headers.cookie).toBeUndefined();
      expect(body).not.toContain(service.url);
      expect(body).not.toContain("detalhe interno");
      expect(body).not.toContain(databasePath);
    }
    for (const path of ["/", "/servicos/1", "/api/status", "/api/services/1/history"]) {
      const content = await (await fetch(app.url + path)).text();
      expect(content, path).not.toContain(TOKEN);
      expect(content, path).not.toContain("resposta do webhook");
    }
    expect(app.output()).not.toContain(TOKEN);
    expect(app.output()).not.toContain("resposta do webhook");
  } finally {
    await app.stop();
    await Promise.all([service.close(), webhook.close()]);
  }
});

for (const [value, label] of [
  ["", "desativados."],
  [`ftp://webhook.example.test/${TOKEN}`, "desativados, porque a configuração é inválida."],
] as const) {
  test(`critérios 8, 9 e 10: lista mostra avisos ${label}`, async ({
    page,
    databasePath,
  }) => {
    await page.setViewportSize({ width: 375, height: 700 });
    const app = await startApp(databasePath, START, { ALERT_WEBHOOK_URL: value });
    try {
      await page.goto(app.url);
      await expect(
        page.getByText(`Avisos de queda e de volta: ${label}`, { exact: true }),
      ).toBeVisible();
      expect(await page.content()).not.toContain(TOKEN);
      expect(app.output()).not.toContain(TOKEN);
      expect(app.output().includes("ALERT_WEBHOOK_URL é inválida")).toBe(value !== "");
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(375);
    } finally {
      await app.stop();
    }
  });
}

test("critérios 18 e 20: webhook travado não prende a página nem o encerramento", async ({
  page,
  databasePath,
}) => {
  const service = await fakeService((_request, response) =>
    response.writeHead(500).end(),
  );
  const webhook = await fakeWebhook(() => {});
  const app = await startApp(databasePath, START, { ALERT_WEBHOOK_URL: webhook.url });
  try {
    await create(app, "Serviço Exemplo", service.url);
    await expect.poll(() => webhook.received.length, { timeout: 10_000 }).toBe(1);
    await page.goto(app.url);
    await expect(items(page)).toContainText("Fora do ar");
  } finally {
    const startedAt = Date.now();
    await app.stop();
    const elapsed = Date.now() - startedAt;
    await Promise.all([service.close(), webhook.close()]);
    expect(elapsed).toBeLessThan(3_000);
  }
});

function query(databasePath: string, sql: string) {
  const database = new DatabaseSync(databasePath, { timeout: 5_000 });
  try {
    return database.prepare(sql).all();
  } finally {
    database.close();
  }
}

/** Tira ou devolve a escrita do banco e da pasta dele. */
function setWritable(databasePath: string, writable: boolean) {
  chmodSync(databasePath, writable ? 0o644 : 0o444);
  chmodSync(dirname(databasePath), writable ? 0o755 : 0o555);
}

const DISCARDED = "Avisos pendentes descartados porque o app reiniciou: 1.";

for (const [label, writable] of [
  ["com a escrita de volta", true],
  ["ainda sem escrita", false],
] as const) {
  test(`critério 12: desativado sem escrita no banco e na pasta, reativado ${label}`, async ({
    page,
    databasePath,
  }) => {
    test.setTimeout(60_000);
    let serviceCode = 500;
    const service = await fakeService((_request, response) =>
      response.writeHead(serviceCode).end(),
    );
    let code = 503;
    const webhook = await fakeWebhook((_request, response) =>
      response.writeHead(code).end(),
    );
    let app = await startApp(databasePath, START, { ALERT_WEBHOOK_URL: webhook.url });
    try {
      await create(app, "Serviço Exemplo", service.url);
      await expect.poll(() => webhook.received.length, { timeout: 10_000 }).toBe(1);
      await app.stop();
      expect(query(databasePath, "SELECT attempts FROM alerts")).toEqual([{ attempts: 1 }]);
      // Vence a nova tentativa, para não esperar 1 minuto.
      query(databasePath, "UPDATE alerts SET next_attempt_at = 0");

      setWritable(databasePath, false);
      app = await startApp(databasePath);
      await page.goto(app.url);
      await expect(page.getByText("Avisos de queda e de volta: desativados.")).toBeVisible();
      await app.stop();
      expect(query(databasePath, "SELECT * FROM alerts")).toHaveLength(1);

      setWritable(databasePath, writable);
      code = 204;
      app = await startApp(databasePath, START, { ALERT_WEBHOOK_URL: webhook.url });
      await page.goto(app.url);
      await expect(page.getByText("Avisos de queda e de volta: ativados.")).toBeVisible();
      await page.waitForTimeout(3_000);
      expect(webhook.received).toHaveLength(1);
      expect(app.output()).toContain(DISCARDED);

      // Sem reiniciar, a volta é avisada quando há escrita, e só ela.
      setWritable(databasePath, true);
      await expect.poll(() => query(databasePath, "SELECT * FROM alerts").length).toBe(0);
      serviceCode = 200;
      skipMinute(databasePath);
      await expect.poll(() => webhook.received.length, { timeout: 10_000 }).toBe(2);
      expect(webhook.received.map(({ alert }) => alert.event)).toEqual(["down", "up"]);
    } finally {
      await app.stop();
      await Promise.all([service.close(), webhook.close()]);
    }
  });
}

for (const [label, signal] of [
  ["normal", "SIGTERM"],
  ["abrupto", "SIGKILL"],
] as const) {
  test(`critérios 13 e 14: depois de encerramento ${label}, o pendente não sai e a volta sai`, async ({
    databasePath,
  }) => {
    test.setTimeout(60_000);
    let serviceCode = 500;
    const service = await fakeService((_request, response) =>
      response.writeHead(serviceCode).end(),
    );
    // Nunca responde: o aviso está em envio quando o app para.
    const before = await fakeWebhook(() => {});
    const after = await fakeWebhook();
    let app = await startApp(databasePath, START, { ALERT_WEBHOOK_URL: before.url });
    try {
      await create(app, "Serviço Exemplo", service.url);
      await expect.poll(() => before.received.length, { timeout: 10_000 }).toBe(1);
      await app.stop(signal);
      query(databasePath, "UPDATE alerts SET next_attempt_at = 0");

      app = await startApp(databasePath, START, { ALERT_WEBHOOK_URL: `${after.url}${TOKEN}` });
      await expect.poll(() => app.output()).toContain(DISCARDED);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect(after.received).toEqual([]);

      serviceCode = 200;
      skipMinute(databasePath);
      await expect.poll(() => after.received.length, { timeout: 10_000 }).toBe(1);
      expect(after.received[0]?.alert.event).toBe("up");
      expect(before.received).toHaveLength(1);
      expect(app.output()).not.toContain(TOKEN);
      expect(app.output()).not.toContain("Serviço Exemplo");
      await app.stop();

      // Nada pendente: o reinício seguinte não informa descarte.
      app = await startApp(databasePath, START, { ALERT_WEBHOOK_URL: after.url });
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect(app.output()).not.toContain("descartados");
      expect(after.received).toHaveLength(1);
    } finally {
      await app.stop();
      await Promise.all([service.close(), before.close(), after.close()]);
    }
  });
}
