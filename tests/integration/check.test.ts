import { execFileSync } from "node:child_process";
import { once } from "node:events";
import dns from "node:dns";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { RequestListener } from "node:http";
import { createServer, request } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { checkUrl } from "@/lib/check";
import { fakeService, refusedUrl } from "../fake-service";

async function checkFake(respond: RequestListener) {
  const service = await fakeService(respond);
  try {
    const status = await checkUrl(service.url);
    return { status, requests: service.requests };
  } finally {
    await service.close();
  }
}

// Em paralelo, porque os casos de lentidão e de tempo esgotado usam tempo real.
describe.concurrent("checkUrl", () => {
  test.each([200, 204, 301, 302, 304, 401, 403])(
    "resposta %i rápida: no ar",
    async (code) => {
      const { status } = await checkFake((_request, response) =>
        response.writeHead(code).end(),
      );
      expect(status).toBe("up");
    },
  );

  test.each([400, 404, 429, 500, 503])(
    "resposta %i: fora do ar",
    async (code) => {
      const { status } = await checkFake((_request, response) =>
        response.writeHead(code).end(),
      );
      expect(status).toBe("down");
    },
  );

  test("resposta 200 em 3 segundos: lento", async () => {
    const { status } = await checkFake((_request, response) =>
      setTimeout(() => response.end("ok"), 3_000),
    );
    expect(status).toBe("slow");
  });

  test("sem resposta em 10 segundos: fora do ar", { timeout: 15_000 }, async () => {
    const startedAt = performance.now();
    const { status } = await checkFake(() => {});
    const elapsed = performance.now() - startedAt;
    expect(status).toBe("down");
    expect(elapsed).toBeGreaterThan(9_900);
    expect(elapsed).toBeLessThan(12_000);
  });

  test("conexão recusada: fora do ar", async () => {
    expect(await checkUrl(await refusedUrl())).toBe("down");
  });

  test("nome que não resolve: fora do ar", { timeout: 15_000 }, async () => {
    // tests/local-only.mjs responde ENOTFOUND, como um servidor DNS faria.
    const lookup = vi.spyOn(dns, "lookup");
    expect(await checkUrl("http://servico.invalid/")).toBe("down");
    const call = lookup.mock.calls.findIndex(([name]) => name === "servico.invalid");
    expect(call).toBeGreaterThanOrEqual(0);
    await expect(dns.promises.lookup("servico.invalid")).rejects.toMatchObject({
      code: "ENOTFOUND",
    });
  });

  test("resposta que não é HTTP: fora do ar", async () => {
    const { status } = await checkFake((request) =>
      request.socket.end("isto não é HTTP\r\n\r\n"),
    );
    expect(status).toBe("down");
  });

  test("certificado autoassinado: fora do ar", async () => {
    // Gerado na hora, para não versionar uma chave privada.
    const directory = mkdtempSync(join(tmpdir(), "central-homelab-tls-"));
    const keyPath = join(directory, "key.pem");
    const certPath = join(directory, "cert.pem");
    execFileSync(
      "openssl",
      [
        ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"],
        ...["-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"],
        ...["-keyout", keyPath, "-out", certPath],
      ],
      { stdio: "ignore" },
    );
    const server = createServer(
      { key: readFileSync(keyPath), cert: readFileSync(certPath) },
      (_request, response) => response.end("ok"),
    );
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      const url = `https://localhost:${port}/`;

      expect(await checkUrl(url)).toBe("down");

      // Prova que o serviço responde 200 e que só o certificado o reprova.
      const accepted = request(url, { rejectUnauthorized: false }).end();
      const [response] = await once(accepted, "response");
      expect(response.statusCode).toBe(200);
      response.destroy();
    } finally {
      server.close();
      server.closeAllConnections();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("não consulta o destino de um redirecionamento", async () => {
    const target = await fakeService((_request, response) => response.end());
    try {
      const { status, requests } = await checkFake((_request, response) =>
        response.writeHead(301, { location: target.url }).end(),
      );
      expect(status).toBe("up");
      expect(requests).toHaveLength(1);
      expect(target.connections()).toBe(0);
    } finally {
      await target.close();
    }
  });

  test("envia um GET sem corpo, cookies nem credenciais", async () => {
    const { requests } = await checkFake((_request, response) =>
      response.writeHead(200, { "set-cookie": "sessao=ficticia" }).end(),
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(Object.keys(requests[0]?.headers ?? {}).sort()).toEqual([
      "accept",
      "connection",
      "host",
      "user-agent",
    ]);
  });

  test("fecha a conexão sem baixar um corpo sem fim", async () => {
    let closed: Promise<unknown> | undefined;
    const service = await fakeService((request, response) => {
      closed = once(request.socket, "close");
      const timer = setInterval(() => response.write("x".repeat(1024)), 5);
      response.on("close", () => clearInterval(timer));
    });
    try {
      expect(await checkUrl(service.url)).toBe("up");
      await closed;
    } finally {
      await service.close();
    }
  });
});

// Fora do grupo em paralelo, porque troca o relógio usado por checkUrl.
test.each([
  [2_000, "up"],
  [2_001, "slow"],
  [10_000, "slow"],
  // O temporizador de 10 segundos ainda não disparou, como em um app ocupado.
  [10_001, "down"],
])("resposta 200 processada em %i ms: %s", async (elapsed, expected) => {
  let now = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const { status } = await checkFake((_request, response) => {
      now = elapsed;
      response.end("ok");
    });
    expect(status).toBe(expected);
  } finally {
    clock.mockRestore();
  }
});
