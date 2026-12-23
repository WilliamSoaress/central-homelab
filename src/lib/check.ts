import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Status } from "./service";

export const SLOW_AFTER_MS = 2_000;
export const TIMEOUT_MS = 10_000;

function isHealthy(code: number): boolean {
  return (code >= 200 && code < 400) || code === 401 || code === 403;
}

/**
 * Faz um único GET e classifica a resposta pelo código e pelo tempo até os
 * cabeçalhos. Usa node:http, e não fetch, porque ele não segue redirecionamentos
 * e permite fechar a conexão sem ler o corpo.
 */
export function checkUrl(url: string): Promise<Status> {
  return new Promise((resolve) => {
    const startedAt = performance.now();
    const finish = (status: Status) => {
      clearTimeout(timeout);
      resolve(status);
      request.destroy();
    };

    const send = /^https:/i.test(url) ? httpsRequest : httpRequest;
    const request = send(url, {
      method: "GET",
      agent: false,
      rejectUnauthorized: true,
      headers: { accept: "*/*", "user-agent": "central-homelab" },
    });
    const timeout = setTimeout(() => finish("down"), TIMEOUT_MS);

    request.on("response", (response) => {
      const elapsed = performance.now() - startedAt;
      // Com o app ocupado, a resposta pode ser processada antes do temporizador.
      if (elapsed > TIMEOUT_MS) finish("down");
      else if (!isHealthy(response.statusCode ?? 0)) finish("down");
      else finish(elapsed > SLOW_AFTER_MS ? "slow" : "up");
    });
    // Também recebe os erros causados por destroy(), já sem efeito no resultado.
    request.on("error", () => finish("down"));
    request.end();
  });
}
