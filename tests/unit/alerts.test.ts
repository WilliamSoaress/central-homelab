import { afterEach, describe, expect, test, vi } from "vitest";
import { alertBody, readAlertConfig } from "@/lib/alerts";

afterEach(() => vi.unstubAllEnvs());

describe("readAlertConfig", () => {
  test.each([undefined, "", "   "])("critério 8: %o desliga", (value) => {
    vi.stubEnv("ALERT_WEBHOOK_URL", value);
    expect(readAlertConfig()).toEqual({ state: "off" });
  });

  test.each([
    "webhook.example.test/aviso",
    "https:webhook.example.test",
    "ftp://webhook.example.test",
    "https://",
    "https://usuario:senha@webhook.example.test",
    "https://usuario@webhook.example.test",
    "https://webhook.example.test/a b",
  ])("critério 9: %s é inválida", (value) => {
    vi.stubEnv("ALERT_WEBHOOK_URL", value);
    expect(readAlertConfig()).toEqual({ state: "invalid" });
  });

  test.each([
    "http://127.0.0.1:9/aviso",
    " https://webhook.example.test/ficticio?chave=ficticia ",
  ])("%s liga", (value) => {
    vi.stubEnv("ALERT_WEBHOOK_URL", value);
    expect(readAlertConfig()).toEqual({ state: "on", url: value.trim() });
  });
});

const alert = {
  id: "aviso-1",
  serviceId: 3,
  serviceName: "Exemplo",
  startedAt: Date.parse("2026-03-01T12:00:00.500Z"),
};

test("critérios 1 e 2: conteúdo dos avisos de queda e de volta", () => {
  const down = {
    id: "aviso-1",
    event: "down",
    service: { id: 3, name: "Exemplo" },
    startedAt: "2026-03-01T12:00:00.500Z",
    endedAt: null,
    durationSeconds: null,
    text: "O serviço Exemplo caiu.",
  };
  expect(JSON.parse(alertBody({ ...alert, endedAt: null }))).toEqual(down);
  expect(
    JSON.parse(alertBody({ ...alert, endedAt: alert.startedAt + 301_900 })),
  ).toEqual({
    ...down,
    event: "up",
    endedAt: "2026-03-01T12:05:02.400Z",
    durationSeconds: 301,
    text: "O serviço Exemplo voltou após 5 min fora do ar.",
  });
});

test("critério 23: qualquer nome chega como texto em JSON válido", () => {
  const serviceName = 'Um "teste"\n\\ 🚀 <b>negrito</b>\u0000';
  const body = JSON.parse(alertBody({ ...alert, serviceName, endedAt: null }));
  expect(body.service.name).toBe(serviceName);
  expect(body.text).toBe(`O serviço ${serviceName} caiu.`);
});
