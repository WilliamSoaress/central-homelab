import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { request as forward } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { setPassword } from "@/lib/admin";
import { createService } from "@/lib/db";
import { fakeService, type FakeService } from "../fake-service";
import { PASSWORD } from "../session";
import {
  anonymousTest as test,
  emptyMessage,
  expect,
  fill,
  form,
  inDatabase,
  items,
  startApp,
  type App,
} from "./app";

test.use({ localOnly: true });

const definePassword = (databasePath: string) =>
  inDatabase(databasePath, () => setPassword(PASSWORD));

const passwordField = (page: Page) => page.getByLabel("Senha");
const enterButton = (page: Page) => page.getByRole("button", { name: "Entrar" });

async function enter(page: Page, url: string) {
  await page.goto(url);
  await expect(page).toHaveURL(`${url}/login`);
  await passwordField(page).fill(PASSWORD);
  await enterButton(page).click();
  await expect(page).toHaveURL(`${url}/`);
}

const againLink = (page: Page) =>
  page.locator("main").getByRole("link", { name: "Entrar de novo" });

async function expectEnded(page: Page) {
  await expect(page.getByText("A sua sessão terminou.")).toBeVisible();
  await expect(page.locator("main")).not.toContainText("Painel Protegido");
}

const URL_MARK = "endereco-privado";

const addService = (databasePath: string, service: FakeService) =>
  inDatabase(databasePath, () =>
    createService({
      name: "Painel Protegido",
      url: `${service.url}${URL_MARK}`,
      intervalMinutes: 60,
    }),
  );

test.describe("em tela estreita", () => {
  test.use({ viewport: { width: 375, height: 700 } });

  test("critérios 5, 6 e 21: da senha não definida até a lista, só pelo teclado", async ({
    page,
    app,
    databasePath,
  }) => {
    const noScroll = async () =>
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(375);

    await page.goto(app.url);
    await expect(page).toHaveURL(`${app.url}/login`);
    await expect(page.getByText("Nenhuma senha foi definida.")).toBeVisible();
    await expect(passwordField(page)).toHaveCount(0);
    await noScroll();

    await definePassword(databasePath);
    await page.reload();
    await expect(enterButton(page)).toBeEnabled();
    await expect(passwordField(page)).toHaveAttribute("type", "password");
    await expect(passwordField(page)).toHaveAttribute(
      "autocomplete",
      "current-password",
    );
    await page.keyboard.press("Tab");
    await expect(passwordField(page)).toBeFocused();

    for (const [typed, message] of [
      ["", "Informe a senha."],
      ["senha ficticia errada", "Senha incorreta."],
    ] as const) {
      await page.keyboard.type(typed);
      await page.keyboard.press("Enter");
      await expect(page.locator("main").getByRole("alert")).toHaveText(message);
      await expect(passwordField(page)).toHaveAccessibleDescription(message);
      await expect(passwordField(page)).toBeFocused();
      await noScroll();
    }
    // O texto errado fica selecionado, então digitar o substitui.
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press("Tab");
    await expect(enterButton(page)).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(emptyMessage(page)).toBeVisible();
    await expect(page).toHaveURL(`${app.url}/`);
    await noScroll();
    // Quem já entrou não vê o login de novo.
    await page.goto(`${app.url}/login`);
    await expect(page).toHaveURL(`${app.url}/`);
  });
});

test("critério 21: aceita colar a senha", async ({ page, context, app, databasePath }) => {
  await definePassword(databasePath);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`${app.url}/login`);
  await page.evaluate((text) => navigator.clipboard.writeText(text), PASSWORD);
  await passwordField(page).focus();
  await page.keyboard.press("Control+V");
  await expect(passwordField(page)).toHaveValue(PASSWORD);
});

test("critério 5: sem senha, as verificações continuam", async ({ databasePath, service }) => {
  await addService(databasePath, service);
  const app = await startApp(databasePath);
  try {
    await expect
      .poll(async () => (await fetch(`${app.url}/api/public-status`)).text(), {
        timeout: 10_000,
      })
      .toContain('"up"');
  } finally {
    await app.stop();
  }
});

