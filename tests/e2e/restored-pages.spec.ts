import { chromium, type Page } from "@playwright/test";
import { setPassword } from "@/lib/admin";
import { createService } from "@/lib/db";
import { fakeService } from "../fake-service";
import { PASSWORD } from "../session";
import { anonymousTest as test, expect, fill, form, inDatabase, type App } from "./app";

// Páginas protegidas que o navegador ou o Next.js podem trazer de volta sem
// perguntar ao servidor se a sessão ainda vale.

test.use({ localOnly: true });

const NAME = "Painel Protegido";
const URL_MARK = "endereco-privado";
const ENDED = /A sua sessão terminou\./;

/** Trocar a senha pelo comando também encerra todas as sessões. */
const endSessions = (databasePath: string) =>
  inDatabase(databasePath, () => setPassword(PASSWORD));

async function prepare(databasePath: string, serviceUrl: string) {
  await endSessions(databasePath);
  const { id } = await inDatabase(databasePath, () =>
    createService({ name: NAME, url: `${serviceUrl}${URL_MARK}`, intervalMinutes: 60 }),
  );
  return `/servicos/${id}`;
}

async function signIn(page: Page, app: App) {
  await page.getByLabel("Senha").fill(PASSWORD);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(`${app.url}/`);
  await expectData(page);
}

/** Como goBack e goForward, mas sem esperar a página, que pode não carregar. */
const goHistory = (page: Page, step: 1 | -1) =>
  page.evaluate((delta) => void setTimeout(() => history.go(delta), 0), step);

const main = (page: Page) => page.locator("main");

async function expectData(page: Page) {
  await expect(main(page)).toContainText(NAME);
  await expect(main(page)).toContainText(URL_MARK);
}

async function expectNoData(page: Page) {
  const text = await page.locator("body").innerText();
  expect.soft(text).not.toContain(NAME);
  expect.soft(text).not.toContain(URL_MARK);
  expect.soft(text).not.toContain("Avisos de queda");
}

/**
 * Confere a cada quadro se há dados visíveis no endereço vigiado. Uma
 * conferência só no fim não veria dados que aparecem por um instante.
 */
