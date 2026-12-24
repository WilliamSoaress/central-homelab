import { globSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createService, listServices } from "@/lib/db";
import { VALID } from "../cases";
import { openSession } from "../session";
import { tempDatabase } from "../temp-database";

const incoming = vi.hoisted(() => ({ cookie: "" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: incoming.cookie }),
}));

// Uma página ou rota nova é protegida, a menos que entre nesta lista.
const PUBLIC = [
  "src/app/api/login/route.ts",
  "src/app/api/logout/route.ts",
  "src/app/api/public-status/route.ts",
  "src/app/login/page.tsx",
  "src/app/status/page.tsx",
];
const PROTECTED_NOW = [
  "src/app/api/services/[id]/history/route.ts",
  "src/app/api/services/[id]/route.ts",
  "src/app/api/services/route.ts",
  "src/app/api/status/route.ts",
  "src/app/page.tsx",
  "src/app/servicos/[id]/editar/page.tsx",
  "src/app/servicos/[id]/page.tsx",
];
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const NAME = "Nome Protegido";

type Handler = (request: Request, context: object) => Promise<Response>;

const files = globSync("src/app/**/{page,route}.{ts,tsx,js,jsx}").sort();
const protectedFiles = files.filter((file) => !PUBLIC.includes(file));
const load = (file: string) =>
  import(/* @vite-ignore */ `../../${file}`) as Promise<Record<string, unknown>>;
const context = () => ({ params: Promise.resolve({ id: "1" }) });

let database: ReturnType<typeof tempDatabase>;

beforeEach(() => {
  database = tempDatabase();
  vi.stubEnv("DATABASE_PATH", database.path);
  createService({ name: NAME, url: VALID.url, intervalMinutes: 5 });
});

afterEach(() => {
  vi.unstubAllEnvs();
  database.remove();
});

const COOKIES: [string, () => string][] = [
  ["ausente", () => ""],
  ["inventado", () => `homelab_session=${"a".repeat(43)}`],
  ["adulterado", () => `${openSession().slice(0, -2)}__`],
  ["vencido", () => openSession(Date.now() - 1)],
  ["com nome de outro app", () => openSession().replace("homelab", "outro")],
];

test("a lista cobre todas as páginas e rotas do app", () => {
  expect(files).toEqual([...PUBLIC, ...PROTECTED_NOW].sort());
  // Uma Server Action seria uma entrada que este teste não enxerga.
  for (const file of globSync("src/**/*.{ts,tsx}")) {
    expect(readFileSync(file, "utf8"), file).not.toMatch(/["']use server["']/);
  }
});

describe.each(COOKIES)("critérios 11 e 12: cookie %s", (_title, makeCookie) => {
  test.each(protectedFiles.filter((file) => file.includes("/route.")))(
    "%s responde 401, sem dados e sem gravar",
    async (file) => {
      const cookie = makeCookie();
      const handlers = Object.entries(await load(file)).filter(([name]) =>
        METHODS.includes(name),
      ) as [string, Handler][];
      expect(handlers.length).toBeGreaterThan(0);
      for (const [method, handler] of handlers) {
        const response = await handler(
          new Request("http://localhost/", {
            method,
            headers: { cookie, "content-type": "application/json" },
            body: ["GET", "HEAD"].includes(method) ? undefined : JSON.stringify(VALID),
          }),
          context(),
        );
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ message: "Entre para continuar." });
      }
      expect(listServices()).toHaveLength(1);
    },
  );

  test.each(protectedFiles.filter((file) => file.includes("/page.")))(
    "%s leva ao login",
    async (file) => {
      incoming.cookie = makeCookie();
      const page = (await load(file)).default as (props: object) => Promise<unknown>;
      await expect(Promise.resolve().then(() => page(context()))).rejects.toMatchObject({
        digest: expect.stringMatching(/^NEXT_REDIRECT;.*;\/login;/),
      });
    },
  );
});

test("critério 16: a rota pública não devolve URL nem outros dados", async () => {
  const { GET } = (await load("src/app/api/public-status/route.ts")) as {
    GET: () => Response;
  };
  expect(await GET().json()).toEqual({
    reading: { server: expect.any(Number), at: expect.any(Number) },
    services: [{ name: NAME, status: null }],
  });

  vi.stubEnv("DATABASE_PATH", undefined);
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const failed = GET();
  expect(failed.status).toBe(500);
  expect(await failed.json()).toEqual({
    message: "Não foi possível carregar os status.",
  });
});
