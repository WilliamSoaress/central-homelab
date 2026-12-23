// Carregado em cada processo Node dos testes, antes do código dele: o app, os
// testes e os comandos que eles iniciam. Recusa qualquer acesso para fora deste
// computador, antes da consulta DNS, e o anota no arquivo LOCAL_ONLY_LOG, que
// tests/refusals.ts confere no fim de cada teste.
import dgram from "node:dgram";
import dns from "node:dns";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { BlockList, isIP, Socket } from "node:net";

/**
 * Nome que nunca existe (RFC 6761). O teste de falha de DNS usa só este, e a
 * resposta "não encontrado" sai daqui, sem consultar um servidor.
 */
const UNRESOLVED = "servico.invalid";

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");

function isLocal(host) {
  const family = isIP(host);
  if (family === 0) return host === "localhost";
  return loopback.check(host, `ipv${family}`);
}

function note(line) {
  const file = process.env.LOCAL_ONLY_LOG;
  if (file) appendFileSync(file, `${line}\n`);
}

function refuse(destination) {
  note(`recusada ${destination}`);
  return new Error(`Acesso externo recusado no teste: ${destination}`);
}

function guardSockets() {
  const { connect } = Socket.prototype;
  Socket.prototype.connect = function (...args) {
    // O Node também chama connect com os argumentos já reunidos em um array.
    const [target, second] = Array.isArray(args[0]) ? args[0] : args;
    const options =
      typeof target === "object" ? target : { host: second, port: target };
    const host = typeof options.host === "string" ? options.host : "localhost";
    if (options.path || isLocal(host) || host === UNRESOLVED) {
      return connect.apply(this, args);
    }
    this.destroy(refuse(`${host}:${options.port}`));
    return this;
  };

  const { connect: connectUdp, send } = dgram.Socket.prototype;
  dgram.Socket.prototype.connect = function (port, address, callback) {
    if (typeof address === "string" && !isLocal(address)) {
      throw refuse(`${address}:${port}`);
    }
    return connectUdp.call(this, port, address, callback);
  };
  dgram.Socket.prototype.send = function (...args) {
    // send(dados, [início, tamanho,] porta, endereço)
    const [port, address] = args.slice(typeof args[2] === "number" ? 3 : 1);
    if (typeof address === "string" && !isLocal(address)) {
      throw refuse(`${address}:${port}`);
    }
    return send.apply(this, args);
  };
}

function guardDns() {
  // Sem ::1 em /etc/hosts, o sistema pergunta por localhost a um servidor DNS.
  const address = (host) => (host === "localhost" ? "127.0.0.1" : host);
  const notFound = () =>
    Object.assign(new Error(`getaddrinfo ENOTFOUND ${UNRESOLVED}`), {
      code: "ENOTFOUND",
      errno: -3008,
      syscall: "getaddrinfo",
      hostname: UNRESOLVED,
    });

  const { lookup } = dns;
  dns.lookup = (host, ...rest) => {
    if (!host || isLocal(host)) return lookup(address(host), ...rest);
    const error = host === UNRESOLVED ? notFound() : refuse(host);
    process.nextTick(rest.at(-1), error);
    return {};
  };
  const lookupPromise = dns.promises.lookup;
  dns.promises.lookup = async (host, ...rest) => {
    if (!host || isLocal(host)) return lookupPromise(address(host), ...rest);
    throw host === UNRESOLVED ? notFound() : refuse(host);
  };

  // As demais funções sempre perguntam a um servidor DNS.
  const asksServer = (name) => /^(resolve|reverse|lookupService)/.test(name);
  for (const owner of [dns, dns.Resolver.prototype]) {
    for (const name of Object.getOwnPropertyNames(owner).filter(asksServer)) {
      owner[name] = (host, ...rest) => {
        process.nextTick(rest.at(-1), refuse(host));
        return {};
      };
    }
  }
  for (const owner of [dns.promises, dns.promises.Resolver.prototype]) {
    for (const name of Object.getOwnPropertyNames(owner).filter(asksServer)) {
      owner[name] = async (host) => {
        throw refuse(host);
      };
    }
  }
}

// O mesmo processo pode carregar este arquivo mais de uma vez.
const LOADED = Symbol.for("central-homelab.local-only");
if (!globalThis[LOADED]) {
  guardSockets();
  guardDns();
  syncBuiltinESMExports();
  globalThis[LOADED] = true;
  note("ativa");
}
