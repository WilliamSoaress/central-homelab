import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { formatDuration } from "./history";
import { parseHttpUrl } from "./service";

const TIMEOUT_MS = 10_000;

export type AlertConfig =
  | { state: "on"; url: string }
  | { state: "off" }
  | { state: "invalid" };

/** endedAt é nulo no aviso de queda e preenchido no de volta. */
export type Alert = {
  id: string;
  serviceId: number;
  serviceName: string;
  startedAt: number;
  endedAt: number | null;
};

/** A URL pode conter um token: nunca a mostre nem registre. */
export function readAlertConfig(): AlertConfig {
  const value = process.env.ALERT_WEBHOOK_URL?.trim();
  if (!value) return { state: "off" };
  const url = parseHttpUrl(value);
  if (!url || url.username !== "" || url.password !== "") {
    return { state: "invalid" };
  }
  return { state: "on", url: value };
}

export function alertBody(alert: Alert): string {
  const { id, serviceId, serviceName, startedAt, endedAt } = alert;
  // Só seria negativa se o relógio do servidor voltasse durante a queda.
  const durationMs = endedAt === null ? null : Math.max(0, endedAt - startedAt);
  return JSON.stringify({
    id,
    event: endedAt === null ? "down" : "up",
    service: { id: serviceId, name: serviceName },
    startedAt: new Date(startedAt).toISOString(),
    endedAt: endedAt === null ? null : new Date(endedAt).toISOString(),
    durationSeconds: durationMs === null ? null : Math.floor(durationMs / 1000),
    text:
      durationMs === null
        ? `O serviço ${serviceName} caiu.`
        : `O serviço ${serviceName} voltou após ${formatDuration(durationMs)} fora do ar.`,
  });
}

/**
 * Faz um único POST, sem seguir redirecionamentos. Verdadeiro se a resposta foi
 * 2xx dentro do prazo. Nada da resposta nem do erro sai daqui.
 */
export function postAlert(url: string, alert: Alert): Promise<boolean> {
  return new Promise((resolve) => {
    const body = alertBody(alert);
    const send = /^https:/i.test(url) ? httpsRequest : httpRequest;
    const request = send(url, {
      method: "POST",
      agent: false,
      rejectUnauthorized: true,
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
        "user-agent": "central-homelab",
      },
    });
    const finish = (delivered: boolean) => {
      clearTimeout(timeout);
      resolve(delivered);
      request.destroy();
    };
    const timeout = setTimeout(() => finish(false), TIMEOUT_MS);

    request.on("response", ({ statusCode = 0 }) =>
      finish(statusCode >= 200 && statusCode < 300),
    );
    // Também recebe os erros causados por destroy(), já sem efeito no resultado.
    request.on("error", () => finish(false));
    request.end(body);
  });
}
