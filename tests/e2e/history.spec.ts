import { chmodSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { createService, saveChecks } from "@/lib/db";
import { formatDuration } from "@/lib/history";
import { checksBetween, DAY, HOUR, MINUTE } from "../checks";
import { fakeService } from "../fake-service";
import { expect, items, startApp, test as base, type App } from "./app";

/** Usa o banco do teste diretamente, sem passar pelo app. */
function prepare<T>(databasePath: string, run: () => T): T {
  const previous = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = databasePath;
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
  }
}

/**
 * Sobe o app só depois de preparar o banco. Com intervalo de 60 minutos e uma
 * verificação recente, ele não consulta o serviço durante o teste.
 */
const test = base.extend<{
  startWith: <T>(
    run: () => T,
    env?: Record<string, string>,
  ) => Promise<{ app: App; data: T }>;
}>({
  startWith: async ({ databasePath }, provide) => {
    const apps: App[] = [];
    await provide(async (run, env) => {
      const data = prepare(databasePath, run);
      const app = await startApp(databasePath, undefined, env);
      apps.push(app);
      return { app, data };
    });
    await Promise.all(apps.map((app) => app.stop()));
  },
});

const add = (name: string) =>
  createService({
    name,
    url: `https://${name}.example.test`,
    intervalMinutes: 60,
  }).id;

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("em outro fuso e em tela estreita", () => {
  test.use({
    timezoneId: "Asia/Tokyo",
    viewport: { width: 375, height: 700 },
  });

  test("critérios 1, 7, 8, 9, 10, 12 e 25: da lista ao histórico, e de volta", async ({
    page,
    startWith,
  }) => {
    const now = Date.now();
    const start = now - 10 * HOUR;
    const { app, data: id } = await startWith(() => {
      const service = add("instavel".repeat(10));
      saveChecks([
        // Queda de 9 dias atrás, com o app desligado antes do fim dela.
        { serviceId: service, status: "down", checkedAt: now - 9 * DAY },
        ...checksBetween(service, "up", start, start + 9 * HOUR, HOUR),
        { serviceId: service, status: "down", checkedAt: now - HOUR + MINUTE },
      ]);
      return service;
    });

    await page.goto(app.url);
    await expect(items(page)).toContainText(
      /Disponibilidade em 7 dias: 90,\d\d% \(monitorado por 10 h/,
    );
    await expect(items(page)).toContainText(
      /Disponibilidade em 30 dias: 7\d,\d\d% \(monitorado por 12 h/,
    );
    await noHorizontalScroll(page);

    await page.getByRole("link", { name: "Ver histórico de instavel" }).click();
    await expect(page).toHaveURL(`${app.url}/servicos/${id}`);
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await expect(page.getByRole("heading", { level: 1 })).toContainText(
        "instavel",
      );
      await expect(page.getByText("Total: 2 quedas.")).toBeVisible();
      await expect(items(page)).toHaveCount(2);

      const current = items(page).first();
      await expect(current).toContainText("Fim: Em andamento");
      await expect(current).toContainText("Duração: 59 min");
      await expect(current).not.toContainText("sem dados");
      await expect(current.getByRole("time")).toHaveText(
        new Date(now - HOUR + MINUTE).toLocaleString("pt-BR", {
          timeZone: "Asia/Tokyo",
        }),
      );
      const old = items(page).last();
      await expect(old.getByRole("time")).toHaveCount(2);
      await expect(old).toContainText(
        `Duração: ${formatDuration(9 * DAY - 10 * HOUR)}`,
      );
      await expect(old).toContainText("Houve tempo sem dados");
      await noHorizontalScroll(page);
    }

    await page.getByRole("link", { name: "Voltar para a lista" }).click();
    await expect(page).toHaveURL(`${app.url}/`);
    await expect(items(page)).toContainText("Fora do ar");
  });
});

test("critérios 15 e 16: sem verificação e sem quedas", async ({
  page,
  startWith,
}) => {
  // Nunca responde, então a primeira verificação não termina durante o teste.
  const silent = await fakeService(() => {});
  try {
    const { app, data } = await startWith(() => {
      const stableId = add("estavel");
      saveChecks([
        { serviceId: stableId, status: "up", checkedAt: Date.now() - MINUTE },
      ]);
      const waitingId = createService({
        name: "aguardando",
        url: silent.url,
        intervalMinutes: 60,
      }).id;
      return { waiting: waitingId, stable: stableId };
    });

    await page.goto(app.url);
    const item = items(page).filter({ hasText: "aguardando" });
    await expect(item).toContainText("Disponibilidade em 7 dias: Sem dados");
    await expect(item).toContainText("Disponibilidade em 30 dias: Sem dados");
    await expect(item).not.toContainText("%");

    await page.goto(`${app.url}/servicos/${data.waiting}`);
    await expect(page.locator("main")).toContainText("Sem dados: nenhuma");
    await expect(page.locator("main")).not.toContainText("%");
    await expect(page.locator("main")).not.toContainText("Nenhuma queda");

    await page.goto(`${app.url}/servicos/${data.stable}`);
    await expect(
      page.getByText("Nenhuma queda registrada no período."),
    ).toBeVisible();
    await expect(page.locator("main")).toContainText("100,00%");
    await expect(items(page)).toHaveCount(0);
  } finally {
    await silent.close();
  }
});

test("critério 13: informa o total quando há mais de 50 quedas", async ({
  page,
  startWith,
}) => {
  const { app, data: id } = await startWith(() => {
    const service = add("oscilante");
    const start = Date.now() - 120 * MINUTE;
    saveChecks(
      checksBetween(service, "down", start, start + 120 * MINUTE, MINUTE).map(
        (check, index) =>
          index % 2 === 0 ? check : { ...check, status: "up" as const },
      ),
    );
    return service;
  });
  await page.goto(`${app.url}/servicos/${id}`);
  await expect(
    page.getByText("Mostrando as 50 quedas mais recentes, de um total de 60."),
  ).toBeVisible();
  await expect(items(page)).toHaveCount(50);
});

test("critério 14: a lista e o histórico abertos se atualizam sozinhos", async ({
  page,
  context,
  databasePath,
  startWith,
}) => {
  test.setTimeout(60_000);
  const { app, data: id } = await startWith(() => {
    const service = add("servico");
    saveChecks([
      { serviceId: service, status: "up", checkedAt: Date.now() - 2 * MINUTE },
    ]);
    return service;
  });
  const history = await context.newPage();
  await page.goto(app.url);
  await history.goto(`${app.url}/servicos/${id}`);
  await expect(items(page)).toContainText("100,00%");
  await expect(history.getByText("Nenhuma queda")).toBeVisible();

  prepare(databasePath, () =>
    saveChecks([
      { serviceId: id, status: "down", checkedAt: Date.now() - MINUTE },
    ]),
  );
  // Juntas, para que os 30 segundos valham para as duas páginas.
  await Promise.all([
    expect(items(page)).toContainText(/em 7 dias: [45]\d,\d\d%/, {
      timeout: 30_000,
    }),
    expect(items(history)).toContainText("Em andamento", { timeout: 30_000 }),
  ]);
});

test("critério 14: com o relógio do servidor recuado, a lista e o histórico abertos seguem o resultado novo", async ({
  page,
  context,
  databasePath,
  startWith,
}) => {
  await page.clock.install();
  let code = 200;
  const service = await fakeService((_request, response) =>
    response.writeHead(code).end(),
  );
  try {
    const clockBack = `${databasePath}.recuar`;
    const { app, data: id } = await startWith(
      () => {
        const created = createService({
          name: "servico",
          url: service.url,
          intervalMinutes: 1,
        }).id;
        const now = Date.now();
        saveChecks(checksBetween(created, "up", now - 2 * HOUR, now, MINUTE));
        return created;
      },
      {
        NODE_OPTIONS: "--import ./tests/clock-back.mjs",
        TEST_CLOCK_BACK: clockBack,
      },
    );
    const path = `/api/services/${id}/history`;
    const read = async () => (await fetch(`${app.url}${path}`)).text();
    await expect.poll(() => service.requests.length).toBe(1);

    const history = await context.newPage();
    await page.goto(app.url);
    await history.goto(`${app.url}/servicos/${id}`);
    for (const tab of [page, history]) {
      await expect(tab.locator("main")).toContainText("No ar");
      await expect(tab.locator("main")).toContainText("100,00%");
    }

    // Uma consulta lê "No ar", mas a resposta só chega à página bem depois.
    let held: string | undefined;
    let deliver = async () => {};
    await history.route(
      `**${path}`,
      async (route) => {
        const response = await route.fetch();
        deliver = () => route.fulfill({ response });
        held = await response.text();
      },
      { times: 1 },
    );
    await page.clock.runFor(10_000);
    await expect.poll(() => held).toContain('"up"');
    expect(held).not.toContain('"down"');

    code = 500;
    writeFileSync(clockBack, "");
    await expect.poll(read).toContain('"down"');
    await page.clock.runFor(10_000);
    const outage = items(history).filter({ hasText: "Em andamento" });
    for (const tab of [page, history]) {
      await expect(tab.locator("main")).toContainText("Fora do ar");
      await expect(tab.locator("main")).not.toContainText("100,00%");
    }
    await expect(outage).toHaveCount(1);

    const delivered = history.waitForEvent("requestfinished", (request) =>
      request.url().endsWith(path),
    );
    await deliver();
    await delivered;
    await history.waitForTimeout(300);
    // Sem nova tentativa: a consulta seguinte esconderia uma troca indevida.
    expect(await history.locator("main").textContent()).toContain("Fora do ar");
    expect(await outage.count()).toBe(1);
  } finally {
    await service.close();
  }
});

test("critério 17: serviço inexistente ou id inválido responde 404", async ({
  page,
  app,
}) => {
  for (const id of ["99", "0", "abc", "1.5", "-1"]) {
    const response = await page.goto(`${app.url}/servicos/${id}`);
    expect(response?.status(), id).toBe(404);
    await expect(
      page.getByRole("heading", { name: "Serviço não encontrado" }),
    ).toBeVisible();
  }
  await page.getByRole("link", { name: "Voltar para a lista" }).click();
  await expect(page).toHaveURL(`${app.url}/`);
});

test("critério 18: sem leitura do banco, mostra erro, e não ausência de dados", async ({
  page,
  databasePath,
  startWith,
}) => {
  await page.clock.install();
  const { app, data: id } = await startWith(() => {
    const service = add("servico");
    saveChecks([
      { serviceId: service, status: "up", checkedAt: Date.now() - MINUTE },
    ]);
    return service;
  });
  const address = `${app.url}/servicos/${id}`;
  await page.goto(address);
  await expect(page.getByText("Nenhuma queda")).toBeVisible();

  chmodSync(databasePath, 0o000);
  const stale = page.getByText("Não foi possível atualizar o histórico.");
  await page.clock.runFor(10_000);
  await expect(stale).toBeVisible();

  for (const [url, message] of [
    [address, "Não foi possível carregar o histórico."],
    [app.url, "Não foi possível carregar os serviços."],
  ] as const) {
    await page.goto(url);
    const main = page.locator("main");
    await expect(main).toContainText(message);
    await expect(main).not.toContainText(/Sem dados|Nenhuma queda|SELECT|\.db/);
  }

  chmodSync(databasePath, 0o644);
  await page.goto(address);
  await expect(page.getByText("Nenhuma queda")).toBeVisible();
});
