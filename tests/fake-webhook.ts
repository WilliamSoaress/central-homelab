import type { IncomingHttpHeaders, RequestListener } from "node:http";
import { text } from "node:stream/consumers";
import { fakeService } from "./fake-service";

export type ReceivedAlert = {
  id: string;
  event: "down" | "up";
  service: { id: number; name: string };
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
  text: string;
};

export type Received = {
  method: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
  alert: ReceivedAlert;
};

/** Webhook falso local, que guarda cada aviso antes de responder. */
export async function fakeWebhook(
  respond: RequestListener = (_request, response) => response.end("ok"),
) {
  const received: Received[] = [];
  const service = await fakeService(async (request, response) => {
    const body = await text(request);
    received.push({
      method: request.method,
      headers: request.headers,
      body,
      alert: JSON.parse(body) as ReceivedAlert,
    });
    respond(request, response);
  });
  return { ...service, received };
}
