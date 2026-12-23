import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Page, Route } from "@playwright/test";
import {
  anonymousTest,
  emptyMessage,
  expect,
  fill,
  form,
  items,
  inDatabase,
  LOCAL_URL,
  register,
  startApp,
  test,
} from "./app";
import { setPassword } from "@/lib/admin";
import { INVALID_CASES, LONGEST_URLS } from "../cases";
import { fakeService, refusedUrl } from "../fake-service";
import { PASSWORD } from "../session";

async function expectValues(page: Page, values: [string, string, string]) {
  const fields = form(page);
  await expect(fields.name).toHaveValue(values[0]);
  await expect(fields.url).toHaveValue(values[1]);
  await expect(fields.interval).toHaveValue(values[2]);
}

/** Segura cada envio do formulário até a função devolvida ser chamada. */
async function holdSaves(
  page: Page,
  respond = (route: Route) => route.continue(),
) {
  const held: Route[] = [];
  await page.route("**/api/services", (route) => void held.push(route));
  return async function release() {
    await expect.poll(() => held.length).toBe(1);
    for (const route of held.splice(0)) await respond(route);
  };
}

async function expectNoInternals(page: Page, databasePath: string) {
  const text = await page.locator("body").innerText();
  expect(text).not.toContain(databasePath);
  expect(text).not.toMatch(/sqlite|select |insert |readonly|\.ts\b|\bat .+:\d+/i);
}

test("critérios 1, 2 e 5: cadastra a partir da lista vazia e mantém após recarregar", async ({
  page,
  app,
}) => {
  await page.goto(app.url);
  await expect(emptyMessage(page)).toBeVisible();
  await expect(form(page).save).toBeEnabled();

  await fill(page);
  await form(page).save.click();

  const expected = [
    "Serviço Exemplo",
    LOCAL_URL,
    "A cada 5 minutos",
  ];
  await expect(items(page)).toHaveCount(1);
  for (const text of expected) await expect(items(page)).toContainText(text);
  await expect(emptyMessage(page)).toBeHidden();
  await expectValues(page, ["", "", ""]);

  await page.reload();
  await expect(items(page)).toHaveCount(1);
  for (const text of expected) await expect(items(page)).toContainText(text);
});

test("critério 3: mantém o serviço após reiniciar o app", async ({
  page,
  databasePath,
}) => {
  const first = await startApp(databasePath);
  try {
    await page.goto(first.url);
    await register(page, "Serviço Persistente");
  } finally {
    await first.stop();
  }
  await expect(fetch(first.url)).rejects.toThrow();

  const second = await startApp(databasePath);
  try {
    await page.goto(second.url);
    await expect(items(page)).toHaveCount(1);
    await expect(items(page)).toContainText("Serviço Persistente");
  } finally {
    await second.stop();
  }
});

test("critério 4: lista do mais recente para o mais antigo", async ({
  page,
  app,
}) => {
  await page.goto(app.url);
  for (const name of ["Primeiro", "Segundo", "Terceiro"]) {
    await register(page, name);
  }
  const newestFirst = [/Terceiro/, /Segundo/, /Primeiro/];
  await expect(items(page)).toHaveText(newestFirst);
  await page.reload();
  await expect(items(page)).toHaveText(newestFirst);
});

test("critérios 6, 7, 9 e 18: cada erro fica junto do campo e nada é salvo", async ({
  page,
  app,
}) => {
  await page.goto(app.url);
  const valid = {
    name: "Serviço Exemplo",
    url: LOCAL_URL,
    interval: "5",
  };
  for (const { title, field, value } of INVALID_CASES) {
    await test.step(title, async () => {
      const values = { ...valid, [field]: value };
      await fill(page, values);
      await form(page).save.click();

      const input = form(page)[field];
      await expect(input).toHaveAttribute("aria-invalid", "true");
      await expect(input).toHaveAccessibleDescription(/.+/);
      await expect(input).toBeFocused();
      await expect(page.locator("[aria-invalid=true]")).toHaveCount(1);
      await expectValues(page, [values.name, values.url, values.interval]);
    });
  }
  await page.reload();
  await expect(emptyMessage(page)).toBeVisible();
});

test("critérios 1 e 10: aceita URL com 2048 caracteres, com e sem emoji", async ({
  page,
  app,
}) => {
  await page.goto(app.url);
  for (const [index, { url }] of LONGEST_URLS.entries()) {
    await fill(page, { url });
    await form(page).save.click();
    await expect(items(page)).toHaveCount(index + 1);
    await expect(items(page).first()).toContainText(url);
  }
});