test("critério 8: sair encerra no servidor, e voltar não mostra os dados", async ({
  page,
  context,
  app,
  databasePath,
  service,
}) => {
  await definePassword(databasePath);
  const { id } = await addService(databasePath, service);
  await enter(page, app.url);
  await expect(items(page)).toContainText("Painel Protegido");
  // Uma carga completa e uma navegação interna no histórico do navegador.
  await page.goto(`${app.url}/servicos/${id}`);
  await page.getByRole("link", { name: "Voltar para a lista" }).click();
  await expect(items(page)).toContainText("Painel Protegido");
  const [old] = await context.cookies();

  await page.getByRole("button", { name: "Sair" }).click();
  await expect(page).toHaveURL(`${app.url}/login`);
  expect(await context.cookies()).toEqual([]);
  const response = await fetch(`${app.url}/api/status`, {
    headers: { cookie: `${old?.name}=${old?.value}` },
  });
  expect(response.status).toBe(401);

  for (let step = 0; step < 2; step++) {
    await page.goBack();
    await expect(page).toHaveURL(`${app.url}/login`);
    await expect(page.locator("body")).not.toContainText("Painel Protegido");
  }
});

test("critério 10: sessão encerrada com a lista e o histórico abertos", async ({
  page,
  context,
  app,
  databasePath,
  service,
}) => {
  await context.clock.install();
  await definePassword(databasePath);
  const { id } = await addService(databasePath, service);
  await enter(page, app.url);
  const history = await context.newPage();
  await history.goto(`${app.url}/servicos/${id}`);
  await expect(history.locator("main")).toContainText("Painel Protegido");
  await expect(form(page).save).toBeEnabled();

  // Trocar a senha encerra todas as sessões, sem reiniciar o app.
  await definePassword(databasePath);
  await fill(page, { name: "Não gravado" });
  await form(page).save.click();
  await expect(
    page.getByText("O serviço não foi salvo, porque a sua sessão terminou."),
  ).toBeVisible();
  await expect(form(page).name).toHaveValue("Não gravado");

  for (const tab of [page, history]) {
    await tab.clock.runFor(10_000);
    await expectEnded(tab);
  }
  await history.getByRole("link", { name: "Entrar de novo" }).click();
  await passwordField(history).fill(PASSWORD);
  await enterButton(history).click();
  await expect(items(history)).toHaveCount(1);
  await expect(items(history)).toContainText("Painel Protegido");
});

test("critério 10: uma falha depois do 401 não traz os dados de volta", async ({
  page,
  context,
  app,
  databasePath,
  service,
}) => {
  await context.clock.install();
  await definePassword(databasePath);
  const { id } = await addService(databasePath, service);
  await enter(page, app.url);
  const history = await context.newPage();
  await history.goto(`${app.url}/servicos/${id}`);

  const paths = ["/api/status", `/api/services/${id}/history`];
  const tabs = [page, history].map((tab, index) => ({
    tab,
    path: `**${paths[index]}`,
  }));
  /** Avança até a próxima consulta e devolve o código da resposta. */
  const poll = async (tab: Page, path: string) => {
    const answered = tab.waitForResponse(path);
    await tab.clock.runFor(10_000);
    const response = await answered;
    await response.finished();
    // Tempo para a página reagir: uma volta indevida dos dados apareceria aqui.
    await tab.waitForTimeout(300);
    return response.status();
  };

  for (const { tab, path } of tabs) {
    expect(await poll(tab, path)).toBe(200);
    await expect(tab.locator("main")).toContainText("Painel Protegido");
  }
  await definePassword(databasePath);
  for (const { tab, path } of tabs) {
    expect(await poll(tab, path)).toBe(401);
    await expectEnded(tab);

    // Um proxy sem o app, uma resposta incompleta e a rede fora do ar.
    await tab.route(path, (route) => route.fulfill({ status: 502 }));
    expect(await poll(tab, path)).toBe(502);
    await tab.unroute(path);
    await tab.route(path, (route) => route.fulfill({ status: 200, body: "{" }));
    expect(await poll(tab, path)).toBe(200);
    await tab.unroute(path);
    await tab.route(path, (route) => route.abort());
    await tab.clock.runFor(10_000);
    await tab.waitForTimeout(300);
    await tab.unroute(path);

    // Sem nova tentativa: a consulta seguinte esconderia uma volta indevida.
    const text = await tab.locator("main").textContent();
    expect(text).toContain("A sua sessão terminou.");
    expect(text).not.toContain("Painel Protegido");
    expect(text).not.toContain(URL_MARK);
    expect(await againLink(tab).count()).toBe(1);
  }

  // Entrar em outra aba vale para as duas, na consulta seguinte.
  const other = await context.newPage();
  await enter(other, app.url);
  for (const { tab, path } of tabs) {
    expect(await poll(tab, path)).toBe(200);
    await expect(tab.locator("main")).toContainText("Painel Protegido");
    await expect(againLink(tab)).toHaveCount(0);
  }
});

