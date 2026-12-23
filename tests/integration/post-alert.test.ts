import { describe, expect, test } from "vitest";
import { postAlert } from "@/lib/alerts";
import { fakeService, refusedUrl } from "../fake-service";
import { fakeWebhook } from "../fake-webhook";

const alert = {
  id: "aviso-1",
  serviceId: 1,
  serviceName: "Exemplo",
  startedAt: 0,
  endedAt: null,
};

async function postTo(...args: Parameters<typeof fakeWebhook>) {
  const webhook = await fakeWebhook(...args);
  try {
    const delivered = await postAlert(webhook.url, alert);
    return { delivered, received: webhook.received };
  } finally {
    await webhook.close();
  }
}

// Em paralelo, porque o caso de tempo esgotado usa tempo real.
describe.concurrent("postAlert", () => {
  test.each([
    [200, true],
    [204, true],
    [299, true],
    [301, false],
    [307, false],
    [400, false],
    [401, false],
    [500, false],
  ])("critério 15: resposta %i, entregue: %o", async (code, expected) => {
    const { delivered, received } = await postTo((_request, response) =>
      response.writeHead(code).end(),
    );
    expect(delivered).toBe(expected);
    expect(received).toHaveLength(1);
  });

  test("critério 15: conexão recusada é falha", async () => {
    expect(await postAlert(await refusedUrl(), alert)).toBe(false);
  });

  test("critério 15: sem resposta em 10 segundos é falha", { timeout: 15_000 }, async () => {
    const startedAt = performance.now();
    const { delivered } = await postTo(() => {});
    const elapsed = performance.now() - startedAt;
    expect(delivered).toBe(false);
    expect(elapsed).toBeGreaterThan(9_900);
    expect(elapsed).toBeLessThan(12_000);
  });

  test("não segue redirecionamento", async () => {
    const target = await fakeService((_request, response) => response.end());
    try {
      const { delivered } = await postTo((_request, response) =>
        response.writeHead(307, { location: target.url }).end(),
      );
      expect(delivered).toBe(false);
      expect(target.connections()).toBe(0);
    } finally {
      await target.close();
    }
  });

  test("critério 22: envia um POST em JSON, sem cookies nem credenciais", async () => {
    const { received } = await postTo((_request, response) =>
      response.writeHead(200, { "set-cookie": "sessao=ficticia" }).end(),
    );
    expect(received[0]?.method).toBe("POST");
    expect(received[0]?.headers["content-type"]).toBe("application/json");
    expect(Object.keys(received[0]?.headers ?? {}).sort()).toEqual([
      "connection",
      "content-length",
      "content-type",
      "host",
      "user-agent",
    ]);
  });
});
