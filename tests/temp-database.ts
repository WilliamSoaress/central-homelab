import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Caminho de um banco que ainda não existe, em uma pasta temporária própria. */
export function tempDatabase() {
  const directory = mkdtempSync(join(tmpdir(), "central-homelab-"));
  return {
    path: join(directory, "test.db"),
    remove: () => {
      // Um teste pode ter tirado a escrita da pasta.
      chmodSync(directory, 0o755);
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
