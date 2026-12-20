import { defineConfig, devices } from "@playwright/test";

const localPort = process.env.PRACTICE_E2E_PORT ?? String(20_000 + (process.pid % 20_000));
process.env.PRACTICE_E2E_PORT = localPort;
const baseURL = `https://127.0.0.1:${localPort}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  // One retry per failing test on CI; Playwright reports it as flaky.
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [["line"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  outputDir: "test-results",
  use: {
    baseURL,
    channel: "chrome",
    launchOptions: { chromiumSandbox: true },
    serviceWorkers: "block",
    ignoreHTTPSErrors: true,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "off",
  },
  webServer: {
    command: process.env.npm_lifecycle_event === "test:e2e:built"
      ? "node scripts/start-local.mjs --prebuilt"
      : "npm start",
    url: `${baseURL}/api/v1/meta`,
    timeout: 60_000,
    reuseExistingServer: false,
    ignoreHTTPSErrors: true,
    env: { WRANGLER_SEND_METRICS: "false", PRACTICE_LOCAL_PORT: localPort, PRACTICE_LOCAL_PROTOCOL: "https" },
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ],
});