test("critério 10: mostra junto do campo um erro que só o servidor apontou", async ({
  page,
  app,
}) => {
  await page.goto(app.url);
  // Troca o corpo no caminho para contornar a validação do navegador.
  await page.route("**/api/services", (route) =>
    route.continue({
      postData: JSON.stringify({
        ...(route.request().postDataJSON() as object),
        interval: "0",
      }),
    }),
  );
  await fill(page);
  await form(page).save.click();

  await expect(form(page).interval).toHaveAccessibleDescription(/1 a 1440/);
  await expectValues(page, [
    "Serviço Exemplo",
    LOCAL_URL,
    "5",
  ]);
  await page.reload();
  await expect(emptyMessage(page)).toBeVisible();
});

test("critério 11: mostra HTML no nome como texto", async ({ page, app }) => {
  await page.goto(app.url);
  await register(page, "<b>teste</b>");
  await page.reload();
  await expect(items(page)).toContainText("<b>teste</b>");
  await expect(items(page).locator("b")).toHaveCount(0);
});

test("critério 12: clique duplo cria um único registro", async ({
  page,
  app,
}) => {
  let requests = 0;
  await page.route("**/api/services", async (route) => {
    requests++;
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  await page.goto(app.url);
  await fill(page);
  await form(page).save.dblclick();

  await expect(items(page)).toHaveCount(1);
  await page.reload();
  await expect(items(page)).toHaveCount(1);
  expect(requests).toBe(1);
});

test("critérios 1 e 12: mantém o serviço digitado durante o envio do anterior", async ({
  page,
  app,
}) => {
  const release = await holdSaves(page);
  await page.goto(app.url);
  await fill(page, { name: "Serviço A", url: "https://localhost:9/a" });
  await form(page).save.click();
  await expect(page.getByRole("button", { name: "Salvando…" })).toBeVisible();

  // O intervalo é igual ao de A, mas também foi digitado de novo.
  await fill(page, { name: "Serviço B", url: "https://localhost:9/b" });
  await release();
  await expect(items(page)).toHaveText([/Serviço A/]);
  await expect(page.getByText("Serviço cadastrado.")).toBeVisible();
  await expectValues(page, ["Serviço B", "https://localhost:9/b", "5"]);

  await form(page).save.click();
  await expect(page.getByRole("button", { name: "Salvando…" })).toBeVisible();
  await release();
  await expect(items(page)).toHaveText([/Serviço B/, /Serviço A/]);
  await expectValues(page, ["", "", ""]);
  await expect(form(page).name).toBeFocused();
});

test("critérios 1 e 18: a resposta não interrompe quem está digitando", async ({
  page,
  app,
}) => {
  const release = await holdSaves(page);
  await page.goto(app.url);
  await fill(page, { name: "Serviço A" });
  await form(page).save.click();
  await expect(page.getByRole("button", { name: "Salvando…" })).toBeVisible();

  await form(page).url.fill("https://b.");
  await release();
  await expect(items(page)).toHaveText([/Serviço A/]);
  await page.keyboard.type("example.test");
  // Só o que era do Serviço A sai do formulário.
  await expectValues(page, ["", "https://b.example.test", ""]);
});

test("critérios 9 e 18: um erro na resposta não interrompe quem está digitando", async ({
  page,
  app,
}) => {
  const release = await holdSaves(page, (route) =>
    route.fulfill({
      status: 400,
      json: { errors: { interval: "Recusado pelo servidor." } },
    }),
  );
  await page.goto(app.url);
  await fill(page, { name: "Serviço A" });
  await form(page).save.click();
  await expect(page.getByRole("button", { name: "Salvando…" })).toBeVisible();

  await form(page).name.fill("Serviço ");
  await release();
  await expect(form(page).interval).toHaveAccessibleDescription(
    "Recusado pelo servidor.",
  );
  await page.keyboard.type("B");
  await expectValues(page, ["Serviço B", LOCAL_URL, "5"]);
});

test("critérios 13 e 15: falha de gravação avisa e mantém os valores", async ({
  page,
  app,
  databasePath,
}) => {
  await page.goto(app.url);
  await register(page, "Já cadastrado");
  chmodSync(databasePath, 0o444);

  await fill(page, { name: "Não gravado" });
  await form(page).save.click();

  await expect(
    page.getByText("Não foi possível salvar o serviço. Tente novamente."),
  ).toBeVisible();
  await expect(page.getByText("Serviço cadastrado.")).toBeHidden();
  await expectValues(page, ["Não gravado", LOCAL_URL, "5"]);
  await expect(items(page)).toHaveText([/Já cadastrado/]);
  await expectNoInternals(page, databasePath);

  chmodSync(databasePath, 0o644);
  await form(page).save.click();
  await expect(items(page)).toHaveText([/Não gravado/, /Já cadastrado/]);
});

test("critérios 14 e 15: falha de leitura mostra erro, e não lista vazia", async ({
  page,
  app,
  databasePath,
}) => {
  await page.goto(app.url);
  await expect(emptyMessage(page)).toBeVisible();

  for (const breakDatabase of [
    () => chmodSync(databasePath, 0o000),
    () => {
      chmodSync(databasePath, 0o644);
      writeFileSync(databasePath, "isto não é um banco SQLite".repeat(50));
    },
  ]) {
    breakDatabase();
    await page.reload();
    await expect(
      page.getByText("Não foi possível carregar os serviços."),
    ).toBeVisible();
    await expect(emptyMessage(page)).toBeHidden();
    await expectNoInternals(page, databasePath);
  }
});

// O critério 17 da issue #1 foi substituído pelos critérios 8 e 21 da issue #3.
test("critério 17: o navegador nunca consulta a URL cadastrada", async ({
  page,
  app,
}) => {
  const fake = await fakeService((_request, response) => response.end("ok"));
  try {
    const requested: string[] = [];
    page.on("request", (request) => requested.push(request.url()));
    await page.goto(app.url);
    await fill(page, { url: fake.url });
    await form(page).save.click();
    await expect(items(page)).toContainText(fake.url);
    await page.reload();
    await items(page).hover();

    // A única conexão é a verificação feita pelo servidor.
    await expect.poll(fake.connections, { timeout: 10_000 }).toBe(1);
    await page.waitForTimeout(1_000);
    expect(fake.connections()).toBe(1);
    expect(fake.requests[0]?.headers["user-agent"]).toBe("central-homelab");
    expect(requested.filter((url) => url.startsWith(fake.url))).toEqual([]);
  } finally {
    await fake.close();
  }
});

test("critério 18: preenche e envia só pelo teclado", async ({ page, app }) => {
  await page.goto(app.url);
  await expect(form(page).save).toBeEnabled();

  await page.keyboard.press("Tab");
  await expect(form(page).name).toBeFocused();
  await page.keyboard.type("Pelo teclado");
  await page.keyboard.press("Tab");
  await page.keyboard.type(LOCAL_URL);
  await page.keyboard.press("Tab");
  await page.keyboard.type("5");
  await page.keyboard.press("Tab");
  await expect(form(page).save).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(items(page)).toContainText("Pelo teclado");
});

test("critério 21: sem DATABASE_PATH, a página informa a variável ausente", async ({
  page,
}) => {
  const app = await startApp("");
  try {
    await page.goto(app.url);
    await expect(
      page.getByText("DATABASE_PATH não está definida"),
    ).toBeVisible();
    await expect(emptyMessage(page)).toBeHidden();
  } finally {
    await app.stop();
  }
});

anonymousTest("critério 21: pnpm dev respeita PORT e DATABASE_PATH e cria o banco", async ({
  page,
  databasePath,
}) => {
  test.setTimeout(60_000);
  expect(existsSync(databasePath)).toBe(false);
  const agentsFile = readFileSync("AGENTS.md", "utf8");
  // O Next.js consulta a versão mais nova dele neste registro. Sem isto, iria a
  // registry.npmjs.org.
  const app = await startApp(databasePath, ["pnpm", "dev"], {
    npm_config_registry: await refusedUrl(),
  });
  try {
    expect(existsSync(databasePath)).toBe(true);
    await inDatabase(databasePath, () => setPassword(PASSWORD));
    await page.goto(app.url);
    await page.getByLabel("Senha").fill(PASSWORD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await expect(emptyMessage(page)).toBeVisible();
    await register(page, "Em desenvolvimento");
    // O Next.js reescreve este arquivo se next.config.ts não impedir.
    expect(readFileSync("AGENTS.md", "utf8")).toBe(agentsFile);
  } finally {
    await app.stop();
  }
});
