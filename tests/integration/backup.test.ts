import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createService, listServices } from "@/lib/db";
import { tempDatabase } from "../temp-database";

const SERVICE = {
  name: "Exemplo",
  url: "http://servico.example.test/",
  intervalMinutes: 5,
};

let database: ReturnType<typeof tempDatabase>;
let copy: string;

beforeEach(() => {
  database = tempDatabase();
  copy = join(dirname(database.path), "backup.db");
  vi.stubEnv("DATABASE_PATH", database.path);
});

afterEach(() => {
  vi.unstubAllEnvs();
  database.remove();
});

const backup = (path = database.path) =>
  spawnSync("pnpm", ["backup"], {
    env: { ...process.env, DATABASE_PATH: path },
    encoding: "utf8",
  });

test("copia o banco aberto, sem a gravação que ainda não terminou", () => {
  createService(SERVICE);
  const writer = new DatabaseSync(database.path);
  writer.exec("BEGIN IMMEDIATE; UPDATE services SET name = 'Pela metade'");
  const result = backup();
  writer.exec("ROLLBACK");
  writer.close();
  expect(result.status, result.stderr).toBe(0);

  const original = listServices();
  vi.stubEnv("DATABASE_PATH", copy);
  expect(listServices()).toEqual(original);
  const db = new DatabaseSync(copy);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({
    integrity_check: "ok",
  });
  db.close();
});

test("um backup novo troca o anterior, e uma falha o mantém", () => {
  createService(SERVICE);
  expect(backup().status).toBe(0);
  createService({ ...SERVICE, name: "Segundo" });
  expect(backup().status).toBe(0);
  const good = readFileSync(copy);

  writeFileSync(database.path, "isto não é um banco");
  const failed = backup();
  expect(failed.status).toBe(1);
  expect(failed.stderr).toContain("O backup não foi feito.");
  expect(readFileSync(copy).equals(good)).toBe(true);
  vi.stubEnv("DATABASE_PATH", copy);
  expect(listServices()).toHaveLength(2);
});

test("não cria um banco vazio se o caminho estiver errado", () => {
  const result = backup(database.path);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("não existe");
  expect(existsSync(database.path)).toBe(false);
  expect(existsSync(copy)).toBe(false);
});
