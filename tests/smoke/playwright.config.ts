import { defineConfig } from "@playwright/test";

// One worker: every test drives the same Foundry world, logged in as its Gamemaster.
export default defineConfig({
  testDir: "./specs",
  outputDir: "./results/artifacts",
  globalSetup: "./global-setup.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["html", { outputFolder: "./results/report", open: "never" }]],
  use: {
    baseURL: process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:30100",
    // Foundry refuses to run below 1366x768
    viewport: { width: 1600, height: 900 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: { executablePath: process.env.SMOKE_CHROMIUM ?? "/usr/bin/chromium" },
  },
});
