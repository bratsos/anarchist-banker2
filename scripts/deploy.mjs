import { dirname, relative, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const PLACEHOLDER_UUID = "00000000-0000-0000-0000-000000000000";
const DEFAULT_DB_NAMES = new Set(["anarchist-banker", "anarchist-banker-db"]);

export function parseJsonc(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return JSON.parse(out.replace(/,\s*([}\]])/g, "$1"));
}

export function isPlaceholderId(id) {
  return !id || /^0+$/.test(id) || id === PLACEHOLDER_UUID;
}

export function isDatabaseNotFound(text) {
  return /code:\s*7404|could not be found|Couldn't find a D1 DB|missing a database_id/i.test(text);
}

export function parseJsonArray(text) {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function resolveFallbackDbName(workerName, configuredName) {
  const effectiveWorker = workerName?.trim() || "anarchist-banker";
  const effectiveConfigured = configuredName?.trim() || "";
  if (
    (!effectiveConfigured || DEFAULT_DB_NAMES.has(effectiveConfigured)) &&
    effectiveWorker !== "anarchist-banker"
  ) {
    return `${effectiveWorker}-db`;
  }
  return effectiveConfigured || `${effectiveWorker}-db`;
}

function toPosixRelative(fromDir, targetPath) {
  const rel = relative(fromDir, resolve(targetPath)).replaceAll("\\", "/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function run(program, args) {
  const result = spawnSync(program, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function runCapture(program, args, { echo = true, env } = {}) {
  const result = spawnSync(program, args, {
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
  });
  if (result.error) throw result.error;
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (echo) {
    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
  }
  return {
    status: result.status ?? 1,
    stdout,
    stderr,
    output: `${stdout}\n${stderr}`,
  };
}

function listD1Databases() {
  const res = runCapture("pnpm", ["exec", "wrangler", "d1", "list", "--json"], {
    echo: false,
    env: { WRANGLER_HIDE_BANNER: "true" },
  });
  if (res.status !== 0) return null;
  return parseJsonArray(res.stdout);
}

function findDbBinding(cfg) {
  return cfg.d1_databases?.find((d) => d.binding === "DB") ?? cfg.d1_databases?.[0];
}

function buildTempCiConfig(base, ciConfigPath, resolvedDb) {
  const cfg = structuredClone(base);
  const ciDir = dirname(resolve(ciConfigPath));
  if (cfg.main) cfg.main = toPosixRelative(ciDir, cfg.main);
  if (cfg.assets?.directory) cfg.assets.directory = toPosixRelative(ciDir, cfg.assets.directory);
  if (cfg.$schema) cfg.$schema = toPosixRelative(ciDir, cfg.$schema);
  const db = findDbBinding(cfg);
  if (db) {
    db.migrations_dir = toPosixRelative(ciDir, db.migrations_dir || "migrations");
    if (resolvedDb) {
      db.database_name = resolvedDb.name;
      db.database_id = resolvedDb.uuid;
    } else if (isPlaceholderId(db.database_id)) {
      delete db.database_id;
    }
  }
  if (cfg.kv_namespaces?.[0] && isPlaceholderId(cfg.kv_namespaces[0].id)) {
    delete cfg.kv_namespaces[0].id;
  }
  mkdirSync(ciDir, { recursive: true, mode: 0o700 });
  writeFileSync(ciConfigPath, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  return ciConfigPath;
}

function applyMigrations(configPath) {
  const args = [
    "exec",
    "wrangler",
    "d1",
    "migrations",
    "apply",
    "DB",
    "--remote",
    "--force",
    ...(configPath ? ["--config", configPath] : []),
  ];
  return runCapture("pnpm", args, { echo: true });
}

function deployWorkersCi(dry) {
  if (!existsSync("dist/index.html")) {
    run("pnpm", ["build"]);
  }
  if (dry) {
    run("pnpm", ["exec", "wrangler", "deploy", "--dry-run"]);
    return;
  }

  const base = parseJsonc(readFileSync("wrangler.jsonc", "utf8"));
  const dbBinding = findDbBinding(base);
  const kvBinding = base.kv_namespaces?.[0];
  const configuredId = dbBinding?.database_id;
  const ciConfigPath = ".local/ci/wrangler.jsonc";

  if (!dbBinding) {
    const configPath =
      kvBinding && isPlaceholderId(kvBinding.id)
        ? buildTempCiConfig(base, ciConfigPath, null)
        : null;
    run("pnpm", ["exec", "wrangler", "deploy", ...(configPath ? ["--config", configPath] : [])]);
    return;
  }

  // Happy path: Wrangler config has a real database_id provisioned by Deploy Button.
  if (!isPlaceholderId(configuredId)) {
    const migration = applyMigrations(null);
    if (migration.status === 0) {
      const configPath =
        kvBinding && isPlaceholderId(kvBinding.id)
          ? buildTempCiConfig(base, ciConfigPath, null)
          : null;
      run("pnpm", [
        "exec",
        "wrangler",
        "deploy",
        ...(configPath ? ["--config", configPath] : []),
      ]);
      return;
    }
    if (!isDatabaseNotFound(migration.output)) {
      process.exit(migration.status);
    }
    // Brief wait in case Cloudflare D1 is still propagating right after Deploy Button creation.
    sleepSync(3000);
  }

  // Recovery path: verify whether the configured D1 database actually exists in this account.
  const databases = listD1Databases();
  if (!databases) {
    if (configuredId && !isPlaceholderId(configuredId)) {
      console.warn(
        `Warning: Could not list D1 databases to verify ${configuredId}. Proceeding with deploy; Worker ensureSchema() initializes tables on first request.`,
      );
      run("pnpm", ["exec", "wrangler", "deploy"]);
      return;
    }
    console.error("Failed to list D1 databases while recovering missing database_id.");
    process.exit(1);
  }

  // Subcase A: Configured UUID exists in the account (propagation lag or D1 /query 7404 quirk).
  if (configuredId && !isPlaceholderId(configuredId) && databases.some((d) => d.uuid === configuredId)) {
    const retry = applyMigrations(null);
    if (retry.status !== 0) {
      if (!isDatabaseNotFound(retry.output)) process.exit(retry.status);
      console.warn(
        `Warning: D1 database ${configuredId} exists in account, but D1 /query returned 7404. Proceeding with deploy; Worker ensureSchema() initializes tables on first request.`,
      );
    }
    const configPath =
      kvBinding && isPlaceholderId(kvBinding.id)
        ? buildTempCiConfig(base, ciConfigPath, null)
        : null;
    run("pnpm", [
      "exec",
      "wrangler",
      "deploy",
      ...(configPath ? ["--config", configPath] : []),
    ]);
    return;
  }

  // Subcase B: Configured UUID does not exist in the account (e.g., Deploy Button wrote a phantom ID
  // or repo was connected directly via Workers Builds with placeholder 00000000-...).
  const workerName = process.env.WRANGLER_CI_OVERRIDE_NAME || base.name || "anarchist-banker";
  const targetDbName = resolveFallbackDbName(workerName, dbBinding?.database_name);
  let resolvedDb = databases.find((d) => d.name === targetDbName);

  if (resolvedDb) {
    console.log(
      `D1 database ${configuredId || "(unset)"} was not found; reusing existing D1 database "${resolvedDb.name}" (${resolvedDb.uuid}).`,
    );
  } else {
    console.log(
      `D1 database ${configuredId || "(unset)"} was not found in your Cloudflare account; creating "${targetDbName}"...`,
    );
    const createArgs = [
      "exec",
      "wrangler",
      "d1",
      "create",
      targetDbName,
      "--update-config=false",
      ...(dbBinding?.jurisdiction ? ["--jurisdiction", dbBinding.jurisdiction] : []),
    ];
    const created = runCapture("pnpm", createArgs, {
      echo: true,
      env: { WRANGLER_HIDE_BANNER: "true" },
    });
    const refreshed = listD1Databases();
    resolvedDb = refreshed?.find((d) => d.name === targetDbName);
    if (!resolvedDb) {
      const uuidMatch = created.stdout.match(/database_id["']?\s*[:=]\s*["']([0-9a-f-]{36})["']/i);
      if (uuidMatch) resolvedDb = { name: targetDbName, uuid: uuidMatch[1] };
    }
    if (created.status !== 0 && !resolvedDb) {
      process.exit(created.status);
    }
    if (!resolvedDb) {
      console.error(`Created D1 database "${targetDbName}" but could not resolve its database_id.`);
      process.exit(1);
    }
    console.log(
      `Provisioned D1 database "${resolvedDb.name}" (${resolvedDb.uuid}). Optional: update wrangler.jsonc with this database_id.`,
    );
  }

  const configPath = buildTempCiConfig(base, ciConfigPath, resolvedDb);
  let migration = applyMigrations(configPath);
  if (migration.status !== 0 && isDatabaseNotFound(migration.output)) {
    sleepSync(3000);
    migration = applyMigrations(configPath);
  }
  if (migration.status !== 0) {
    if (!isDatabaseNotFound(migration.output)) process.exit(migration.status);
    console.warn(
      `Warning: D1 /query returned 7404 for "${resolvedDb.name}" (${resolvedDb.uuid}). Proceeding with deploy; Worker ensureSchema() initializes tables on first request.`,
    );
  }
  run("pnpm", ["exec", "wrangler", "deploy", "--config", configPath]);
}

function main() {
  const dry = process.argv.includes("--dry-run");
  const directory = dry ? ".local/check" : ".local/cloud";
  const config = directory + "/wrangler.jsonc";
  const secrets = directory + "/keys.json";
  const owner = directory + "/owner-setup.txt";
  process.umask(0o077);
  process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = "false";
  process.env.WRANGLER_SEND_METRICS = "false";

  // Workers Builds has already built the assets and (normally) provisioned D1 and OAUTH_KV.
  // Apply D1 migrations idempotently before deploying, recovering cleanly if D1 was not provisioned.
  // Never generate new credentials on a CI rebuild.
  if (process.env.WORKERS_CI === "1") {
    deployWorkersCi(dry);
    process.exit(0);
  }

  run("pnpm", ["build"]);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const base = parseJsonc(readFileSync("wrangler.jsonc", "utf8"));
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
    else if (isPlaceholderId(base.d1_databases[0].database_id)) {
      delete base.d1_databases[0].database_id;
    }
  }
  if (base.kv_namespaces?.[0]) {
    if (kv) base.kv_namespaces[0].id = kv;
    else if (isPlaceholderId(base.kv_namespaces[0].id)) {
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
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
