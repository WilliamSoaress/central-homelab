import { defineConfig, devices } from "@playwright/test";

// Cada teste sobe o próprio servidor, com porta e banco próprios (tests/e2e/app.ts).
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: { ...devices["Desktop Chrome"], screenshot: "only-on-failure" },
});
