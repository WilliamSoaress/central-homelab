import { chromium, type Page } from "@playwright/test";
import { create, expect, items, START, startApp, test } from "../e2e/app";

const open = (page: Page, url: string) => page.goto(url).catch(() => {});

// Cada tentativa ignora o próprio erro. O nome do teste é o destino.
test("app.example.test:443", async ({ page, app }) => {
  await create(page, app, "Externo", "https://app.example.test/");
  await page.goto(app.url);
  await expect(items(page)).toContainText("Confirmando falha", { timeout: 15_000 });
});

test("sem a proteção de rede", async ({ databasePath }) => {
  const app = await startApp(databasePath, ["env", "-u", "NODE_OPTIONS", ...START]);
  await app.stop();
});

test("pagina.example.test", async ({ page }) => {
  await open(page, "http://pagina.example.test/");
});

test("https.example.test:443", async ({ page }) => {
  await open(page, "https://https.example.test/");
});

// Sem --proxy-bypass-list, o Chromium barra os quatro últimos sem anotar.
for (const host of [
  "192.0.2.10:8080",
  "169.254.169.254",
  "[fe80::1]",
  "0.0.0.0:8080",
  "nome.localhost",
]) {
  test(host, async ({ page }) => {
    await open(page, `http://${host}/`);
  });
}

test("recurso.example.test", async ({ page, app }) => {
  await page.goto(app.url);
  await page.evaluate(() =>
    fetch("http://recurso.example.test/", { mode: "no-cors" }).catch(() => {}),
  );
});

test("websocket.example.test:80", async ({ page, app }) => {
  await page.goto(app.url);
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        new WebSocket("ws://websocket.example.test/").onclose = resolve;
      }),
  );
});

test("contexto.example.test", async ({ browser }) => {
  const context = await browser.newContext();
  await open(await context.newPage(), "http://contexto.example.test/");
  await context.close();
});

test("navegador.example.test", async () => {
  const browser = await chromium.launch({ channel: "chromium" });
  await open(await browser.newPage(), "http://navegador.example.test/");
  await browser.close();
});

test("api.example.test:443", async ({ page }) => {
  await page.request.get("https://api.example.test/").catch(() => {});
});
