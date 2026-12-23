import { chmodSync } from "node:fs";
import { createService, saveChecks } from "@/lib/db";
import type { Status } from "@/lib/service";
import { checksBetween, HOUR, MINUTE } from "../checks";
import {
  anonymousTest,
  expect,
  inDatabase,
  items,
  START,
  startApp,
  test as signedInTest,
} from "./app";

const URL_MARK = "endereco-privado";
const WEBHOOK_MARK = "webhook-ficticio";

/** Com verificação recente e intervalo longo, o app não consulta o serviço. */
function add(name: string, ...statuses: Status[]) {
  const { id } = createService({
    name,
    url: `https://${URL_MARK}.example.test/${encodeURIComponent(name)}`,
    intervalMinutes: 60,
  });
  const now = Date.now();
  statuses.forEach((status, index) => {
    const end = now - (statuses.length - 1 - index) * HOUR;
    saveChecks(checksBetween(id, status, end - HOUR + MINUTE, end, 30 * MINUTE));
  });
  return id;
}

signedInTest(
  "critérios 15, 16 e 17: mostra os mesmos valores da lista, sem URLs nem ações",
  async ({ page, browser, databasePath }) => {
    await inDatabase(databasePath, () => {
      add("No Ar", "down", "up");
      add("Lento", "slow");
      add("Caído", "up", "down");
    });
    const app = await startApp(
      databasePath,
      START,
      `http://127.0.0.1:9/${WEBHOOK_MARK}`,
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
        const percents = (await admin.innerText()).match(/\d+,\d\d%/g);
        expect(percents).toHaveLength(2);
        expect((await open.innerText()).match(/\d+,\d\d%/g)).toEqual(percents);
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
    async ({ page, app, databasePath }) => {
      anonymousTest.setTimeout(60_000);
      await page.goto(`${app.url}/status`);
      await expect(page.getByText("Ainda não há nenhum serviço")).toBeVisible();

      const name = "palavralonga".repeat(6);
      await inDatabase(databasePath, () => {
        add(name, "up");
        // Endereço reservado para testes, que não responde a tempo.
        createService({ name: "Novo", url: "http://192.0.2.1/", intervalMinutes: 60 });
      });
      await expect(items(page)).toHaveText([/^Novo.*Aguardando/, new RegExp(name)], {
        timeout: 30_000,
      });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(375);
    },
  );
});

anonymousTest(
  "critério 19: falha de leitura dá aviso genérico, e a página se recupera",
  async ({ page, app, databasePath }) => {
    await page.clock.install();
    await inDatabase(databasePath, () => add("Serviço Exemplo", "up"));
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
