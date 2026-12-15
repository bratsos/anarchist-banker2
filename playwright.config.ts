import { defineConfig, devices } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

// A fresh local D1 for every run. Never connect tests to the user's household.
const dir = ".local/e2e";
const baseURL = "http://127.0.0.1:5377";
const apple = process.env.ENGINE === "webkit";
if (!process.env.TEST_WORKER_INDEX) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8")) as Record<string, unknown>;
  delete config.triggers;
  const id = randomBytes(12).toString("hex");
  const local = {
    ...config,
    main: "../../worker/index.ts",
    assets: {
      directory: "../../dist",
      not_found_handling: "single-page-application",
      run_worker_first: ["/api/*"],
    },
    d1_databases: [{ binding: "DB", database_id: id, database_name: "synthetic" }],
  };
  writeFileSync(dir + "/wrangler.jsonc", JSON.stringify(local));
  const key = () => randomBytes(32).toString("hex");
  writeFileSync(dir + "/.dev.vars", `BETTER_AUTH_SECRET=${key()}\nSETUP_CODE=${key()}\n`, { mode: 0o600 });
}
export default defineConfig({
  testDir: "e2e",
  timeout: 90000,
  expect: { timeout: 10000 },
  workers: 1,
  use: {
    actionTimeout: 10000,
    baseURL,
    ...(apple ? devices["iPhone 15"] : devices["Pixel 7"]),
    browserName: apple ? "webkit" : "chromium",
  },
  webServer: {
    command: `pnpm build && pnpm exec wrangler dev --local --config ${dir}/wrangler.jsonc --ip 127.0.0.1 --port 5377 --show-interactive-dev-session=false --persist-to ${dir}/state`,
    env: { WRANGLER_SEND_METRICS: "false", CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false" },
    url: baseURL + "/api/session",
    reuseExistingServer: false,
  },
});
