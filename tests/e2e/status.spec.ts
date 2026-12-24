import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "@playwright/test";
import {
  create,
  emptyMessage,
  expect,
  fill,
  form,
  items,
  skipConfirmation,
  startApp,
  test,
  type App,
} from "./app";
import type { LastChecks } from "@/lib/service";
import { fakeService, refusedUrl, type FakeService } from "../fake-service";

const services: FakeService[] = [];

async function fake(...args: Parameters<typeof fakeService>) {
  const service = await fakeService(...args);
  services.push(service);
  return service;
}

test.afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
});

async function finishedChecks(page: Page, app: App): Promise<number> {
  const response = await page.request.get(`${app.url}/api/status`);
  const { checks } = (await response.json()) as LastChecks;
  return Object.keys(checks).length;
}

test.describe("em outro fuso", () => {
  test.use({ timezoneId: "Asia/Tokyo" });

  test("critérios 1, 3, 4, 7 e 10: mostra o status e a hora no fuso do navegador", async ({
    page,
    app,
    databasePath,
  }) => {
    const cases: [string, string, string][] = [];
    for (const [code, label] of [
      [200, "No ar"],
      [401, "No ar"],
      [404, "Fora do ar"],
      [500, "Fora do ar"],
    ] as const) {
      const { url } = await fake((_request, response) =>
        response.writeHead(code).end("conteúdo interno"),
      );
      cases.push([`Resposta ${code}`, url, label]);
    }
    cases.push(["Conexão recusada", await refusedUrl(), "Fora do ar"]);
    for (const [name, url] of cases) await create(page, app, name, url);

    // As verificações terminam antes de qualquer página ser aberta.
    await expect
      .poll(() => finishedChecks(page, app), { timeout: 10_000 })
      .toBe(cases.length);
    await skipConfirmation(databasePath, 3);
    await expect
      .poll(
        async () => (await page.request.get(`${app.url}/api/status`)).text(),
        { timeout: 10_000 },
      )
      .not.toContain('"confirming"');

    await page.goto(app.url);
    for (const [name, , label] of cases) {
      const item = items(page).filter({ hasText: name });
      await expect(item.getByText(label, { exact: true })).toBeVisible();
      const time = item.getByRole("time");
      const iso = (await time.getAttribute("datetime")) ?? "";
      expect(Math.abs(Date.now() - Date.parse(iso))).toBeLessThan(30_000);
      await expect(time).toHaveText(
        new Date(iso).toLocaleString("pt-BR", { timeZone: "Asia/Tokyo" }),
      );
    }
    await expect(page.locator("body")).not.toContainText("conteúdo interno");
    await expect(page.locator("body")).not.toContainText("ECONNREFUSED");
  });
});

test("critérios 5, 6, 8 e 21: atualiza sozinho sem mexer no formulário", async ({
  page,
  app,
}) => {
  test.setTimeout(60_000);
  let respond = () => {};
  const service = await fake((_request, response) => {
    respond = () => response.end("ok");
  });
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));

  await page.goto(app.url);
  await fill(page, { url: service.url });
  await form(page).save.click();
  // O cadastro terminou, embora o serviço ainda não tenha respondido.
  await expect(items(page)).toContainText("Aguardando");
  await expect(items(page).getByRole("time")).toHaveCount(0);
  await expect.poll(() => service.requests.length, { timeout: 10_000 }).toBe(1);

  await fill(page, { name: "Digitando", url: "https://", interval: "" });
  await form(page).name.press("End");
  respond();

  await expect(items(page).getByText("No ar", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(form(page).name).toBeFocused();
  await expect(form(page).name).toHaveValue("Digitando");
  await expect(form(page).url).toHaveValue("https://");
  await expect(form(page).interval).toHaveValue("");

  // Só o servidor consultou o serviço, uma única vez.
  expect(service.requests).toHaveLength(1);
  expect(service.requests[0]?.headers["user-agent"]).toBe("central-homelab");
  expect(requested.filter((url) => url.startsWith(service.url))).toEqual([]);
});

test("critério 6: avisa se não consegue atualizar e se recupera", async ({
  page,
  app,
}) => {
  await page.clock.install();
  const { url } = await fake((_request, response) => response.end("ok"));
  await create(page, app, "Serviço Exemplo", url);
  await expect.poll(() => finishedChecks(page, app), { timeout: 10_000 }).toBe(1);
  await page.goto(app.url);
  await expect(items(page)).toContainText("No ar");

  const warning = page.getByText("Não foi possível atualizar os status.");
  await page.route("**/api/status", (route) => route.abort());
  await page.clock.runFor(10_000);
  await expect(warning).toBeVisible();
  await expect(items(page)).toContainText("No ar");

  await page.unroute("**/api/status");
  await page.clock.runFor(10_000);
  await expect(warning).toBeHidden();
});

