import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";

process.umask(0o077);
process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = "false";
process.env.WRANGLER_SEND_METRICS = "false";
const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
delete config.triggers;
config.d1_databases[0].database_id = "local";
config.d1_databases[0].database_name = "household-local";
writeFileSync("wrangler.local.jsonc", JSON.stringify(config, null, 2));
if (!existsSync(".dev.vars")) {
  const key = () => randomBytes(32).toString("base64url");
  writeFileSync(".dev.vars", `BETTER_AUTH_SECRET=${key()}\nSETUP_CODE=${key()}\n`, { mode: 0o600, flag: "wx" });
  console.log("First use — copy SETUP_CODE from .dev.vars to register the household owner.");
}
if (!process.argv.includes("--prepare")) {
  const build = spawnSync("pnpm", ["build"], { stdio: "inherit" });
  if (build.status !== 0) process.exit(1);
  const run = spawn(
    "pnpm",
    ["preview", "--port", "5175", "--ip", "127.0.0.1", "--show-interactive-dev-session=false"],
    { stdio: ["inherit", "pipe", "inherit"] },
  );
  let opened = false;
  run.stdout.on("data", (chunk) => {
    process.stdout.write(chunk);
    if (opened || !process.argv.includes("--open") || !chunk.toString().includes("Ready on http://127.0.0.1:5175"))
      return;
    opened = true;
    const code = readFileSync(".dev.vars", "utf8").match(/^SETUP_CODE=([a-zA-Z0-9_-]+)$/m)?.[1];
    const url = "http://127.0.0.1:5175/";
    void fetch(url + "api/session")
      .then((r) => r.json())
      .then((s) => {
        const secret = code && s.setup ? "#setup=" + code : "";
        spawn("open", [url + secret]);
      })
      .catch(() => console.error("Open " + url + " in a browser."));
  });
  run.on("exit", (status) => process.exit(status ?? 1));
}
