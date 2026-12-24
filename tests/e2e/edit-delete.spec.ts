import { chmodSync } from "node:fs";
import type { Page } from "@playwright/test";
import { createService, saveChecks } from "@/lib/db";
import { INVALID_CASES } from "../cases";
import { MINUTE } from "../checks";
import { fakeService } from "../fake-service";
import {
  anonymousTest,
  emptyMessage,
  expect,
  form,
  inDatabase,
  items,
  LOCAL_URL,
  startApp,
  test,
} from "./app";

/** Com intervalo de 60 minutos, o app não verifica o serviço durante o teste. */
const addChecked = (databasePath: string, name: string, url = LOCAL_URL) =>
  inDatabase(databasePath, () => {
    const { id } = createService({ name, url, intervalMinutes: 60 });
    const checkedAt = Date.now() - MINUTE;
    saveChecks([{ serviceId: id, status: "down", checkedAt }]);
    return id;
  });

const item = (page: Page, name: string) => items(page).filter({ hasText: name });
const editLink = (page: Page, name: string) =>
  page.getByRole("link", { name: `Editar ${name}` });
const deleteButton = (page: Page, name: string) =>
  page.getByRole("button", { name: `Excluir ${name}` });
const dialog = (page: Page) => page.getByRole("dialog");
const confirmButton = (page: Page) =>
  dialog(page).getByRole("button", { name: "Excluir definitivamente" });

async function expectSaved(page: Page) {
  await form(page).save.click();
  await expect(page.getByText("Alterações salvas.")).toBeVisible();
}

test("critérios 2 e 3: corrige nome e intervalo, com os erros do cadastro", async ({
  page,
  app,
  databasePath,
}) => {
  await addChecked(databasePath, "Antigo");
  await page.goto(app.url);
  await expect(item(page, "Antigo")).toContainText("Fora do ar");
  await editLink(page, "Antigo").click();

  const fields = form(page);
  const original = { name: "Antigo", url: LOCAL_URL, interval: "60" };
  await expect(fields.save).toBeEnabled();
  for (const field of ["name", "url", "interval"] as const) {
    await expect(fields[field]).toHaveValue(original[field]);
  }
  for (const { title, field, value } of INVALID_CASES) {
    await test.step(title, async () => {
      await fields[field].fill(value);
      await fields.save.click();
      await expect(fields[field]).toHaveAccessibleDescription(/.+/);
      await expect(fields[field]).toBeFocused();
      await expect(page.locator("[aria-invalid=true]")).toHaveCount(1);
      await fields[field].fill(original[field]);
    });
  }
  await page.goto(app.url);
  await expect(item(page, "Antigo")).toContainText("A cada 60 minutos");

  await editLink(page, "Antigo").click();
  await fields.name.fill("Corrigido");
  await fields.interval.fill("30");
  await expectSaved(page);
  await page.reload();
  await expect(fields.name).toHaveValue("Corrigido");
  await expect(fields.interval).toHaveValue("30");

  await page.getByRole("link", { name: "Voltar para a lista" }).click();
  await expect(items(page)).toHaveCount(1);
  for (const text of ["Corrigido", "A cada 30 minutos", "Fora do ar"]) {
    await expect(items(page)).toContainText(text);
  }
});

