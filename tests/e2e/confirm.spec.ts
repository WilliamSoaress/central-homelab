import { fakeService } from "../fake-service";
import { fakeWebhook } from "../fake-webhook";
import { create, expect, items, START, startApp, test } from "./app";

test("critérios 1 a 5: a lista e a página de status mostram a confirmação e o resultado dela", async ({
  page,
  context,
  databasePath,
}) => {
  test.setTimeout(90_000);
  const failing = await fakeService((_request, response) =>
    response.writeHead(500).end(),
  );
  // Falha só na primeira vez.
  const blinking = await fakeService((_request, response) =>
    response.writeHead(blinking.requests.length === 1 ? 500 : 200).end(),
  );
  const webhook = await fakeWebhook();
  const app = await startApp(databasePath, START, {
    ALERT_WEBHOOK_URL: webhook.url,
  });
  try {
    await create(page, app, "Caiu", failing.url);
    await create(page, app, "Oscilou", blinking.url);
    await expect.poll(() => failing.requests.length).toBe(1);
    await expect.poll(() => blinking.requests.length).toBe(1);

    const publicPage = await context.newPage();
    await expect(async () => {
      await page.goto(app.url);
      await expect(page.getByText("Confirmando falha")).toHaveCount(2, { timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await publicPage.goto(`${app.url}/status`);
    for (const tab of [page, publicPage]) {
      await expect(tab.getByText("Confirmando falha", { exact: true })).toHaveCount(2);
      await expect(tab.getByText("Fora do ar", { exact: true })).toHaveCount(0);
    }
    expect(webhook.received).toEqual([]);

    // Espera de verdade os 30 segundos, sem recarregar as páginas.
    for (const tab of [page, publicPage]) {
      const item = (name: string) => items(tab).filter({ hasText: name });
      await expect(item("Caiu")).toContainText("Fora do ar", { timeout: 50_000 });
      await expect(item("Oscilou")).toContainText("No ar", { timeout: 20_000 });
      await expect(tab.getByText("Confirmando falha")).toHaveCount(0);
    }
    expect(failing.requests).toHaveLength(2);
    expect(blinking.requests).toHaveLength(2);
    await expect.poll(() => webhook.received.length).toBe(1);
    expect(webhook.received[0]?.alert).toMatchObject({
      event: "down",
      service: { name: "Caiu" },
    });
  } finally {
    await app.stop();
    await Promise.all([failing.close(), blinking.close(), webhook.close()]);
  }
});
