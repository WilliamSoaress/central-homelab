import { execFileSync } from "node:child_process";
import dgram from "node:dgram";
import dns, { lookup, promises, Resolver } from "node:dns";
import { get } from "node:https";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { beforeAll, test } from "vitest";
import { checkUrl } from "@/lib/check";

// Sem a proteção, nada aqui pode chegar à rede.
beforeAll(() => {
  if (!(Symbol.for("central-homelab.local-only") in globalThis)) {
    throw new Error("Proteção não carregada.");
  }
});

const FETCH = (name: string) => `fetch("http://${name}/").catch(() => {})`;

/** Cada tentativa ignora o próprio erro. O nome do teste é o destino. */
const ATTEMPTS: Record<string, (name: string) => unknown> = {
  "app.example.test": (name) => checkUrl(`https://${name}/`),
  "fetch.example.test": (name) => fetch(`http://${name}/`),
  "https.example.test": (name) =>
    new Promise((resolve) => get(`https://${name}/`).on("error", resolve)),
  "192.0.2.10": (name) => fetch(`http://${name}:8080/`),
  "2001:db8::1": (name) => fetch(`http://[${name}]/`),
  "lookup.example.test": promisify(lookup),
  "lookup-promessa.example.test": (name) => promises.lookup(name),
  "resolve.example.test": promisify(dns.resolve4),
  "resolve-promessa.example.test": (name) => promises.resolveTxt(name),
  "resolver.example.test": (name) =>
    new Promise((resolve) => new Resolver().resolveMx(name, resolve)),
  "udp.example.test": (name) => {
    const socket = dgram.createSocket("udp4");
    try {
      socket.send("x", 53, name);
    } finally {
      socket.close();
    }
  },
  "comando.example.test": (name) =>
    execFileSync("node", ["-e", FETCH(name)], { stdio: "ignore" }),
  "worker.example.test": (name) =>
    new Promise((resolve) =>
      new Worker(FETCH(name), { eval: true }).once("exit", resolve),
    ),
};

test.each(Object.entries(ATTEMPTS))("%s", async (name, attempt) => {
  await Promise.resolve(name).then(attempt).catch(() => {});
});
