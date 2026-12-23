import { chmodSync, writeFileSync } from "node:fs";
import { createService, saveChecks } from "@/lib/db";
import type { Status } from "@/lib/service";
import { checksBetween, DAY, HOUR, MINUTE } from "../checks";
import { fakeService, type FakeService } from "../fake-service";
import {
  anonymousTest,
  expect,
  inDatabase,
  items,
  START,
  startApp,
  test as signedInTest,
} from "./app";

anonymousTest.use({ localOnly: true });
signedInTest.use({ localOnly: true });

const URL_MARK = "endereco-privado";
const WEBHOOK_MARK = "webhook-ficticio";

/**
 * Grava também uma hora de verificações para cada status, até now. oldOutage
 * acrescenta uma queda que só entra nos 30 dias.
 */
function add(
  service: FakeService,
  name: string,
  statuses: Status[],
  { now = Date.now(), oldOutage = false } = {},
) {
  const { id } = createService({
    name,
    url: `${service.url}${URL_MARK}/${encodeURIComponent(name)}`,
    intervalMinutes: 60,
  });
  if (oldOutage) {
    saveChecks([{ serviceId: id, status: "down", checkedAt: now - 9 * DAY }]);
  }
  statuses.forEach((status, index) => {
    const end = now - (statuses.length - 1 - index) * HOUR;
    saveChecks(checksBetween(id, status, end - HOUR + MINUTE, end, 30 * MINUTE));
  });
}

signedInTest(
  "critérios 15, 16 e 17: mostra os mesmos valores da lista, sem URLs nem ações",
  async ({ page, browser, databasePath, service }) => {
    // Com o relógio do servidor parado, as duas páginas leem no mesmo instante.
    const now = Date.now();
    await inDatabase(databasePath, () => {
      add(service, "No Ar", ["down", "up"], { now, oldOutage: true });
      add(service, "Lento", ["slow"], { now });
      add(service, "Caído", ["up", "down"], { now });
    });
    const app = await startApp(
      databasePath,
      START,
      {
        ALERT_WEBHOOK_URL: `${service.url}${WEBHOOK_MARK}`,
        NODE_OPTIONS: "--import ./tests/fixed-clock.mjs",
        TEST_NOW: String(now),
      },
    );
    const context = await browser.newContext();
    try {
      const visitor = await context.newPage();
      const responses: Promise<string>[] = [];
      const methods = new Set<string>();
      visitor.on("response", (response) => {
        methods.add(response.request().method());
        responses.push(
          response.text().then((body) => JSON.stringify(response.headers()) + body),
        );
      });
      await page.goto(app.url);
      await visitor.goto(`${app.url}/status`);
      await visitor.waitForResponse("**/api/public-status", { timeout: 30_000 });

      for (const [name, label] of [
        ["No Ar", "No ar"],
        ["Lento", "Lento"],
        ["Caído", "Fora do ar"],
      ] as const) {
        const [admin, open] = [page, visitor].map((tab) =>
          items(tab).filter({ has: tab.getByText(name, { exact: true }) }),
        );
        if (!admin || !open) throw new Error("Falta uma página.");
        await expect(open).toContainText(label);
        const iso = await admin.getByRole("time").getAttribute("datetime");
        await expect(open.getByRole("time")).toHaveAttribute("datetime", iso ?? "");
        const summary = await admin.locator(".summary").innerText();
        expect(await open.locator(".summary").innerText()).toBe(summary);
        const percents: string[] = summary.match(/\d+,\d\d%/g) ?? [];
        expect(percents).toHaveLength(2);
        // Só "Lento" tem 100%, e só "No Ar" tem queda fora dos 7 dias.
        expect(percents.includes("100,00%")).toBe(name === "Lento");
        expect(percents[0] !== percents[1]).toBe(name === "No Ar");
      }

      const texts = await Promise.all(responses);
      expect(texts.length).toBeGreaterThan(2);
      for (const text of [...texts, await visitor.content()]) {
        expect(text).not.toContain(URL_MARK);
        expect(text).not.toContain(WEBHOOK_MARK);
      }
      await expect(visitor.locator("body")).not.toContainText(/avisos|webhook/i);
      expect([...methods]).toEqual(["GET"]);
      await expect(visitor.locator("form, input, button, a")).toHaveCount(0);
    } finally {
      await context.close();
      await app.stop();
    }
  },
);