test("critério 4: trocar a URL mantém a queda e aguarda a nova verificação", async ({
  page,
  app,
  databasePath,
}) => {
  const id = await addChecked(databasePath, "Exemplo");
  let respond = () => {};
  const service = await fakeService((_request, response) => {
    respond = () => response.end("ok");
  });
  try {
    await page.goto(`${app.url}/servicos/${id}/editar`);
    await form(page).url.fill(service.url);
    await expectSaved(page);
    await expect.poll(() => service.requests.length).toBe(1);

    await page.goto(app.url);
    await expect(items(page)).toContainText("Aguardando");
    await page.goto(`${app.url}/servicos/${id}`);
    await expect(page.getByText("Aguardando")).toBeVisible();
    await expect(page.getByText("Total: 1 queda.")).toBeVisible();

    respond();
    await expect(async () => {
      await page.reload();
      await expect(page.getByText("No ar")).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await expect(page.getByText("Total: 1 queda.")).toBeVisible();
  } finally {
    await service.close();
  }
});

test("critérios 5, 6 e 8: cancela, confirma e continua excluído após reiniciar", async ({
  page,
  databasePath,
}) => {
  await page.setViewportSize({ width: 375, height: 700 });
  const long = "Descartado".repeat(8);
  await addChecked(databasePath, "Vizinho");
  const id = await addChecked(databasePath, long);
  const first = await startApp(databasePath);
  try {
    await page.goto(first.url);
    const cancel = dialog(page).getByRole("button", { name: "Cancelar" });
    for (const close of [
      () => cancel.click(),
      () => page.keyboard.press("Escape"),
    ]) {
      await deleteButton(page, long).click();
      await expect(dialog(page)).toContainText(`Excluir ${long}?`);
      await expect(cancel).toBeFocused();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(375);
      await close();
      await expect(dialog(page)).toHaveCount(0);
      await expect(deleteButton(page, long)).toBeFocused();
    }
    await page.reload();
    await expect(items(page)).toHaveCount(2);

    await deleteButton(page, long).click();
    await confirmButton(page).click();
    const notice = page.getByText(`Serviço excluído: ${long}.`);
    await expect(notice).toBeVisible();
    await expect(notice).toBeFocused();
    await expect(items(page)).toHaveText([/Vizinho.*Fora do ar/]);
  } finally {
    await first.stop();
  }

  const second = await startApp(databasePath);
  try {
    await page.goto(second.url);
    await expect(items(page)).toHaveText([/Vizinho.*Fora do ar/]);
    for (const path of [`/servicos/${id}`, `/servicos/${id}/editar`]) {
      expect((await page.goto(second.url + path))?.status()).toBe(404);
      await expect(page.getByText("Serviço não encontrado")).toBeVisible();
    }
    await page.goto(`${second.url}/status`);
    await expect(page.locator("main")).toContainText("Vizinho");
    await expect(page.locator("main")).not.toContainText(long);
  } finally {
    await second.stop();
  }
});

test("uma lista desatualizada não exclui o serviço que mudou", async ({
  page,
  app,
  databasePath,
}) => {
  const id = await addChecked(databasePath, "Teste");
  await page.goto(app.url);
  const other = await page.context().newPage();
  await other.goto(`${app.url}/servicos/${id}/editar`);
  await form(other).name.fill("Produção");
  await expectSaved(other);

  await deleteButton(page, "Teste").click();
  await expect(dialog(page)).toContainText("Excluir Teste?");
  await confirmButton(page).click();
  const notice = page.getByText(/^Nada foi excluído.*: Teste\./);
  await expect(notice).toBeFocused();
  await expect(dialog(page)).toHaveCount(0);
  await expect(items(page)).toHaveText([/Produção.*Fora do ar/]);

  await deleteButton(page, "Produção").click();
  await expect(dialog(page)).toContainText("Excluir Produção?");
  await confirmButton(page).click();
  await expect(emptyMessage(page)).toBeVisible();
});

test("uma edição desatualizada não desfaz a da outra aba", async ({
  page,
  app,
  databasePath,
}) => {
  const id = await addChecked(databasePath, "Exemplo");
  const address = `${app.url}/servicos/${id}/editar`;
  const other = await page.context().newPage();
  await page.goto(address);
  await other.goto(address);
  // Duas vezes, porque depois de salvar a própria aba está atualizada.
  for (const interval of ["45", "30"]) {
    await form(other).interval.fill(interval);
    await expectSaved(other);
  }

  await form(page).name.fill("Atrasado");
  await form(page).save.click();
  await expect(page.getByText(/foi alterado em outro lugar/)).toBeVisible();
  await expect(form(page).name).toHaveValue("Atrasado");
  await page.reload();
  await expect(form(page).name).toHaveValue("Exemplo");
  await expect(form(page).interval).toHaveValue("30");
  await form(page).name.fill("Atual");
  await expectSaved(page);
});

test("o que é digitado durante o envio não aparece como salvo", async ({
  page,
  app,
  databasePath,
}) => {
  const id = await addChecked(databasePath, "Exemplo");
  await page.goto(`${app.url}/servicos/${id}/editar`);
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/services/*", async (route) => {
    await released;
    await route.continue();
  });
  const fields = form(page);
  const saved = page.getByText("Alterações salvas.");
  await fields.name.fill("Primeiro");
  await fields.save.click();
  await expect(page.getByRole("button", { name: "Salvando…" })).toBeVisible();
  await fields.name.fill("Segundo");
  release();
  await expect(page.getByText(/ainda não foi salvo/)).toBeVisible();
  await expect(saved).toHaveCount(0);
  await expect(fields.name).toHaveValue("Segundo");

  await expectSaved(page);
  await fields.interval.fill("30");
  await expect(saved).toHaveCount(0);
  await page.reload();
  await expect(fields.name).toHaveValue("Segundo");
  await expect(fields.interval).toHaveValue("60");
});

test("critério 10: serviço que já não existe mostra um erro", async ({
  page,
  app,
  databasePath,
}) => {
  const id = await addChecked(databasePath, "Exemplo");
  const editing = await page.context().newPage();
  await editing.goto(`${app.url}/servicos/${id}/editar`);
  await page.goto(app.url);
  await deleteButton(page, "Exemplo").click();
  const response = await page.request.delete(
    `${app.url}/api/services/${id}`,
    { data: { known: { name: "Exemplo", url: LOCAL_URL, intervalMinutes: 60 } } },
  );
  expect(response.status()).toBe(204);

  await confirmButton(page).click();
  await expect(
    page.getByText("Este serviço não existe mais: Exemplo."),
  ).toBeVisible();
  await expect(emptyMessage(page)).toBeVisible();

  await form(editing).name.fill("Tarde demais");
  await form(editing).save.click();
  await expect(
    editing.getByText("Este serviço não existe mais."),
  ).toBeVisible();
  await page.reload();
  await expect(emptyMessage(page)).toBeVisible();
});

test("critério 10: falha ao gravar mostra um erro e permite tentar de novo", async ({
  page,
  app,
  databasePath,
}) => {
  const id = await addChecked(databasePath, "Exemplo");
  await page.goto(`${app.url}/servicos/${id}/editar`);
  await form(page).name.fill("Não gravado");
  chmodSync(databasePath, 0o444);
  await form(page).save.click();
  await expect(
    page.getByText("Não foi possível salvar o serviço. Tente novamente."),
  ).toBeVisible();
  await expect(form(page).name).toHaveValue("Não gravado");

  await page.goto(app.url);
  await expect(items(page)).toHaveText([/Exemplo/]);
  await deleteButton(page, "Exemplo").click();
  await confirmButton(page).click();
  await expect(dialog(page).getByRole("alert")).toHaveText(
    "Não foi possível excluir o serviço. Tente novamente.",
  );

  chmodSync(databasePath, 0o644);
  await confirmButton(page).click();
  await expect(emptyMessage(page)).toBeVisible();
});

test("critério 1: a sessão que termina não deixa editar nem excluir", async ({
  page,
  context,
  app,
  databasePath,
}) => {
  const id = await addChecked(databasePath, "Exemplo");
  const editing = await context.newPage();
  await editing.goto(`${app.url}/servicos/${id}/editar`);
  await page.goto(app.url);
  await deleteButton(page, "Exemplo").click();
  await context.clearCookies();

  await confirmButton(page).click();
  await expect(page.getByText("A sua sessão terminou.")).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await form(editing).name.fill("Outro");
  await form(editing).save.click();
  await expect(
    editing.getByText("O serviço não foi salvo, porque a sua sessão terminou."),
  ).toBeVisible();
  const { services } = (await (
    await fetch(`${app.url}/api/public-status`)
  ).json()) as { services: { name: string }[] };
  expect(services.map(({ name }) => name)).toEqual(["Exemplo"]);
});

anonymousTest(
  "critério 1: sem sessão, a edição leva ao login e /status não oferece ações",
  async ({ page, app, databasePath }) => {
    const id = await addChecked(databasePath, "Exemplo");
    await page.goto(`${app.url}/servicos/${id}/editar`);
    await expect(page).toHaveURL(`${app.url}/login`);
    await page.goto(`${app.url}/status`);
    await expect(page.locator("main")).toContainText("Exemplo");
    await expect(page.getByText(/Editar|Excluir/)).toHaveCount(0);
  },
);
