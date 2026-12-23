import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "./app";
import { runSamples } from "../samples/run";

type Report = {
  suites: {
    specs: {
      title: string;
      tests: { results: { status: string; errors: { message: string }[] }[] }[];
    }[];
  }[];
};

test("toda tentativa do app ou do navegador de sair do computador reprova o teste", async ({}, testInfo) => {
  test.setTimeout(90_000);
  const { code, output } = await runSamples(
    [
      "node_modules/@playwright/test/cli.js",
      ...["test", "--config", "tests/samples/playwright.config.ts"],
      ...["--reporter=json", "--output", testInfo.outputPath("exemplos")],
    ],
    // O Playwright de fora usa as faixas a partir de 3100.
    { FIRST_TEST_PORT: "3300" },
  );
  const report = JSON.parse(output) as Report;
  const samples = report.suites.flatMap((suite) => suite.specs);

  expect(code).toBe(1);
  expect(samples).toHaveLength(14);
  for (const { title, tests } of samples) {
    const [result] = tests[0]?.results ?? [];
    expect(result?.status, title).toBe("failed");
    // Só a proteção reprova: a tentativa em si não gera outro erro.
    expect(result?.errors.map(({ message }) => message)).toEqual([
      expect.stringContaining(title),
    ]);
  }
});

test("o navegador acessa todo endereço de loopback", async ({ page }) => {
  for (const [address, host] of [
    ["127.0.0.1", "localhost"],
    ["127.0.0.1", "127.0.0.1"],
    ["127.0.0.2", "127.0.0.2"],
    ["::1", "[::1]"],
  ]) {
    const server = createServer((_request, response) => response.end("ok"));
    server.listen(0, address);
    await once(server, "listening");
    try {
      const { port } = server.address() as AddressInfo;
      const response = await page.goto(`http://${host}:${port}/`);
      expect(response?.status(), host).toBe(200);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }
});