anonymousTest.describe("em tela estreita", () => {
  anonymousTest.use({ viewport: { width: 375, height: 700 } });

  anonymousTest(
    "critérios 17, 18 e 21: começa vazia e recebe serviços novos sozinha",
    async ({ page, app, databasePath, service }) => {
      // Adianta a atualização da página para antes de a verificação desistir.
      await page.clock.install();
      // Nunca responde, então "Novo" fica sem verificação concluída.
      const silent = await fakeService(() => {});
      try {
        await page.goto(`${app.url}/status`);
        await expect(page.getByText("Ainda não há nenhum serviço")).toBeVisible();

        const name = "palavralonga".repeat(6);
        await inDatabase(databasePath, () => {
          add(service, name, ["up"]);
          createService({ name: "Novo", url: silent.url, intervalMinutes: 60 });
        });
        await page.clock.runFor(10_000);
        await expect(items(page)).toHaveText([/^Novo.*Aguardando/, new RegExp(name)]);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(375);
      } finally {
        await silent.close();
      }
    },
  );
});

anonymousTest(
  "critério 19: falha de leitura dá aviso genérico, e a página se recupera",
  async ({ page, app, databasePath, service }) => {
    await page.clock.install();
    await inDatabase(databasePath, () => add(service, "Serviço Exemplo", ["up"]));
    await page.goto(`${app.url}/status`);
    await expect(items(page)).toContainText("No ar");

    const body = page.locator("body");
    const internals = /DATABASE|sqlite|unable|\.db|\/tmp/i;
    chmodSync(databasePath, 0o000);
    await page.clock.runFor(10_000);
    await expect(body).toContainText("Não foi possível atualizar os status.");
    await expect(body).not.toContainText(internals);

    await page.reload();
    await expect(body).toContainText("Não foi possível carregar os status.");
    await expect(items(page)).toHaveCount(0);
    expect(await page.content()).not.toContain(databasePath);
    await expect(body).not.toContainText(internals);

    chmodSync(databasePath, 0o644);
    await page.clock.runFor(10_000);
    await expect(items(page)).toContainText("No ar");
    await expect(body).not.toContainText("Não foi possível");
  },
);

anonymousTest(
  "critério 17: com o relógio do servidor recuado, a página segue o resultado novo",
  async ({ page, databasePath }) => {
    await page.clock.install();
    let code = 200;
    const service = await fakeService((_request, response) =>
      response.writeHead(code).end(),
    );
    const clockBack = `${databasePath}.recuar`;
    await inDatabase(databasePath, () =>
      createService({
        name: "Serviço Exemplo",
        url: service.url,
        intervalMinutes: 1,
      }),
    );
    const app = await startApp(databasePath, START, {
      NODE_OPTIONS: "--import ./tests/clock-back.mjs",
      TEST_CLOCK_BACK: clockBack,
    });
    const read = async () =>
      (await fetch(`${app.url}/api/public-status`)).text();
    try {
      await expect.poll(read, { timeout: 10_000 }).toContain('"up"');
      await page.goto(`${app.url}/status`);
      await expect(items(page)).toContainText("No ar");
      const time = items(page).getByRole("time");
      const before = Date.parse((await time.getAttribute("datetime")) ?? "");

      code = 500;
      writeFileSync(clockBack, "");
      await expect.poll(read, { timeout: 10_000 }).toContain('"down"');
      await page.clock.runFor(10_000);
      await expect(items(page)).toContainText("Fora do ar");
      const after = Date.parse((await time.getAttribute("datetime")) ?? "");
      expect(before - after).toBeGreaterThan(55 * 60_000);
    } finally {
      await app.stop();
      await service.close();
    }
  },
);