test("critério 11: sem sessão, nenhuma resposta traz dados protegidos", async ({
  app,
  databasePath,
  service,
}) => {
  const { id } = await addService(databasePath, service);
  for (const path of ["/", `/servicos/${id}`, "/servicos/99"]) {
    // Inclui o formato que o Next.js usa na navegação interna.
    for (const [query, headers] of [
      ["", {}],
      ["?_rsc", { rsc: "1" }],
    ] as [string, Record<string, string>][]) {
      const response = await fetch(app.url + path + query, {
        headers,
        redirect: "manual",
      });
      const body = await response.text();
      if (query) {
        // Aqui o redirecionamento vai dentro do corpo.
        expect(body, path).toMatch(/NEXT_REDIRECT;[^"]*\/login/);
      } else {
        expect(response.status, path).toBe(307);
        expect(response.headers.get("location")).toBe("/login");
      }
      expect(body).not.toContain("Painel Protegido");
      expect(body).not.toContain(URL_MARK);
    }
  }
});

test("critérios 13 e 14: outro site não usa a sessão, e um link dele abre a lista", async ({
  page,
  context,
  app,
  databasePath,
}) => {
  await definePassword(databasePath);
  await enter(page, app.url);
  const [cookie] = await context.cookies();
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Strict", secure: false });
  expect(await page.evaluate(() => document.cookie)).toBe("");

  // 127.0.0.1 é outro site para quem está em localhost.
  const site = await fakeService((_request, response) =>
    response.setHeader("content-type", "text/html").end(
      `<form method="post" action="${app.url}/api/logout"><button>Enviar</button></form>
       <a href="${app.url}/">Abrir</a>`,
    ),
  );
  try {
    await page.goto(site.url);
    const sent = page.waitForRequest(`${app.url}/api/logout`);
    await page.getByRole("button", { name: "Enviar" }).click();
    const request = await sent;
    expect((await request.response())?.status()).toBe(403);
    expect((await request.allHeaders()).cookie).toBeUndefined();

    await page.goto(site.url);
    await page.getByRole("link", { name: "Abrir" }).click();
    await expect(page).toHaveURL(`${app.url}/`);
    await expect(emptyMessage(page)).toBeVisible();
  } finally {
    await site.close();
  }
});

/** Proxy HTTPS local, como o que ficaria na frente do app. */
async function httpsProxy(app: App, folder: string) {
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"],
      ...["-subj", "/CN=localhost", "-keyout", key, "-out", cert],
    ],
    { stdio: "ignore" },
  );
  const { hostname, port } = new URL(app.url);
  const server = createServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    (incoming, outgoing) => {
      // Sem X-Forwarded-*, o caso mais simples de configurar.
      const { method, url, headers } = incoming;
      const target = forward({ hostname, port, method, path: url, headers }, (reply) => {
        outgoing.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(outgoing);
      });
      target.on("error", () => outgoing.destroy());
      incoming.pipe(target);
    },
  );
  server.listen(0, "localhost");
  await once(server, "listening");
  return {
    url: `https://localhost:${(server.address() as AddressInfo).port}`,
    close: async () => {
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    },
  };
}

test.describe("com HTTPS", () => {
  test.use({ ignoreHTTPSErrors: true });

  test("critério 14: atrás de um proxy HTTPS, o cookie só viaja por HTTPS", async ({
    page,
    context,
    app,
    databasePath,
  }) => {
    await definePassword(databasePath);
    const proxy = await httpsProxy(app, dirname(databasePath));
    try {
      await enter(page, proxy.url);
      await expect(emptyMessage(page)).toBeVisible();
      expect(await context.cookies()).toMatchObject([
        { name: "__Host-homelab_session", secure: true, httpOnly: true },
      ]);
      await page.getByRole("button", { name: "Sair" }).click();
      await expect(page).toHaveURL(`${proxy.url}/login`);
      expect(await context.cookies()).toEqual([]);
    } finally {
      await proxy.close();
    }
  });
});
