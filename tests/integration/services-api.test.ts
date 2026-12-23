import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { POST } from "@/app/api/services/route";
import { listServices } from "@/lib/db";
import { INVALID_CASES, LONGEST_URLS, VALID } from "../cases";
import { openSession } from "../session";
import { tempDatabase } from "../temp-database";

let database: ReturnType<typeof tempDatabase>;
let cookie: string;

beforeEach(() => {
  database = tempDatabase();
  vi.stubEnv("DATABASE_PATH", database.path);
  expect(existsSync(database.path)).toBe(false);
  cookie = openSession();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  database.remove();
});

function post(body: string, contentType = "application/json") {
  return POST(
    new Request("http://localhost/api/services", {
      method: "POST",
      headers: { "content-type": contentType, cookie },
      body,
    }),
  );
}

function muteLog() {
  return vi.spyOn(process.stderr, "write").mockReturnValue(true);
}

describe("POST /api/services", () => {
  test("cria o banco, grava o serviço e lista do mais recente ao mais antigo", async () => {
    const first = await post(JSON.stringify({ ...VALID, name: "Primeiro" }));
    expect(first.status).toBe(201);
    await post(JSON.stringify({ ...VALID, name: "Segundo" }));
    await post(JSON.stringify({ ...VALID, name: "Segundo" }));

    expect(listServices().map(({ name }) => name)).toEqual([
      "Segundo",
      "Segundo",
      "Primeiro",
    ]);
    expect(listServices().at(-1)).toMatchObject({
      url: VALID.url,
      intervalMinutes: 5,
    });
  });

  test.each(INVALID_CASES)(
    "recusa $title sem criar registro",
    async ({ field, value }) => {
      const response = await post(JSON.stringify({ ...VALID, [field]: value }));

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        errors: { [field]: expect.stringMatching(/.+/) },
      });
      expect(listServices()).toEqual([]);
    },
  );

  test.each([
    { name: "a" },
    { name: "a".repeat(80) },
    { interval: "1" },
    { interval: "1440" },
  ])("aceita o limite %j", async (change) => {
    const response = await post(JSON.stringify({ ...VALID, ...change }));
    expect(response.status).toBe(201);
    expect(listServices()).toHaveLength(1);
  });

  test.each(LONGEST_URLS)("aceita e guarda $title", async ({ url }) => {
    const response = await post(JSON.stringify({ ...VALID, url }));
    expect(response.status).toBe(201);
    expect(listServices()).toMatchObject([{ url }]);
  });

  test("recusa JSON inválido e envios que não são JSON", async () => {
    expect((await post("{")).status).toBe(400);
    expect((await post("null")).status).toBe(400);
    expect((await post(JSON.stringify(VALID), "text/plain")).status).toBe(415);
    expect(listServices()).toEqual([]);
  });

  test("informa a falha de gravação sem expor detalhes internos", async () => {
    listServices();
    chmodSync(database.path, 0o444);
    const log = muteLog();

    const response = await post(JSON.stringify(VALID));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      message: "Não foi possível salvar o serviço. Tente novamente.",
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("readonly"));
    expect(listServices()).toEqual([]);
  });

  test("informa que DATABASE_PATH está ausente", async () => {
    vi.stubEnv("DATABASE_PATH", undefined);
    muteLog();

    const response = await post(JSON.stringify(VALID));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      message: expect.stringContaining("DATABASE_PATH não está definida"),
    });
  });
});

describe("listServices", () => {
  test("falha, em vez de devolver uma lista vazia, se o banco é ilegível", () => {
    writeFileSync(database.path, "isto não é um banco SQLite".repeat(50));
    expect(() => listServices()).toThrow();
  });

  test("cria a pasta do banco quando ela não existe", () => {
    vi.stubEnv("DATABASE_PATH", `${dirname(database.path)}/nova/pasta/test.db`);
    expect(listServices()).toEqual([]);
  });
});