async function watchFrames(page: Page) {
  const seen: string[] = [];
  let watched: string | null = null;
  await page.exposeFunction("reportFrame", (path: string) => {
    if (path === watched) seen.push(path);
  });
  await page.addInitScript(
    ([name, mark]) => {
      const report = (window as unknown as { reportFrame: (path: string) => void })
        .reportFrame;
      const look = () => {
        const element = document.querySelector("main");
        if (element?.checkVisibility()) {
          const text = element.innerText;
          if (text.includes(name) || text.includes(mark)) report(location.pathname);
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    },
    [NAME, URL_MARK] as const,
  );
  return {
    start: (path: string) => {
      seen.length = 0;
      watched = path;
    },
    stop: () => {
      watched = null;
      return seen.length;
    },
  };
}

const API = {
  "401": (page: Page) =>
    page.route("**/api/**", (route) => route.fulfill({ status: 401, json: {} })),
  "502": (page: Page) =>
    page.route("**/api/**", (route) => route.fulfill({ status: 502 })),
  "sem resposta": (page: Page) => page.route("**/api/**", () => {}),
};

const OPEN = {
  lista: (page: Page) => page.getByRole("link", { name: "Voltar para a lista" }).click(),
  histórico: (page: Page) => page.getByRole("link", { name: /^Ver histórico/ }).click(),
};

for (const [from, to] of [["lista", "histórico"], ["histórico", "lista"]] as const) {
  for (const move of ["voltar", "avançar"] as const) {
    for (const known of [true, false]) {
      test(`critérios 8 e 10: ${from} → ${to}, ${move}, fim ${known ? "já" : "ainda não"} percebido`, async ({
        page,
        app,
        databasePath,
        service,
      }) => {
        test.setTimeout(60_000);
        await page.clock.install();
        const historyPath = await prepare(databasePath, service.url);
        const paths = { lista: "/", histórico: historyPath };
        const frames = await watchFrames(page);
        await page.goto(app.url);

        for (const [answer, respond] of Object.entries(API)) {
          await test.step(`API: ${answer}`, async () => {
            // Entrar de novo a cada volta mostra que nada ficou preso no fim.
            await signIn(page, app);
            if (from === "histórico") {
              await OPEN.histórico(page);
              await expect(page).toHaveURL(app.url + historyPath);
              await expectData(page);
            }
            await OPEN[to](page);
            await expect(page).toHaveURL(app.url + paths[to]);
            await expectData(page);
            if (move === "avançar") {
              await page.goBack();
              await expect(page).toHaveURL(app.url + paths[from]);
              await expectData(page);
            }

            await endSessions(databasePath);
            if (known) {
              await page.clock.runFor(10_000);
              await expect(main(page)).toContainText(ENDED);
              await expectNoData(page);
            }
            await respond(page);
            frames.start(paths[move === "voltar" ? from : to]);
            await goHistory(page, move === "voltar" ? -1 : 1);
            await page.waitForTimeout(400);
            await expect.soft(main(page), answer).toContainText(ENDED, { timeout: 1_000 });
            await expectNoData(page);
            // Uma consulta depois, a resposta da API também não traz os dados.
            await page.clock.runFor(10_000);
            await page.waitForTimeout(200);
            await expectNoData(page);
            expect.soft(frames.stop(), `quadros com dados, ${answer}`).toBe(0);

            await page.unroute("**/api/**");
            await page.goto(`${app.url}/login`);
          });
        }
      });
    }
  }
}

test("critério 10: voltar com o servidor fora do ar não mostra os dados", async ({
  page,
  app,
  databasePath,
  service,
}) => {
  const historyPath = await prepare(databasePath, service.url);
  const frames = await watchFrames(page);
  await page.goto(app.url);
  for (const [answer, status] of [["502", 502], ["sem resposta", null]] as const) {
    await test.step(answer, async () => {
      await signIn(page, app);
      await OPEN.histórico(page);
      await expect(page).toHaveURL(app.url + historyPath);
      await expectData(page);
      await endSessions(databasePath);
      await page.route("**/*", (route) =>
        status ? route.fulfill({ status, body: "Fora do ar" }) : undefined,
      );
      frames.start("/");
      await goHistory(page, -1);
      await page.waitForTimeout(1_000);
      expect.soft(frames.stop(), answer).toBe(0);
      await page.unroute("**/*");
      await page.goto(`${app.url}/login`);
    });
  }
});

test("critério 8: voltar da página de status não mostra os dados", async ({
  page,
  app,
  databasePath,
  service,
}) => {
  await prepare(databasePath, service.url);
  const frames = await watchFrames(page);
  await page.goto(app.url);
  await signIn(page, app);
  await page.getByRole("link", { name: "Página de status" }).click();
  await expect(page).toHaveURL(`${app.url}/status`);
  await endSessions(databasePath);
  frames.start("/");
  await page.goBack();
  await page.waitForTimeout(400);
  await expect.soft(main(page)).toContainText(ENDED, { timeout: 1_000 });
  await expectNoData(page);
  expect.soft(frames.stop()).toBe(0);
});

test("critério 10: sessão encerrada logo depois de um cadastro não deixa a lista para trás", async ({
  page,
  app,
  databasePath,
  service,
}) => {
  await prepare(databasePath, service.url);
  const frames = await watchFrames(page);
  await page.goto(app.url);
  await signIn(page, app);
  // O cadastro é aceito, e a atualização da lista já não encontra a sessão.
  await page.route("**/api/services", async (route) => {
    const response = await route.fetch();
    await endSessions(databasePath);
    await route.fulfill({ response });
  });
  await fill(page, { url: `${service.url}outro` });
  await form(page).save.click();
  await expect(page).toHaveURL(`${app.url}/login`);
  await expectNoData(page);
  frames.start("/");
  await goHistory(page, -1);
  await page.waitForTimeout(600);
  await expectNoData(page);
  expect.soft(frames.stop()).toBe(0);
});

test("critério 10: lista aberta por um link de outro site não volta depois do fim", async ({
  page,
  app,
  databasePath,
  service,
}) => {
  await prepare(databasePath, service.url);
  const frames = await watchFrames(page);
  await page.goto(app.url);
  await signIn(page, app);
  // 127.0.0.1 é outro site, então a lista abre passando por /login.
  const site = await fakeService((_request, response) =>
    response.setHeader("content-type", "text/html").end(`<a href="${app.url}/">Abrir</a>`),
  );
  try {
    await page.goto(site.url);
    await page.getByRole("link", { name: "Abrir" }).click();
    await expectData(page);
    await goHistory(page, -1);
    await page.waitForTimeout(600);
    await endSessions(databasePath);
    frames.start("/");
    await goHistory(page, 1);
    await page.waitForTimeout(600);
    await expectNoData(page);
    expect.soft(frames.stop()).toBe(0);
  } finally {
    await site.close();
  }
});

test("critério 8: a página guardada na memória do navegador não mostra os dados", async ({
  app,
  databasePath,
  service,
}) => {
  await prepare(databasePath, service.url);
  // O Playwright desliga essa memória (bfcache), e o Chromium reduzido que ele
  // usa por padrão não a tem.
  const browser = await chromium.launch({
    channel: "chromium",
    ignoreDefaultArgs: ["--disable-back-forward-cache"],
  });
  try {
    const page = await browser.newPage();
    const frames = await watchFrames(page);
    const restored: boolean[] = [];
    await page.exposeFunction("reportShow", (persisted: boolean) => restored.push(persisted));
    await page.addInitScript(() =>
      window.addEventListener("pageshow", (event) =>
        (window as unknown as { reportShow: (persisted: boolean) => void }).reportShow(
          event.persisted,
        ),
      ),
    );
    await page.goto(app.url);
    await signIn(page, app);
    await page.goto(`${app.url}/status`);
    await endSessions(databasePath);
    frames.start("/");
    await goHistory(page, -1);
    await expect.soft(main(page)).toContainText(ENDED);
    await expectNoData(page);
    expect.soft(frames.stop()).toBe(0);
    // Sem isto, o teste passaria mesmo que o navegador não guardasse a página.
    expect(restored).toContain(true);
  } finally {
    await browser.close();
  }
});
