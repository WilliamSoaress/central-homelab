// Carregado no processo do app durante os testes, antes dele. Recusa qualquer
// conexão para fora deste computador, antes até da consulta DNS, e a registra.
import { isIPv4, Socket } from "node:net";

const connect = Socket.prototype.connect;

function isLocal(host) {
  return (
    host === "localhost" ||
    host === "::1" ||
    (isIPv4(host) && host.startsWith("127."))
  );
}

Socket.prototype.connect = function (...args) {
  // O Node também chama connect com os argumentos já reunidos em um array.
  const [target, second] = Array.isArray(args[0]) ? args[0] : args;
  const options =
    typeof target === "object" ? target : { host: second, port: target };
  const host = typeof options.host === "string" ? options.host : "localhost";
  if (options.path || isLocal(host)) return connect.apply(this, args);

  process.stderr.write(`[local-only] recusada: ${host}:${options.port}\n`);
  this.destroy(new Error("Conexão externa recusada no teste."));
  return this;
};

process.stderr.write("[local-only] ativa\n");
