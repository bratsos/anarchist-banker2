import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const dry = process.argv.includes("--dry-run");
const directory = dry ? ".local/check" : ".local/cloud";
const config = directory + "/wrangler.jsonc";
const secrets = directory + "/keys.json";
const owner = directory + "/owner-setup.txt";
process.umask(0o077);
process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = "false";
process.env.WRANGLER_SEND_METRICS = "false";

function run(program, args) {
  const result = spawnSync(program, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
// Workers Builds has already built the assets and provisioned D1 and OAUTH_KV.
// Apply D1 migrations idempotently before deploying. Never generate new credentials on a CI rebuild.
if (process.env.WORKERS_CI === "1") {
  if (!existsSync("dist/index.html")) {
    run("pnpm", ["build"]);
  }
  if (!dry) {
    run("pnpm", ["exec", "wrangler", "d1", "migrations", "apply", "DB", "--remote", "--force"]);
  }
  run("pnpm", ["exec", "wrangler", "deploy", ...(dry ? ["--dry-run"] : [])]);
  process.exit(0);
}
run("pnpm", ["build"]);
mkdirSync(directory, { recursive: true, mode: 0o700 });
const base = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
// Keep the deployment name, D1/KV bindings and authentication keys across upgrades.
// The deploy config is private, separate from local development and the source tree.
const old = existsSync(config) ? readFileSync(config, "utf8") : "";
const name = old.match(/"name"\s*:\s*"(banker-[a-f0-9]+)"/)?.[1];
const database = old.match(/"database_id"\s*:\s*"([^"]+)"/)?.[1];
const kv = old.match(/"binding"\s*:\s*"OAUTH_KV"\s*,\s*"id"\s*:\s*"([^"]+)"/)?.[1];
if (old && (!name || !existsSync(secrets)))
  throw new Error("Recover the original .local/cloud folder to update the same deployment.");
base.name = name ?? "banker-" + randomBytes(6).toString("hex");
base.main = "../../worker/index.ts";
base.assets.directory = "../../dist";
base.$schema = "../../node_modules/wrangler/config-schema.json";
if (base.d1_databases?.[0]) {
  base.d1_databases[0].migrations_dir = "../../migrations";
  if (database) base.d1_databases[0].database_id = database;
  else if (base.d1_databases[0].database_id === "00000000-0000-0000-0000-000000000000") {
    delete base.d1_databases[0].database_id;
  }
}
if (base.kv_namespaces?.[0]) {
  if (kv) base.kv_namespaces[0].id = kv;
  else if (
    /^0+$/.test(base.kv_namespaces[0].id ?? "") ||
    base.kv_namespaces[0].id === "00000000-0000-0000-0000-000000000000"
  ) {
    delete base.kv_namespaces[0].id;
  }
}
if (!existsSync(secrets)) {
  const key = () => randomBytes(32).toString("base64url");
  writeFileSync(secrets, JSON.stringify({ BETTER_AUTH_SECRET: key(), SETUP_CODE: key() }), {
    flag: "wx",
    mode: 0o600,
  });
}
writeFileSync(config, JSON.stringify(base, null, 2) + "\n", { mode: 0o600 });
const keys = JSON.parse(readFileSync(secrets, "utf8"));
if (!keys.BETTER_AUTH_SECRET || !keys.SETUP_CODE) throw new Error("Incomplete deployment credentials.");
const args = ["exec", "wrangler", "deploy", "--config", config, "--secrets-file", secrets];
const output = resolve(directory, "deployment.ndjson");
if (dry) args.push("--dry-run", "--outdir", resolve(directory, "bundle"));
else {
  writeFileSync(output, "", { mode: 0o600 });
  process.env.WRANGLER_OUTPUT_FILE_PATH = output;
}
run("pnpm", args);
if (!dry) {
  const first = !existsSync(owner);
  const deployment = readFileSync(output, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .find((e) => e.type === "deploy" && e.worker_name === base.name);
  // Never put the registration secret on an arbitrary URL or in deployment logs.
  const address = deployment?.targets?.find(
    (t) =>
      /^https:\/\/banker-[a-f0-9]+\.[a-z0-9-]+\.workers\.dev$/.test(t) &&
      t.startsWith("https://" + base.name + "."),
  );
  writeFileSync(
    owner,
    `Open ${address || "the HTTPS address printed by Wrangler"} and register your email and password. Optionally add a Passkey or authenticator.\n\nYour one-time owner setup code is\n\n${keys.SETUP_CODE}\n\nKeep .local/cloud private. Back it up and keep using it when updating Banker.\n`,
    { mode: 0o600 },
  );
  if (first) {
    console.log("Owner setup instructions are in " + owner + ".");
    if (process.platform === "darwin")
      run("open", address ? [address + "/#setup=" + keys.SETUP_CODE] : ["-t", owner]);
  }
}
