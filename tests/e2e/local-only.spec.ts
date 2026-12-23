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
  expect(samples).toHaveLength(10);
  for (const { title, tests } of samples) {
    const [result] = tests[0]?.results ?? [];
    expect(result?.status, title).toBe("failed");
    // Só a proteção reprova: a tentativa em si não gera outro erro.
    expect(result?.errors.map(({ message }) => message)).toEqual([
      expect.stringContaining(title),
    ]);
  }
});
