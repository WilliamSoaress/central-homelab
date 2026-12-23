import dns from "node:dns";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { runSamples } from "../samples/run";

type Report = {
  testResults: {
    assertionResults: { title: string; status: string; failureMessages: string[] }[];
  }[];
};

test("toda tentativa de sair do computador reprova o teste e informa o destino", async () => {
  const directory = mkdtempSync(join(tmpdir(), "central-homelab-"));
  const file = join(directory, "resultado.json");
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const { code } = await runSamples([
    "node_modules/vitest/vitest.mjs",
    ...["run", "--config", "tests/samples/vitest.config.mts"],
    ...["--reporter=json", `--outputFile=${file}`],
  ]);
  const report = JSON.parse(readFileSync(file, "utf8")) as Report;
  const samples = report.testResults.flatMap((file) => file.assertionResults);

  expect(code).toBe(1);
  expect(samples).toHaveLength(13);
  for (const { title, status, failureMessages } of samples) {
    expect(status, title).toBe("failed");
    expect(failureMessages.join("\n")).toContain(
      `O teste tentou sair do computador: ${title}`,
    );
  }
}, 30_000);

test("localhost é resolvido sem consultar o sistema", async () => {
  expect(await dns.promises.lookup("localhost", { all: true })).toEqual([
    { address: "127.0.0.1", family: 4 },
  ]);
});
