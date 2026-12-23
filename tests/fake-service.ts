import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type RequestListener,
} from "node:http";
import type { AddressInfo } from "node:net";

/** Serviço falso local que registra tudo o que recebe. */
export async function fakeService(respond: RequestListener) {
  const requests: IncomingMessage[] = [];
  const server = createServer((request, response) => {
    requests.push(request);
    respond(request, response);
  });
  let connections = 0;
  server.on("connection", () => connections++);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    requests,
    connections: () => connections,
    close: async () => {
      if (!server.listening) return;
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

export type FakeService = Awaited<ReturnType<typeof fakeService>>;

/** Endereço local em que nada escuta: a conexão é recusada. */
export async function refusedUrl(): Promise<string> {
  const service = await fakeService(() => {});
  await service.close();
  return service.url;
}