test("critério 6: com o relógio do servidor recuado, mostra o resultado mais recente", async ({
  page,
  databasePath,
}) => {
  await page.clock.install();
  let code = 200;
  const service = await fake((_request, response) =>
    response.writeHead(code).end(),
  );
  const clockBack = `${databasePath}.recuar`;
  const app = await startApp(databasePath, undefined, {
    NODE_OPTIONS: "--import ./tests/clock-back.mjs",
    TEST_CLOCK_BACK: clockBack,
  });
  try {
    await create(page, app, "Serviço Exemplo", service.url);
    await expect.poll(() => finishedChecks(page, app), { timeout: 10_000 }).toBe(1);
    await page.goto(app.url);
    const item = items(page).filter({ hasText: "Serviço Exemplo" });
    await expect(item).toContainText("No ar");
    const time = item.getByRole("time");
    const before = Date.parse((await time.getAttribute("datetime")) ?? "");

    // Uma consulta lê "No ar", mas a resposta só chega à página bem depois.
    let held: string | undefined;
    let deliver = async () => {};
    await page.route(
      "**/api/status",
      async (route) => {
        const response = await route.fetch();
        deliver = () => route.fulfill({ response });
        held = await response.text();
      },
      { times: 1 },
    );
    await page.clock.runFor(10_000);
    // Sem o status antigo já capturado, o teste compararia respostas iguais.
    await expect.poll(() => held).toContain('"up"');
    expect(held).not.toContain('"down"');

    code = 500;
    writeFileSync(clockBack, "");
    await expect.poll(() => service.requests.length).toBe(2);
    await skipConfirmation(databasePath);
    await expect
      .poll(async () => (await page.request.get(`${app.url}/api/status`)).text())
      .toContain('"down"');

    // Cadastrar outro serviço traz a lista atual antes da resposta atrasada.
    await fill(page, {
      name: "Outro Serviço",
      url: service.url,
      interval: "1",
    });
    await form(page).save.click();
    await expect(items(page)).toHaveCount(2);
    await expect(item).toContainText("Fora do ar");
    const delivered = page.waitForEvent("requestfinished", (request) =>
      request.url().endsWith("/api/status"),
    );
    await deliver();
    await delivered;
    await page.waitForTimeout(300);
    // Sem nova tentativa: a consulta seguinte esconderia uma troca indevida.
    expect(await item.textContent()).toContain("Fora do ar");

    // E a consulta periódica aceita um resultado com hora anterior.
    code = 200;
    const database = new DatabaseSync(databasePath, { timeout: 5_000 });
    database.exec("UPDATE last_checks SET checked_at = checked_at - 60000");
    database.close();
    await expect
      .poll(async () => (await page.request.get(`${app.url}/api/status`)).text())
      .not.toContain('"down"');
    await page.clock.runFor(10_000);
    await expect(item).toContainText("No ar");
    const after = Date.parse((await time.getAttribute("datetime")) ?? "");
    expect(before - after).toBeGreaterThan(55 * 60_000);
  } finally {
    await app.stop();
  }
});

test("critérios 11 e 13: reinicia com o último status e não repete com várias abas", async ({
  page,
  context,
  databasePath,
}) => {
  test.setTimeout(60_000);
  let code = 200;
  const service = await fake((_request, response) =>
    response.writeHead(code).end(),
  );
  const first = await startApp(databasePath);
  try {
    await create(page, first, "Serviço Exemplo", service.url);
    await expect.poll(() => finishedChecks(page, first), { timeout: 10_000 }).toBe(1);
  } finally {
    await first.stop();
  }

  const second = await startApp(databasePath);
  try {
    for (const tab of [page, await context.newPage(), await context.newPage()]) {
      await tab.goto(second.url);
      await expect(items(tab)).toContainText("No ar");
    }
    expect(service.requests).toHaveLength(1);
  } finally {
    await second.stop();
  }

  // Com o app parado, faz a última verificação parecer vencida.
  const database = new DatabaseSync(databasePath);
  database.exec("UPDATE last_checks SET checked_at = checked_at - 60000");
  database.close();
  code = 500;

  const third = await startApp(databasePath);
  try {
    await expect
      .poll(() => service.requests.length, { timeout: 10_000 })
      .toBe(2);
    await skipConfirmation(databasePath);
    await page.goto(third.url);
    await expect(items(page)).toContainText("Fora do ar", { timeout: 30_000 });
  } finally {
    await third.stop();
  }
});

test("critério 14: encerra sem esperar uma verificação em andamento", async ({
  page,
  databasePath,
}) => {
  const service = await fake(() => {});
  const app = await startApp(databasePath);
  try {
    await create(page, app, "Sem resposta", service.url);
    await expect
      .poll(() => service.requests.length, { timeout: 10_000 })
      .toBe(1);
  } finally {
    const startedAt = Date.now();
    await app.stop();
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  }
});

test("critério 15: sem serviços, mantém a mensagem de lista vazia", async ({
  page,
  app,
}) => {
  await page.goto(app.url);
  await expect(emptyMessage(page)).toBeVisible();
  await expect(page.getByText("Aguardando")).toHaveCount(0);
});
