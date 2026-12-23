import { describe, expect, test } from "vitest";
import { validateService } from "@/lib/service";
import { INVALID_CASES, LONGEST_URLS, VALID } from "../cases";

describe("validateService", () => {
  test("aceita dados válidos e remove espaços das pontas", () => {
    expect(
      validateService({
        name: "  Serviço Exemplo ",
        url: " https://servico.example.test ",
        interval: " 5 ",
      }),
    ).toEqual({
      ok: true,
      service: {
        name: "Serviço Exemplo",
        url: "https://servico.example.test",
        intervalMinutes: 5,
      },
    });
  });

  test.each(INVALID_CASES)("recusa $title", ({ field, value }) => {
    const result = validateService({ ...VALID, [field]: value });
    expect(result).toEqual({
      ok: false,
      errors: { [field]: expect.stringMatching(/.+/) },
    });
  });

  test.each([
    ["nome com 1 caractere", { name: "a" }],
    ["nome com 80 caracteres", { name: "a".repeat(80) }],
    ["nome com 80 emojis", { name: "😀".repeat(80) }],
    ["80 caracteres mais espaços nas pontas", { name: ` ${"a".repeat(80)} ` }],
    ["intervalo 1", { interval: "1" }],
    ["intervalo 1440", { interval: "1440" }],
    ["http", { url: "http://servico.example.test" }],
    ["IP e porta", { url: "http://192.0.2.10:8080/status" }],
  ])("aceita %s", (_title, change) => {
    expect(validateService({ ...VALID, ...change }).ok).toBe(true);
  });

  test.each(LONGEST_URLS)("aceita $title", ({ url }) => {
    expect(validateService({ ...VALID, url }).ok).toBe(true);
  });

  test.each([undefined, null, "texto", [], {}])(
    "recusa a entrada %j apontando todos os campos",
    (input) => {
      const result = validateService(input);
      expect(result.ok ? [] : Object.keys(result.errors)).toEqual([
        "name",
        "url",
        "interval",
      ]);
    },
  );
});
