import { execFile } from "node:child_process";

/** Roda os exemplos em um processo próprio, que carrega a proteção sozinho. */
export function runSamples(command: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: unknown; output: string }>((resolve) => {
    execFile(
      "node",
      command,
      {
        env: { ...process.env, NODE_OPTIONS: "", LOCAL_ONLY_LOG: "", ...env },
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, stdout) => resolve({ code: error?.code ?? 0, output: stdout }),
    );
  });
}
