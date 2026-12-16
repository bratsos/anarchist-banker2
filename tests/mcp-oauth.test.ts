import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { Miniflare } from "miniflare";
import { makeLedger } from "../core/ledger.ts";
import type { Book } from "../core/model.ts";
import type { AgentActivityItem, AiJobRecord } from "../worker/ai-jobs.ts";

const ORIGIN = "https://banker.example";

type WorkerModuleMap = Record<string, { type: "esm" | "text"; contents: string }>;

let cachedModules: WorkerModuleMap | null = null;

function buildWorkerModules(): WorkerModuleMap {
  if (cachedModules) return cachedModules;
  const dir = mkdtempSync(join(tmpdir(), "banker-worker-test-"));
  try {
    const configPath = join(dir, "wrangler.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        name: "anarchist-banker-test",
        main: resolve("worker/index.ts"),
        compatibility_date: "2026-12-01",
        compatibility_flags: ["nodejs_compat", "global_fetch_strictly_public"],
        rules: [{ type: "Text", globs: ["**/*.sql"], fallthrough: true }],
      }),
    );
    const outDir = join(dir, "out");
    const result = spawnSync(
      "pnpm",
      ["exec", "wrangler", "deploy", "--config", configPath, "--dry-run", "--outdir", outDir],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          WRANGLER_SEND_METRICS: "false",
          CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
        },
      },
    );
    if (result.status !== 0) {
      throw new Error(`Failed to bundle worker/index.ts:\n${result.stderr}\n${result.stdout}`);
    }
    const modules: WorkerModuleMap = {};
    for (const file of readdirSync(outDir)) {
      if (file.endsWith(".js")) {
        modules[file] = { type: "esm", contents: readFileSync(join(outDir, file), "utf8") };
      } else if (file.endsWith(".sql")) {
        modules[file] = { type: "text", contents: readFileSync(join(outDir, file), "utf8") };
      }
    }
    assert.ok(modules["index.js"], "Wrangler dry-run must emit index.js");
    cachedModules = modules;
    return modules;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

class CookieJar {
  private readonly cookies = new Map<string, string>();

  absorb(response: { headers: { getSetCookie(): string[] } }) {
    for (const raw of response.headers.getSetCookie()) {
      const parts = raw.split(";").map((p) => p.trim());
      const eq = parts[0]?.indexOf("=") ?? -1;
      if (eq <= 0) continue;
      const name = parts[0].slice(0, eq).trim();
      const value = parts[0].slice(eq + 1).trim();
      const expired =
        !value ||
        parts.some(
          (p) =>
            p.toLowerCase() === "max-age=0" ||
            p.toLowerCase().startsWith("max-age=-") ||
            p.toLowerCase().startsWith("expires=thu, 01 jan 1970"),
        );
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  header(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  get(name: string): string | undefined {
    return this.cookies.get(name);
  }
}

function totp(secret: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const normalized = secret.replace(/=+$/g, "").toUpperCase();
  const bits = [...normalized]
    .map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const token = Uint8Array.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const now = new Uint8Array(8);
  new DataView(now.buffer).setBigUint64(0, BigInt(Math.floor(Date.now() / 30000)));
  const sig = createHmac("sha1", token).update(now).digest();
  return String((sig.readUInt32BE(sig[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
}

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

type FetchOptions = {
  method?: string;
  jar?: CookieJar;
  headers?: Record<string, string>;
  json?: unknown;
  form?: Record<string, string>;
  body?: string;
  omitOrigin?: boolean;
};

type JsonRpcResult<T = Record<string, unknown>> = {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: T;
  error?: { code: number; message: string; data?: unknown };
};

type McpToolCallResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

type WorkerResponse = {
  status: number;
  headers: {
    get(name: string): string | null;
    getSetCookie(): string[];
  };
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
  clone(): WorkerResponse;
};

function wrapResponse(response: Awaited<ReturnType<Miniflare["dispatchFetch"]>>): WorkerResponse {
  return {
    status: response.status,
    headers: response.headers,
    text: () => response.text(),
    json: <T = unknown>() => response.json() as Promise<T>,
    clone: () => wrapResponse(response.clone()),
  };
}

async function createWorkerHarness(
  t: TestContext,
  options: { secrets?: Record<string, string>; origin?: string } = {},
) {
  const origin = options.origin ?? ORIGIN;
  const modules = buildWorkerModules();
  const envBindings: Record<string, { type: "d1"; id: string } | { type: "kv"; id: string } | { type: "text"; value: string }> = {
    DB: { type: "d1", id: "DB" },
    OAUTH_KV: { type: "kv", id: "OAUTH_KV" },
  };
  for (const [k, v] of Object.entries(options.secrets ?? {})) {
    envBindings[k] = { type: "text", value: v };
  }

  const mf = new Miniflare({
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: "banker",
          compatibilityDate: "2026-12-01",
          compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
          manifest: { mainModule: "index.js", modules },
          env: envBindings,
        },
      },
    ],
  });
  t.after(() => mf.dispose());

  const db = await mf.getD1Database("DB");
  const kv = await mf.getKVNamespace("OAUTH_KV");

  async function req(pathOrUrl: string, opts: FetchOptions = {}): Promise<WorkerResponse> {
    const url = pathOrUrl.startsWith("http") ? pathOrUrl : origin + pathOrUrl;
    const method = opts.method ?? (opts.json !== undefined || opts.form !== undefined ? "POST" : "GET");
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.jar) {
      const cookie = opts.jar.header();
      if (cookie) headers.Cookie = cookie;
    }
    if (
      !opts.omitOrigin &&
      (method === "POST" || method === "DELETE") &&
      !Object.keys(headers).some((k) => k.toLowerCase() === "origin")
    ) {
      headers.Origin = origin;
    }
    let body = opts.body;
    if (opts.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.json);
    } else if (opts.form !== undefined) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(opts.form).toString();
    }
    const response = wrapResponse(
      await mf.dispatchFetch(url, {
        method,
        headers,
        body,
        redirect: "manual",
      }),
    );
    if (opts.jar) opts.jar.absorb(response);
    return response;
  }

  async function registerAndSignIn(params: {
    email: string;
    name: string;
    password: string;
    code?: string;
    vaultMode?: "kv" | "env" | "user";
  }) {
    const regRes = await req("/api/register", {
      json: {
        email: params.email,
        name: params.name,
        password: params.password,
        ...(params.code !== undefined ? { code: params.code } : {}),
        ...(params.vaultMode !== undefined ? { vaultMode: params.vaultMode } : {}),
      },
    });
    assert.equal(regRes.status, 200, `register failed: ${await regRes.clone().text()}`);
    const jar = new CookieJar();
    const loginRes = await req("/api/auth/sign-in/email", {
      jar,
      json: { email: params.email, password: params.password },
    });
    assert.equal(loginRes.status, 200, `sign-in failed: ${await loginRes.clone().text()}`);
    const sessionRes = await req("/api/session", { jar });
    assert.equal(sessionRes.status, 200);
    const session = await sessionRes.json<{
      user: { id: string; email: string; name: string; role: string | null; verified: boolean; enrolled: boolean; hasPasskey: boolean } | null;
    }>();
    assert.ok(session.user, "Expected authenticated session user");
    return { jar, user: session.user };
  }

  async function completeOAuthFlow(params: {
    jar: CookieJar;
    clientName?: string;
    redirectUri?: string;
    scope?: string;
    omitResource?: boolean;
  }) {
    const clientName = params.clientName ?? "Claude Desktop";
    const redirectUri = params.redirectUri ?? "https://claude.ai/api/mcp/auth_callback";
    const scope = params.scope ?? "banker:read banker:write";

    const dcrRes = await req("/oauth/register", {
      omitOrigin: true,
      json: {
        client_name: clientName,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
    });
    assert.equal(dcrRes.status, 201, `DCR failed: ${await dcrRes.clone().text()}`);
    const client = await dcrRes.json<{ client_id: string }>();
    assert.ok(client.client_id);

    const { verifier, challenge } = pkcePair();
    const state = "st-" + crypto.randomUUID();
    const authorizeQuery = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope,
      state,
      ...(params.omitResource === false ? { resource: `${origin}/mcp` } : {}),
    });

    const getAuthRes = await req(`/authorize?${authorizeQuery.toString()}`, { jar: params.jar });
    assert.equal(getAuthRes.status, 200, `GET /authorize failed: ${await getAuthRes.clone().text()}`);
    const consentHtml = await getAuthRes.text();
    const consentCsp = getAuthRes.headers.get("content-security-policy") ?? "";
    const nonceMatch = consentHtml.match(/name="nonce"\s+value="([a-f0-9]+)"/i);
    assert.ok(nonceMatch, "Consent HTML must include a hidden nonce input");
    const nonce = nonceMatch[1];

    const approveRes = await req("/authorize", {
      jar: params.jar,
      form: { nonce, decision: "approve" },
    });
    assert.equal(approveRes.status, 302, `POST /authorize approve failed: ${await approveRes.clone().text()}`);
    const location = approveRes.headers.get("location") ?? "";
    const callbackUrl = new URL(location);
    assert.equal(`${callbackUrl.origin}${callbackUrl.pathname}`, redirectUri);
    assert.equal(callbackUrl.searchParams.get("state"), state);
    const code = callbackUrl.searchParams.get("code");
    assert.ok(code, "Authorization redirect must include code");

    const tokenRes = await req("/oauth/token", {
      omitOrigin: true,
      form: {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: client.client_id,
        code_verifier: verifier,
        ...(params.omitResource === false ? { resource: `${origin}/mcp` } : {}),
      },
    });
    assert.equal(tokenRes.status, 200, `POST /oauth/token failed: ${await tokenRes.clone().text()}`);
    const tokenBody = await tokenRes.json<{
      access_token: string;
      token_type: string;
      refresh_token?: string;
      scope?: string;
    }>();
    assert.ok(tokenBody.access_token);

    return {
      clientId: client.client_id,
      accessToken: tokenBody.access_token,
      refreshToken: tokenBody.refresh_token,
      consentHtml,
      consentCsp,
      getAuthHeaders: getAuthRes.headers,
    };
  }

  async function mcpRpc<T = Record<string, unknown>>(
    token: string,
    method: string,
    params?: Record<string, unknown>,
    id: string | number | undefined = 1,
    sessionId?: string,
  ): Promise<{ status: number; headers: WorkerResponse["headers"]; rpc: JsonRpcResult<T> | null }> {
    const payload: Record<string, unknown> = { jsonrpc: "2.0", method };
    if (id !== undefined) payload.id = id;
    if (params !== undefined) payload.params = params;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    };
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;
    const res = await req("/mcp", { omitOrigin: true, headers, json: payload });
    const text = await res.text();
    const rpc = text ? (JSON.parse(text) as JsonRpcResult<T>) : null;
    return { status: res.status, headers: res.headers, rpc };
  }

  async function mcpTool(
    token: string,
    name: string,
    args: Record<string, unknown> = {},
    sessionId?: string,
  ) {
    const res = await mcpRpc<McpToolCallResult>(
      token,
      "tools/call",
      { name, arguments: args },
      Math.floor(Math.random() * 100_000) + 1,
      sessionId,
    );
    return {
      status: res.status,
      headers: res.headers,
      rpc: res.rpc,
      result: res.rpc?.result,
      structured: res.rpc?.result?.structuredContent ?? {},
    };
  }

  return { mf, db, kv, origin, req, registerAndSignIn, completeOAuthFlow, mcpRpc, mcpTool };
}

const sampleChatTurn = {
  type: "lookup",
  question: "Private household net worth check",
  period: "2026",
  plan: { calls: [{ tool: "portfolio" }] },
};

await test("split secrets zero-secret boot and 3-mode vault (kv, env, user) enforce 423 lock/unlock and skip IBKR cron safely", async (t) => {
  // 1. Zero-secret boot (no BETTER_AUTH_SECRET, no VAULT_SECRET, no SETUP_CODE)
  const h = await createWorkerHarness(t);

  const initialSessionRes = await h.req("/api/session");
  assert.equal(initialSessionRes.status, 200);
  const initialSession = await initialSessionRes.json<{
    user: unknown;
    setup: boolean;
    setupCodeRequired: boolean;
    vaultMode: string;
    hasEnvVaultSecret: boolean;
  }>();
  assert.equal(initialSession.user, null);
  assert.equal(initialSession.setup, true);
  assert.equal(initialSession.setupCodeRequired, false);
  assert.equal(initialSession.vaultMode, "kv");
  assert.equal(initialSession.hasEnvVaultSecret, false);

  const kvSessionSecret = await h.kv.get("sys:session_secret");
  assert.ok(kvSessionSecret && /^[a-f0-9]{64}$/.test(kvSessionSecret), "Expected auto-managed KV session secret");

  const { jar: ownerJar } = await h.registerAndSignIn({
    email: "owner@example.org",
    name: "Owner",
    password: "super-strong-owner-pass",
  });

  // KV mode vault status and encrypted chat round-trip
  const kvVault = await (await h.req("/api/vault", { jar: ownerJar })).json<{
    mode: string;
    hasEnvSecret: boolean;
    locked: boolean;
    supportsCron: boolean;
  }>();
  assert.deepEqual(kvVault, { mode: "kv", hasEnvSecret: false, locked: false, supportsCron: true });

  const kvChatId = crypto.randomUUID();
  const saveKvChat = await h.req("/api/chats", {
    jar: ownerJar,
    json: { id: kvChatId, revision: 0, index: 0, turn: sampleChatTurn },
  });
  assert.equal(saveKvChat.status, 200);
  const kvVaultSecret = await h.kv.get("sys:vault_secret");
  assert.ok(kvVaultSecret && /^[a-f0-9]{64}$/.test(kvVaultSecret), "Expected lazily created KV vault secret");

  // Invite a non-owner household member and verify POST /api/vault is owner-only
  const inviteRes = await h.req("/api/members", {
    jar: ownerJar,
    json: { intent: "invite", email: "member@example.org" },
  });
  assert.equal(inviteRes.status, 200);
  const { code: inviteCode } = await inviteRes.json<{ code: string }>();

  const { jar: memberJar } = await h.registerAndSignIn({
    email: "member@example.org",
    name: "Member",
    password: "super-strong-member-pass",
    code: inviteCode,
  });

  assert.equal((await h.req("/api/vault", { jar: memberJar })).status, 200);
  assert.equal((await h.req("/api/vault", { jar: memberJar, json: { mode: "user" } })).status, 403);

  // Switch to 'env' mode when VAULT_SECRET is absent -> locked + 423 on vault-protected routes
  const envSwitch = await h.req("/api/vault", { jar: ownerJar, json: { mode: "env" } });
  assert.equal(envSwitch.status, 200);
  assert.deepEqual(await envSwitch.json(), {
    mode: "env",
    hasEnvSecret: false,
    locked: true,
    supportsCron: false,
  });
  const envLockedRes = await h.req("/api/chats", { jar: ownerJar });
  assert.equal(envLockedRes.status, 423);
  assert.equal((await envLockedRes.json<{ error: string }>()).error, "vault_locked");

  // Switch to 'user' mode with generateKey: true
  const userSwitchRes = await h.req("/api/vault", {
    jar: ownerJar,
    json: { mode: "user", generateKey: true },
  });
  assert.equal(userSwitchRes.status, 200);
  const userSwitch = await userSwitchRes.json<{
    mode: string;
    hasEnvSecret: boolean;
    locked: boolean;
    supportsCron: boolean;
    suggestedKey: string;
  }>();
  assert.equal(userSwitch.mode, "user");
  assert.equal(userSwitch.locked, true);
  assert.equal(userSwitch.supportsCron, false);
  assert.match(userSwitch.suggestedKey, /^[a-f0-9]{64}$/);
  const userVaultKey = userSwitch.suggestedKey;

  // In 'user' mode without X-Banker-Vault-Key, vault-protected endpoints return 423 { error: "vault_locked" }
  for (const lockedCall of [
    h.req("/api/chats", { jar: ownerJar }),
    h.req("/api/chats", {
      jar: ownerJar,
      json: { id: crypto.randomUUID(), revision: 0, index: 0, turn: sampleChatTurn },
    }),
    h.req("/api/ibkr", { jar: ownerJar, json: { intent: "refresh" } }),
  ]) {
    const res = await lockedCall;
    assert.equal(res.status, 423);
    const body = await res.json<{ error: string; message: string }>();
    assert.equal(body.error, "vault_locked");
    assert.ok(body.message.length > 0);
  }

  // With X-Banker-Vault-Key, GET /api/vault unlocks and encrypted chat write/read succeeds
  const unlockedVault = await (
    await h.req("/api/vault", {
      jar: ownerJar,
      headers: { "X-Banker-Vault-Key": userVaultKey },
    })
  ).json<{ mode: string; locked: boolean; supportsCron: boolean }>();
  assert.equal(unlockedVault.mode, "user");
  assert.equal(unlockedVault.locked, false);
  assert.equal(unlockedVault.supportsCron, false);

  // Clear prior kv-encrypted chat row so listing only decrypts user-key-encrypted turns
  await h.db.prepare("DELETE FROM chat_turn").run();

  const userChatId = crypto.randomUUID();
  const saveUserChat = await h.req("/api/chats", {
    jar: ownerJar,
    headers: { "X-Banker-Vault-Key": userVaultKey },
    json: { id: userChatId, revision: 0, index: 0, turn: sampleChatTurn },
  });
  assert.equal(saveUserChat.status, 200);

  const listUserChats = await h.req("/api/chats", {
    jar: ownerJar,
    headers: { "X-Banker-Vault-Key": userVaultKey },
  });
  assert.equal(listUserChats.status, 200);
  const chatsList = await listUserChats.json<Array<{ id: string; title: string }>>();
  assert.equal(chatsList.length, 1);
  assert.equal(chatsList[0].id, userChatId);
  assert.equal(chatsList[0].title, sampleChatTurn.question);

  // Verify ciphertext in D1 does not leak plaintext and userVaultKey is never persisted
  const storedTurn = await h.db.prepare("SELECT body FROM chat_turn WHERE chatId=?").bind(userChatId).first<string>("body");
  assert.ok(storedTurn && !storedTurn.includes(sampleChatTurn.question));
  const vaultConfigRow = await h.db.prepare("SELECT * FROM vault_config").first();
  assert.ok(!JSON.stringify(vaultConfigRow).includes(userVaultKey));
  assert.notEqual(await h.kv.get("sys:vault_secret"), userVaultKey);

  // Without the header, the same endpoint is locked again
  const relockedRes = await h.req("/api/chats", { jar: ownerJar });
  assert.equal(relockedRes.status, 423);
  assert.equal((await relockedRes.json<{ error: string }>()).error, "vault_locked");

  // Seed an IBKR row and invoke scheduled() cron in 'user' mode -> must safely skip without crashing
  await h.db
    .prepare("INSERT OR REPLACE INTO ibkr (id, secret, account, issue, lease) VALUES (1, 'ciphertext', 'IBKR …1234', NULL, 0)")
    .run();
  const worker = await h.mf.getWorker("banker");
  await worker.scheduled({ scheduledTime: new Date(), cron: "15 6 * * *" });
  const ibkrRow = await h.db.prepare("SELECT issue, lease FROM ibkr WHERE id = 1").first<{ issue: string | null; lease: number }>();
  assert.equal(ibkrRow?.issue, null);
  assert.equal(ibkrRow?.lease, 0);

  // 2. Separate Worker booted with VAULT_SECRET defaults to 'env' mode and unlocks automatically
  const envWorker = await createWorkerHarness(t, {
    secrets: { VAULT_SECRET: "a".repeat(64) },
  });
  const envSess = await (await envWorker.req("/api/session")).json<{
    vaultMode: string;
    hasEnvVaultSecret: boolean;
  }>();
  assert.equal(envSess.vaultMode, "env");
  assert.equal(envSess.hasEnvVaultSecret, true);

  const { jar: envOwnerJar } = await envWorker.registerAndSignIn({
    email: "env-owner@example.org",
    name: "Env Owner",
    password: "super-strong-env-owner-pass",
  });
  const envStatus = await (await envWorker.req("/api/vault", { jar: envOwnerJar })).json<{
    mode: string;
    hasEnvSecret: boolean;
    locked: boolean;
    supportsCron: boolean;
  }>();
  assert.deepEqual(envStatus, { mode: "env", hasEnvSecret: true, locked: false, supportsCron: true });
  const envChatRes = await envWorker.req("/api/chats", {
    jar: envOwnerJar,
    json: { id: crypto.randomUUID(), revision: 0, index: 0, turn: sampleChatTurn },
  });
  assert.equal(envChatRes.status, 200);
  assert.equal(await envWorker.kv.get("sys:vault_secret"), null);
});

await test("auth upgrades enforce PBKDF2-100k, atomic oneOwner without SETUP_CODE, optional TOTP, and WebAuthn passkey options", async (t) => {
  const h = await createWorkerHarness(t);

  // Race two concurrent owner registrations when SETUP_CODE is unset -> atomic oneOwner allows exactly 1
  const [raceA, raceB] = await Promise.all([
    h.req("/api/register", {
      json: { email: "first-owner@example.org", name: "First", password: "owner-password-1234" },
    }),
    h.req("/api/register", {
      json: { email: "second-owner@example.org", name: "Second", password: "owner-password-5678" },
    }),
  ]);
  const statuses = [raceA.status, raceB.status].sort((a, b) => a - b);
  assert.equal(statuses[0], 200, "Exactly one owner registration must succeed");
  assert.ok(statuses[1] === 403 || statuses[1] === 409, `Loser must be rejected with 403/409, got ${statuses[1]}`);

  const ownerCount = await h.db.prepare("SELECT COUNT(*) AS n FROM member WHERE role='owner'").first<{ n: number }>();
  assert.equal(ownerCount?.n, 1);
  const orphanUsers = await h.db
    .prepare("SELECT COUNT(*) AS n FROM user WHERE id NOT IN (SELECT userId FROM member)")
    .first<{ n: number }>();
  assert.equal(orphanUsers?.n, 0, "Losing owner race must not leave orphaned user rows");

  // Sequential 2nd owner attempt without an invitation is rejected
  const secondAttempt = await h.req("/api/register", {
    json: { email: "third@example.org", name: "Third", password: "third-password-1234" },
  });
  assert.equal(secondAttempt.status, 403);

  // Verify winning owner credentials hash uses pbkdf2$100000$ (never scrypt)
  const winnerEmail = raceA.status === 200 ? "first-owner@example.org" : "second-owner@example.org";
  const winnerPassword = raceA.status === 200 ? "owner-password-1234" : "owner-password-5678";
  const accountRow = await h.db
    .prepare("SELECT a.password, u.id FROM account a JOIN user u ON u.id = a.userId WHERE u.email = ?")
    .bind(winnerEmail)
    .first<{ password: string; id: string }>();
  assert.ok(accountRow?.password, "Expected password hash in account table");
  assert.match(accountRow.password, /^pbkdf2\$100000\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
  assert.ok(!accountRow.password.toLowerCase().includes("scrypt"));

  // Wrong password rejected; correct PBKDF2 password succeeds
  const badLogin = await h.req("/api/auth/sign-in/email", {
    json: { email: winnerEmail, password: "wrong-password-1234" },
  });
  assert.equal(badLogin.status, 401);

  const jar = new CookieJar();
  const goodLogin = await h.req("/api/auth/sign-in/email", {
    jar,
    json: { email: winnerEmail, password: winnerPassword },
  });
  assert.equal(goodLogin.status, 200);

  // Owner is verified: true immediately without mandatory TOTP
  const sessionBeforeTotp = await (await h.req("/api/session", { jar })).json<{
    user: { id: string; enrolled: boolean; verified: boolean; hasPasskey: boolean };
  }>();
  assert.equal(sessionBeforeTotp.user.enrolled, false);
  assert.equal(sessionBeforeTotp.user.verified, true);
  assert.equal(sessionBeforeTotp.user.hasPasskey, false);
  assert.equal((await h.req("/api/book", { jar })).status, 200);

  // Enable optional TOTP 2FA -> verify enrollment -> sign out -> password login requires TOTP
  const enableTotpRes = await h.req("/api/auth/two-factor/enable", {
    jar,
    json: { password: winnerPassword },
  });
  assert.equal(enableTotpRes.status, 200);
  const enableBody = await enableTotpRes.json<{ ok: boolean; totpURI: string; backupCodes: string[] }>();
  assert.equal(enableBody.ok, true);
  assert.ok(enableBody.totpURI.startsWith("otpauth://totp/"));
  assert.equal(enableBody.backupCodes.length, 10);
  const totpSecret = new URL(enableBody.totpURI).searchParams.get("secret");
  assert.ok(totpSecret, "totpURI must contain secret");

  const confirmEnroll = await h.req("/api/auth/two-factor/verify-totp", {
    jar,
    json: { code: totp(totpSecret) },
  });
  assert.equal(confirmEnroll.status, 200);

  // Sign out and sign back in with email+password -> blocked until TOTP verified
  assert.equal((await h.req("/api/auth/sign-out", { jar, json: {} })).status, 200);
  const reloginJar = new CookieJar();
  const reloginRes = await h.req("/api/auth/sign-in/email", {
    jar: reloginJar,
    json: { email: winnerEmail, password: winnerPassword },
  });
  assert.equal(reloginRes.status, 200);
  const reloginBody = await reloginRes.json<{ ok: boolean; twoFactorRedirect?: boolean }>();
  assert.equal(reloginBody.twoFactorRedirect, true);
  assert.equal((await h.req("/api/book", { jar: reloginJar })).status, 401);

  const verifyLogin = await h.req("/api/auth/two-factor/verify-totp", {
    jar: reloginJar,
    json: { code: totp(totpSecret) },
  });
  assert.equal(verifyLogin.status, 200);
  const verifiedSession = await (await h.req("/api/session", { jar: reloginJar })).json<{
    user: { enrolled: boolean; verified: boolean };
  }>();
  assert.equal(verifiedSession.user.enrolled, true);
  assert.equal(verifiedSession.user.verified, true);
  assert.equal((await h.req("/api/book", { jar: reloginJar })).status, 200);

  // Disable TOTP cleanly
  const disableRes = await h.req("/api/auth/two-factor/disable", {
    jar: reloginJar,
    json: { password: winnerPassword },
  });
  assert.equal(disableRes.status, 200);

  // Passkey list, register-options, login-options, and delete
  const emptyPasskeys = await (await h.req("/api/passkey", { jar: reloginJar })).json<{ passkeys: unknown[] }>();
  assert.deepEqual(emptyPasskeys, { passkeys: [] });

  const regOptsRes = await h.req("/api/passkey/register/options", { jar: reloginJar, json: {} });
  assert.equal(regOptsRes.status, 200);
  const regOpts = await regOptsRes.json<{
    challenge: string;
    rp: { name: string; id: string };
    user: { name: string };
    excludeCredentials?: Array<{ id: string }>;
  }>();
  assert.ok(typeof regOpts.challenge === "string" && regOpts.challenge.length >= 20);
  assert.equal(regOpts.rp.name, "Anarchist Banker");
  assert.equal(regOpts.rp.id, "banker.example");
  assert.equal(regOpts.user.name, winnerEmail);
  assert.equal(await h.kv.get(`passkey:reg:${accountRow.id}`), regOpts.challenge);

  const loginOptsRes = await h.req("/api/passkey/login/options", { json: {} });
  assert.equal(loginOptsRes.status, 200);
  const loginOpts = await loginOptsRes.json<{ challenge: string; rpId: string }>();
  assert.ok(typeof loginOpts.challenge === "string" && loginOpts.challenge.length >= 20);
  assert.equal(loginOpts.rpId, "banker.example");
  assert.equal(await h.kv.get(`passkey:auth:${loginOpts.challenge}`), "banker.example");

  // Seed a passkey row and verify listing, excludeCredentials, allowCredentials, hasPasskey, and deletion
  const pkId = crypto.randomUUID();
  const credId = "cred-" + crypto.randomUUID();
  await h.db
    .prepare(
      "INSERT INTO passkey (id, userId, credentialId, publicKey, counter, transports, name, createdAt) VALUES (?,?,?,?,?,?,?,?)",
    )
    .bind(pkId, accountRow.id, credId, "AQIDBA", 0, JSON.stringify(["internal"]), "MacBook Touch ID", Date.now())
    .run();

  const listedPasskeys = await (await h.req("/api/passkey", { jar: reloginJar })).json<{
    passkeys: Array<{ id: string; name: string; transports: string[] | null }>;
  }>();
  assert.equal(listedPasskeys.passkeys.length, 1);
  assert.equal(listedPasskeys.passkeys[0].id, pkId);
  assert.equal(listedPasskeys.passkeys[0].name, "MacBook Touch ID");
  assert.deepEqual(listedPasskeys.passkeys[0].transports, ["internal"]);

  const sessionWithPk = await (await h.req("/api/session", { jar: reloginJar })).json<{
    user: { hasPasskey: boolean };
  }>();
  assert.equal(sessionWithPk.user.hasPasskey, true);

  const loginOptsEmail = await (
    await h.req("/api/passkey/login/options", { json: { email: winnerEmail } })
  ).json<{ challenge: string; allowCredentials?: Array<{ id: string }> }>();
  assert.equal(loginOptsEmail.allowCredentials?.[0]?.id, credId);

  assert.equal((await h.req(`/api/passkey/${pkId}`, { method: "DELETE", jar: reloginJar })).status, 200);
  assert.equal((await h.req(`/api/passkey/${pkId}`, { method: "DELETE", jar: reloginJar })).status, 404);

  // Verify SETUP_CODE enforcement when explicitly configured
  const guarded = await createWorkerHarness(t, {
    secrets: { SETUP_CODE: "strict-owner-setup-code-12345" },
  });
  const guardedSess = await (await guarded.req("/api/session")).json<{ setupCodeRequired: boolean }>();
  assert.equal(guardedSess.setupCodeRequired, true);
  assert.equal(
    (
      await guarded.req("/api/register", {
        json: { email: "o@example.org", name: "O", password: "owner-password-1234" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await guarded.req("/api/register", {
        json: {
          email: "o@example.org",
          name: "O",
          password: "owner-password-1234",
          code: "strict-owner-setup-code-12345",
        },
      })
    ).status,
    200,
  );
});

await test("OAuth 2.1 discovery, /authorize redirect and CSP, DCR + PKCE S256 (omitted resource), and connection revocation", async (t) => {
  const h = await createWorkerHarness(t);
  const { jar: ownerJar } = await h.registerAndSignIn({
    email: "oauth-owner@example.org",
    name: "OAuth Owner",
    password: "oauth-owner-password-1234",
  });

  // 1. Discovery & setup endpoints
  const asMetaRes = await h.req("/.well-known/oauth-authorization-server");
  assert.equal(asMetaRes.status, 200);
  const asMeta = await asMetaRes.json<{
    issuer: string;
    authorization_endpoint: string;
    token_endpoint: string;
    registration_endpoint: string;
    client_id_metadata_document_supported: boolean;
    code_challenge_methods_supported: string[];
    scopes_supported: string[];
    protected_resources: string[];
  }>();
  assert.equal(asMeta.issuer, ORIGIN);
  assert.equal(asMeta.authorization_endpoint, `${ORIGIN}/authorize`);
  assert.equal(asMeta.token_endpoint, `${ORIGIN}/oauth/token`);
  assert.equal(asMeta.registration_endpoint, `${ORIGIN}/oauth/register`);
  assert.equal(asMeta.client_id_metadata_document_supported, true);
  assert.ok(asMeta.code_challenge_methods_supported.includes("S256"));
  assert.deepEqual(asMeta.scopes_supported, ["banker:read", "banker:write"]);
  assert.deepEqual(asMeta.protected_resources, [`${ORIGIN}/mcp`]);

  // RFC 9728 Protected Resource Metadata: canonical /mcp path returns 200; root alias is 404 per RFC 9728 §3.3
  const prmMcpRes = await h.req("/.well-known/oauth-protected-resource/mcp");
  assert.equal(prmMcpRes.status, 200);
  const prmMcp = await prmMcpRes.json<{
    resource: string;
    authorization_servers: string[];
    bearer_methods_supported: string[];
    resource_name: string;
  }>();
  assert.equal(prmMcp.resource, `${ORIGIN}/mcp`);
  assert.deepEqual(prmMcp.authorization_servers, [ORIGIN]);
  assert.deepEqual(prmMcp.bearer_methods_supported, ["header"]);
  assert.equal(prmMcp.resource_name, "Anarchist Banker");

  const prmRootRes = await h.req("/.well-known/oauth-protected-resource");
  assert.equal(prmRootRes.status, 404);

  const wellKnownMcpRes = await h.req("/.well-known/mcp");
  assert.equal(wellKnownMcpRes.status, 200);
  const wellKnownMcp = await wellKnownMcpRes.json<{
    mcp_endpoint: string;
    transport: string;
    setup_guide: string;
    authentication: { dcr: boolean; cimd: boolean; protected_resource_metadata: string };
    extensions: Record<string, boolean>;
  }>();
  assert.equal(wellKnownMcp.mcp_endpoint, `${ORIGIN}/mcp`);
  assert.equal(wellKnownMcp.transport, "streamable-http");
  assert.equal(wellKnownMcp.setup_guide, `${ORIGIN}/START.md`);
  assert.equal(wellKnownMcp.authentication.dcr, true);
  assert.equal(wellKnownMcp.authentication.cimd, true);
  assert.equal(
    wellKnownMcp.authentication.protected_resource_metadata,
    `${ORIGIN}/.well-known/oauth-protected-resource/mcp`,
  );
  assert.equal(wellKnownMcp.extensions["io.modelcontextprotocol/ui"], true);

  const startMdRes = await h.req("/START.md");
  assert.equal(startMdRes.status, 200);
  assert.match(startMdRes.headers.get("content-type") ?? "", /^text\/markdown/i);
  const startMd = await startMdRes.text();
  assert.ok(startMd.includes(`${ORIGIN}/mcp`));
  assert.ok(startMd.includes("household_brief"));
  assert.ok(startMd.includes("muse.ai"));
  assert.ok(startMd.includes("Add custom connector") || startMd.includes("Add connector"));

  // 2. Unauthenticated POST /mcp returns 401 with WWW-Authenticate
  const unauthMcp = await h.req("/mcp", {
    omitOrigin: true,
    json: { jsonrpc: "2.0", id: 1, method: "ping" },
  });
  assert.equal(unauthMcp.status, 401);
  const wwwAuth = unauthMcp.headers.get("www-authenticate") ?? "";
  assert.match(wwwAuth, /Bearer/i);
  assert.ok(wwwAuth.includes(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`));

  // 3. Unauthenticated GET /authorize redirects to /#login?next=...
  const unauthAuthorize = await h.req(
    "/authorize?response_type=code&client_id=test&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback",
  );
  assert.equal(unauthAuthorize.status, 302);
  const loginRedirect = unauthAuthorize.headers.get("location") ?? "";
  assert.ok(
    loginRedirect.startsWith(`${ORIGIN}/#login?next=%2Fauthorize%3F`),
    `Unexpected login redirect: ${loginRedirect}`,
  );

  // 3b. POST /authorize deny -> 302 access_denied, and replaying the used nonce -> 400
  const denyDcr = await (
    await h.req("/oauth/register", {
      omitOrigin: true,
      json: {
        client_name: "Deny Probe Client",
        redirect_uris: ["https://probe.example/cb"],
        grant_types: ["authorization_code"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
    })
  ).json<{ client_id: string }>();
  const denyPkce = pkcePair();
  const denyGet = await h.req(
    `/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: denyDcr.client_id,
      redirect_uri: "https://probe.example/cb",
      code_challenge: denyPkce.challenge,
      code_challenge_method: "S256",
      state: "deny-state",
    }).toString()}`,
    { jar: ownerJar },
  );
  assert.equal(denyGet.status, 200);
  const denyHtml = await denyGet.text();
  const denyNonce = denyHtml.match(/name="nonce"\s+value="([a-f0-9]+)"/i)?.[1];
  assert.ok(denyNonce);
  const denyPost = await h.req("/authorize", { jar: ownerJar, form: { nonce: denyNonce, decision: "deny" } });
  assert.equal(denyPost.status, 302);
  const denyLoc = new URL(denyPost.headers.get("location") ?? "");
  assert.equal(denyLoc.searchParams.get("error"), "access_denied");
  assert.equal(denyLoc.searchParams.get("state"), "deny-state");
  // Replaying single-use nonce must fail
  const replayPost = await h.req("/authorize", { jar: ownerJar, form: { nonce: denyNonce, decision: "approve" } });
  assert.equal(replayPost.status, 400);

  // 4. Full OAuth 2.1 flow with OMITTED RFC 8707 `resource` parameter
  const flow = await h.completeOAuthFlow({
    jar: ownerJar,
    clientName: "Claude Desktop",
    redirectUri: "https://claude.ai/api/mcp/auth_callback",
    omitResource: true,
  });

  // Consent HTML & CSP checks: MUST NOT include `form-action` so cross-origin 302 callback succeeds
  assert.ok(flow.consentHtml.includes("Claude Desktop"));
  assert.ok(flow.consentHtml.includes("oauth-owner@example.org"));
  assert.ok(flow.consentCsp.includes("frame-ancestors 'none'"));
  assert.doesNotMatch(flow.consentCsp, /form-action/i);
  assert.equal(flow.getAuthHeaders.get("x-frame-options"), "DENY");

  // Authenticated /mcp call succeeds with Bearer token
  const ping = await h.mcpRpc(flow.accessToken, "ping");
  assert.equal(ping.status, 200);
  assert.deepEqual(ping.rpc?.result, {});

  // 5. GET /api/ai/connections lists the active grant
  const listRes = await h.req("/api/ai/connections", { jar: ownerJar });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json<{
    mcpUrl: string;
    startMdUrl: string;
    connections: Array<{ grantId: string; clientId: string; clientName: string; provider: string; scope: string[] }>;
  }>();
  assert.equal(listBody.mcpUrl, `${ORIGIN}/mcp`);
  assert.equal(listBody.startMdUrl, `${ORIGIN}/START.md`);
  assert.equal(listBody.connections.length, 1);
  assert.equal(listBody.connections[0].clientName, "Claude Desktop");
  assert.equal(listBody.connections[0].provider, "claude");
  assert.equal(listBody.connections[0].clientId, flow.clientId);

  // 6. Revoke grant via POST /api/ai/connections/revoke -> subsequent /mcp fails!
  const revokeRes = await h.req("/api/ai/connections/revoke", {
    jar: ownerJar,
    json: { grantId: listBody.connections[0].grantId },
  });
  assert.equal(revokeRes.status, 200);
  assert.deepEqual(await revokeRes.json(), { ok: true });

  const afterList = await (await h.req("/api/ai/connections", { jar: ownerJar })).json<{
    connections: unknown[];
  }>();
  assert.equal(afterList.connections.length, 0);

  const revokedPing = await h.mcpRpc(flow.accessToken, "ping");
  assert.equal(revokedPing.status, 401);
});

await test("remote MCP server exposes initialize UI extension, all 11 tools, auto-resizing ui:// widgets, and all 6 read tools", async (t) => {
  const h = await createWorkerHarness(t);
  const { jar: ownerJar } = await h.registerAndSignIn({
    email: "mcp-reader@example.org",
    name: "MCP Reader",
    password: "mcp-reader-password-1234",
  });

  // Seed realistic bank, card, broker statements + budget + scheduled bill
  const statements = [
    {
      filename: "checking-2026.csv",
      statement: {
        kind: "bank",
        account: "UBS Checking",
        currency: "CHF",
        balance: { date: "2026-03-31", cents: 1500000 },
        entries: [
          { date: "2026-02-25", cents: 800000, description: "ACME Salary", flow: "income", category: "Salary" },
          { date: "2026-03-01", cents: -220000, description: "Rent Zurich", flow: "expense", category: "Housing" },
          { date: "2026-03-25", cents: 800000, description: "ACME Salary", flow: "income", category: "Salary" },
        ],
      },
    },
    {
      filename: "card-2026.csv",
      statement: {
        kind: "card",
        account: "Swisscard",
        currency: "CHF",
        balance: { date: "2026-03-31", cents: -45000 },
        entries: [
          { date: "2026-03-05", cents: -18500, description: "Migros Paradeplatz", flow: "expense", category: "Groceries" },
          { date: "2026-03-12", cents: -12000, description: "Coop Bahnhof", flow: "expense", category: "Groceries" },
          { date: "2026-03-18", cents: -14500, description: "Bistro Kronenhalle", flow: "expense", category: "Dining" },
        ],
      },
    },
    {
      filename: "ibkr-2026.csv",
      statement: {
        kind: "broker",
        account: "IBKR …9999",
        currency: "CHF",
        balance: {
          date: "2026-03-31",
          cents: 5200000,
          cash: 200000,
          stocks: 5000000,
          positions: [
            {
              symbol: "VT",
              instrumentName: "Vanguard Total World Stock ETF",
              quantity: 500,
              currency: "CHF",
              price: 100,
              value: 5000000,
              cost: 4200000,
            },
          ],
        },
        entries: [],
      },
    },
  ];
  for (const s of statements) {
    assert.equal((await h.req("/api/import", { jar: ownerJar, json: s })).status, 200);
  }
  assert.equal(
    (
      await h.req("/api/change", {
        jar: ownerJar,
        json: { type: "budget", id: "Groceries", cents: 50000 },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await h.req("/api/change", {
        jar: ownerJar,
        json: {
          type: "plan",
          id: "rent-plan",
          name: "Rent Zurich",
          cents: -220000,
          currency: "CHF",
          first: "2026-03-01",
          frequency: "monthly",
        },
      })
    ).status,
    200,
  );

  const { accessToken } = await h.completeOAuthFlow({ jar: ownerJar, clientName: "ChatGPT Connector" });

  // 1. initialize -> asserts io.modelcontextprotocol/ui extension and session header
  const initRes = await h.mcpRpc<{
    protocolVersion: string;
    capabilities: { extensions?: Record<string, unknown> };
    serverInfo: { name: string };
  }>(accessToken, "initialize", {
    protocolVersion: "2025-11-25",
    clientInfo: { name: "test-client", version: "1.0.0" },
  });
  assert.equal(initRes.status, 200);
  const sessionId = initRes.headers.get("mcp-session-id") ?? undefined;
  assert.ok(sessionId, "initialize must emit Mcp-Session-Id");
  assert.equal(initRes.rpc?.result?.serverInfo.name, "anarchist-banker");
  assert.ok(
    initRes.rpc?.result?.capabilities.extensions &&
      "io.modelcontextprotocol/ui" in initRes.rpc.result.capabilities.extensions,
    "initialize must advertise io.modelcontextprotocol/ui extension",
  );

  // notifications/initialized -> 202; GET /mcp -> 405; DELETE /mcp -> 204
  const notifRes = await h.mcpRpc(accessToken, "notifications/initialized", {}, undefined, sessionId);
  assert.equal(notifRes.status, 202);
  const getMcpRes = await h.req("/mcp", {
    method: "GET",
    omitOrigin: true,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  assert.equal(getMcpRes.status, 405);
  const delMcpRes = await h.req("/mcp", {
    method: "DELETE",
    omitOrigin: true,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  assert.equal(delMcpRes.status, 204);

  // prompts/list & prompts/get
  const promptsList = await h.mcpRpc<{ prompts: Array<{ name: string }> }>(
    accessToken,
    "prompts/list",
    {},
    10,
    sessionId,
  );
  assert.equal(promptsList.status, 200);
  assert.equal(promptsList.rpc?.result?.prompts.length, 4);
  const promptGet = await h.mcpRpc<{ messages: Array<{ content: { text: string } }> }>(
    accessToken,
    "prompts/get",
    { name: "financial-brief", arguments: { question: "How is March looking?" } },
    11,
    sessionId,
  );
  assert.equal(promptGet.status, 200);
  assert.ok(promptGet.rpc?.result?.messages[0]?.content.text.includes("household_brief"));

  // 2. tools/list -> all 11 tools + UI widget metadata
  const toolsListRes = await h.mcpRpc<{
    tools: Array<{
      name: string;
      _meta?: {
        ui?: { resourceUri?: string; visibility?: string[] };
        "ui/resourceUri"?: string;
      };
    }>;
  }>(accessToken, "tools/list", {}, 2, sessionId);
  assert.equal(toolsListRes.status, 200);
  const tools = toolsListRes.rpc?.result?.tools ?? [];
  const toolNames = tools.map((tool) => tool.name);
  assert.deepEqual(toolNames, [
    "banker_open",
    "household_brief",
    "show_view",
    "reports",
    "transactions",
    "records",
    "review_queue",
    "apply_categories",
    "save_layout",
    "save_recurring",
    "undo_categories",
  ]);
  const expectedWidgetByTool: Record<string, string> = {
    show_view: "ui://banker/view",
    apply_categories: "ui://banker/review-categories",
    save_layout: "ui://banker/layout-preview",
    save_recurring: "ui://banker/recurring",
  };
  for (const [toolName, expectedUri] of Object.entries(expectedWidgetByTool)) {
    const def = tools.find((t) => t.name === toolName);
    assert.equal(def?._meta?.ui?.resourceUri, expectedUri, `${toolName} must bind _meta.ui.resourceUri`);
    assert.equal(def?._meta?.["ui/resourceUri"], expectedUri, `${toolName} must bind _meta["ui/resourceUri"]`);
    assert.deepEqual(def?._meta?.ui?.visibility, ["model", "app"], `${toolName} must be visible to model and app`);
  }
  const undoDef = tools.find((t) => t.name === "undo_categories");
  assert.deepEqual(
    undoDef?._meta?.ui?.visibility,
    ["model", "app"],
    "undo_categories must declare visibility: ['model', 'app']",
  );

  // 3. resources/list & resources/read for all 5 ui:// MCP App widgets
  const resList = await h.mcpRpc<{ resources: Array<{ uri: string; mimeType: string }> }>(
    accessToken,
    "resources/list",
    {},
    3,
    sessionId,
  );
  assert.deepEqual(
    resList.rpc?.result?.resources.map((r) => [r.uri, r.mimeType]),
    [
      ["ui://banker/view", "text/html;profile=mcp-app"],
      ["ui://banker/handoff", "text/html;profile=mcp-app"],
      ["ui://banker/review-categories", "text/html;profile=mcp-app"],
      ["ui://banker/layout-preview", "text/html;profile=mcp-app"],
      ["ui://banker/recurring", "text/html;profile=mcp-app"],
    ],
  );

  type ResourceReadResult = {
    contents: Array<{ uri: string; mimeType: string; text: string }>;
  };
  const interactiveWidgets = new Set([
    "ui://banker/review-categories",
    "ui://banker/layout-preview",
    "ui://banker/recurring",
  ]);
  for (const uri of [
    "ui://banker/view",
    "ui://banker/handoff",
    "ui://banker/review-categories",
    "ui://banker/layout-preview",
    "ui://banker/recurring",
  ]) {
    const readRes: { status: number; headers: WorkerResponse["headers"]; rpc: JsonRpcResult<ResourceReadResult> | null } =
      await h.mcpRpc<ResourceReadResult>(accessToken, "resources/read", { uri }, 4, sessionId);
    assert.equal(readRes.status, 200);
    const item = readRes.rpc?.result?.contents[0];
    assert.equal(item?.uri, uri);
    assert.equal(item?.mimeType, "text/html;profile=mcp-app");
    assert.ok(item?.text.includes("ResizeObserver"), `${uri} must include ResizeObserver`);
    assert.ok(item?.text.includes("ui/notifications/size-changed"), `${uri} must post ui/notifications/size-changed`);
    assert.ok(item?.text.includes("ui/initialize"), `${uri} must perform SEP-1865 ui/initialize handshake`);
    if (interactiveWidgets.has(uri)) {
      assert.ok(item?.text.includes("tools/call"), `${uri} must support interactive tools/call RPC`);
      assert.ok(item?.text.includes("ui/open-link"), `${uri} must support SEP-1865 ui/open-link`);
    }
  }

  // 4. All 6 read tools
  const open = await h.mcpTool(accessToken, "banker_open", {}, sessionId);
  assert.equal(open.status, 200);
  assert.equal(open.result?.isError, undefined);
  assert.equal(open.structured.role, "owner");
  assert.equal((open.structured.ledger_span as { statements_count: number }).statements_count, 3);
  assert.ok(Array.isArray(open.structured.available_categories));

  const brief = await h.mcpTool(accessToken, "household_brief", { period: "2026-03" }, sessionId);
  assert.equal(brief.status, 200);
  assert.equal(brief.result?.isError, undefined);
  assert.equal(brief.structured.focus_month, "2026-03");
  const netWorth = brief.structured.net_worth as { total_cents: number; account_count: number };
  assert.equal(netWorth.account_count, 3);
  assert.equal(netWorth.total_cents, 1500000 - 45000 + 5200000);
  const portfolioSummary = brief.structured.portfolio_summary as {
    holdings_count: number;
    top_holdings: Array<{ symbol: string }>;
  };
  assert.equal(portfolioSummary.holdings_count, 1);
  assert.equal(portfolioSummary.top_holdings[0].symbol, "VT");
  const budgetPace = brief.structured.budget_pace as { budgets: Array<{ category: string; percent_used: number }> };
  assert.equal(budgetPace.budgets[0]?.category, "Groceries");
  assert.equal(budgetPace.budgets[0]?.percent_used, 61);

  const view = await h.mcpTool(
    accessToken,
    "show_view",
    { measure: "spending", from: "2026-03-01", to: "2026-03-31", blocks: ["Trend", "Categories", "Entries"] },
    sessionId,
  );
  assert.equal(view.status, 200);
  assert.equal(view.result?.isError, undefined);
  assert.equal(view.structured.total_cents, 265000);
  assert.ok(Array.isArray(view.structured.monthly) && view.structured.monthly.length === 1);
  assert.ok(Array.isArray(view.structured.groups) && view.structured.groups.length >= 2);

  const repSpending = await h.mcpTool(accessToken, "reports", { tool: "spending", period: "2026-03" }, sessionId);
  assert.equal(repSpending.status, 200);
  assert.equal(repSpending.result?.isError, undefined);
  assert.match(String(repSpending.structured.answer), /2,650\.00/);

  const repPortfolio = await h.mcpTool(accessToken, "reports", { tool: "portfolio" }, sessionId);
  assert.equal(repPortfolio.status, 200);
  assert.equal(repPortfolio.result?.isError, undefined);
  assert.ok(Array.isArray(repPortfolio.structured.brokers) && repPortfolio.structured.brokers.length === 1);

  const txns = await h.mcpTool(
    accessToken,
    "transactions",
    { q: "Migros", period: "2026-03", limit: 10 },
    sessionId,
  );
  assert.equal(txns.status, 200);
  assert.equal(txns.structured.totalEntries, 1);
  const txnEntries = txns.structured.entries as Array<{ description: string; category: string }>;
  assert.equal(txnEntries[0].description, "Migros Paradeplatz");
  assert.equal(txnEntries[0].category, "Groceries");

  const recHoldings = await h.mcpTool(accessToken, "records", { table: "holdings" }, sessionId);
  assert.equal(recHoldings.status, 200);
  assert.equal(recHoldings.structured.total, 1);
  const holdingRecords = recHoldings.structured.records as Array<{ symbol: string; quantity: number }>;
  assert.equal(holdingRecords[0].symbol, "VT");
  assert.equal(holdingRecords[0].quantity, 500);

  const recSources = await h.mcpTool(accessToken, "records", { table: "sources" }, sessionId);
  assert.equal(recSources.status, 200);
  assert.equal(recSources.structured.total, 3);
});

await test("batched categories round-trip (65 uncategorized payees) advances progress cleanly and reverts via /api/undo-categories", async (t) => {
  const h = await createWorkerHarness(t);
  const { jar: ownerJar } = await h.registerAndSignIn({
    email: "batch-owner@example.org",
    name: "Batch Owner",
    password: "batch-owner-password-1234",
  });

  // Import 65 distinct uncategorized payees
  const entries = Array.from({ length: 65 }, (_, i) => ({
    date: "2026-03-10",
    description: `Merchant ${String(i + 1).padStart(2, "0")}`,
    cents: -(1000 + (65 - i) * 50),
    category: "Uncategorised",
    flow: "expense",
  }));
  const importRes = await h.req("/api/import", {
    jar: ownerJar,
    json: {
      filename: "sixty-five.csv",
      statement: { account: "Swisscard", kind: "card", currency: "CHF", entries },
    },
  });
  assert.equal(importRes.status, 200);

  // Create categories ai_job (65 payees)
  const createJobRes = await h.req("/api/ai/jobs", {
    jar: ownerJar,
    json: { kind: "categories", returnPath: "/#/review" },
  });
  assert.equal(createJobRes.status, 201);
  const createdJob = await createJobRes.json<AiJobRecord>();
  assert.equal(createdJob.kind, "categories");
  assert.equal(createdJob.status, "pending");
  assert.equal(createdJob.totalItems, 65);
  assert.equal(createdJob.processedItems, 0);
  assert.equal(createdJob.remainingItems, 65);

  const { accessToken } = await h.completeOAuthFlow({ jar: ownerJar, clientName: "Claude Desktop" });

  // Batch 1: review_queue(limit=20) -> 20 items + 65 remaining
  const q1 = await h.mcpTool(accessToken, "review_queue", {
    kind: "categories",
    job_id: createdJob.id,
    limit: 20,
  });
  assert.equal(q1.status, 200);
  assert.equal(q1.result?.isError, undefined);
  assert.equal(q1.structured.source, "job");
  assert.equal(q1.structured.total_items, 65);
  assert.equal(q1.structured.total_remaining, 65);
  assert.equal(q1.structured.processed_items, 0);
  assert.equal(q1.structured.return_url, `${ORIGIN}/#/review`);
  const batch1 = q1.structured.batch as Array<{ payee: string; entries?: unknown }>;
  assert.equal(batch1.length, 20);
  assert.equal(batch1[0].entries, undefined, "Internal entry IDs must stay omitted from LLM batch payload");

  // Verify invalid category rejection before valid batch write
  const invalidCat = await h.mcpTool(accessToken, "apply_categories", {
    job_id: createdJob.id,
    reason: "Reject nonexistent category",
    items: [{ payee: batch1[0].payee, category: "NonExistentCategoryXYZ" }],
  });
  assert.equal(invalidCat.result?.isError, true);

  // Apply Batch 1
  const apply1 = await h.mcpTool(accessToken, "apply_categories", {
    job_id: createdJob.id,
    reason: "Batch 1 categorization for top 20 uncategorized payees",
    items: batch1.map((item, idx) => ({
      payee: item.payee,
      category: "Groceries",
      confidence: "high",
      web_search_used: idx === 0,
      note: idx === 0 ? "Verified local grocer" : undefined,
    })),
  });
  assert.equal(apply1.status, 200);
  assert.equal(apply1.result?.isError, undefined);
  assert.equal(apply1.structured.status, "in_progress");
  assert.equal(apply1.structured.entries_updated, 20);
  assert.equal(apply1.structured.processed_items, 20);
  assert.equal(apply1.structured.total_items, 65);
  assert.equal(apply1.structured.remaining_items, 45);
  assert.equal(apply1.structured.undo_supported, true);
  assert.equal(apply1.structured.return_url, `${ORIGIN}/#/review`);
  const batch1SuggestedAt = apply1.structured.suggested_at as number;
  assert.ok(typeof batch1SuggestedAt === "number" && batch1SuggestedAt > 0);

  // Check D1 job state after batch 1
  const jobAfter1 = await (await h.req(`/api/ai/jobs/${createdJob.id}`, { jar: ownerJar })).json<AiJobRecord>();
  assert.equal(jobAfter1.status, "in_progress");
  assert.equal(jobAfter1.processedItems, 20);
  assert.equal(jobAfter1.remainingItems, 45);

  // Batch 2: review_queue(limit=20) -> next 20 disjoint payees + 45 remaining
  const q2 = await h.mcpTool(accessToken, "review_queue", {
    kind: "categories",
    job_id: createdJob.id,
    limit: 20,
  });
  assert.equal(q2.status, 200);
  assert.equal(q2.structured.total_remaining, 45);
  assert.equal(q2.structured.processed_items, 20);
  const batch2 = q2.structured.batch as Array<{ payee: string }>;
  assert.equal(batch2.length, 20);
  const batch1Names = new Set(batch1.map((b) => b.payee));
  assert.ok(
    batch2.every((b) => !batch1Names.has(b.payee)),
    "Second batch must not repeat already-categorized payees",
  );

  // Apply Batch 2
  const apply2 = await h.mcpTool(accessToken, "apply_categories", {
    job_id: createdJob.id,
    reason: "Batch 2 categorization for next 20 payees",
    items: batch2.map((item) => ({ payee: item.payee, category: "Dining", confidence: "medium" })),
  });
  assert.equal(apply2.status, 200);
  assert.equal(apply2.result?.isError, undefined);
  assert.equal(apply2.structured.status, "in_progress");
  assert.equal(apply2.structured.entries_updated, 20);
  assert.equal(apply2.structured.processed_items, 40);
  assert.equal(apply2.structured.remaining_items, 25);

  // Verify real Banker book + ledger reflect all 40 MCP-applied categories
  const bookAfter2 = await (await h.req("/api/book", { jar: ownerJar })).json<Book>();
  const ledgerAfter2 = makeLedger(bookAfter2);
  assert.equal(ledgerAfter2.rows.filter((r) => r.category === "Groceries" && r.suggested).length, 20);
  assert.equal(ledgerAfter2.rows.filter((r) => r.category === "Dining" && r.suggested).length, 20);
  assert.equal(ledgerAfter2.rows.filter((r) => r.category === "Uncategorised").length, 25);

  // Revert Batch 1 cleanly via Banker's real POST /api/undo-categories endpoint
  const batch1LabelIds = bookAfter2.changes
    .filter((c) => c.type === "label" && c.suggested && c.suggestedAt === batch1SuggestedAt)
    .map((c) => c.id);
  assert.equal(batch1LabelIds.length, 20);

  const undoRes = await h.req("/api/undo-categories", {
    jar: ownerJar,
    json: { suggestedAt: batch1SuggestedAt, ids: batch1LabelIds },
  });
  assert.equal(undoRes.status, 200);
  assert.deepEqual(await undoRes.json(), { removed: 20 });

  const bookAfterUndo = await (await h.req("/api/book", { jar: ownerJar })).json<Book>();
  const ledgerAfterUndo = makeLedger(bookAfterUndo);
  assert.equal(ledgerAfterUndo.rows.filter((r) => r.category === "Groceries").length, 0);
  assert.equal(ledgerAfterUndo.rows.filter((r) => r.category === "Dining" && r.suggested).length, 20);
  assert.equal(ledgerAfterUndo.rows.filter((r) => r.category === "Uncategorised").length, 45);
});

await test("columns and recurring MCP round-trips validate inputs, update jobs/book, and log all calls with reasons in /api/agent-activity", async (t) => {
  const h = await createWorkerHarness(t);
  const { jar: ownerJar } = await h.registerAndSignIn({
    email: "roundtrip-owner@example.org",
    name: "Roundtrip Owner",
    password: "roundtrip-owner-password-1234",
  });
  const { accessToken } = await h.completeOAuthFlow({ jar: ownerJar, clientName: "Antigravity" });

  // --- 1. First-seen columns round-trip ---
  const headers = ["Buchungsdatum", "Valuta", "Buchungstext", "Belastung", "Gutschrift", "Saldo"];
  const sampleRows = [
    ["15.03.2026", "15.03.2026", "Migros Zurich", "45.20", "", "1200.00"],
    ["18.03.2026", "18.03.2026", "Salary ACME", "", "5000.00", "6200.00"],
  ];
  const colJobRes = await h.req("/api/ai/jobs", {
    jar: ownerJar,
    json: {
      kind: "columns",
      returnPath: "/#/files",
      payload: {
        fileName: "helvetia-export.csv",
        headers,
        sampleRows,
        delimiterHint: ";",
      },
    },
  });
  assert.equal(colJobRes.status, 201);
  const colJob = await colJobRes.json<AiJobRecord>();
  assert.equal(colJob.status, "pending");
  assert.equal(colJob.totalItems, 1);

  const colQueue = await h.mcpTool(accessToken, "review_queue", {
    kind: "columns",
    job_id: colJob.id,
  });
  assert.equal(colQueue.status, 200);
  assert.equal(colQueue.result?.isError, undefined);
  assert.equal(colQueue.structured.source, "job");
  const colBatch = colQueue.structured.batch as Array<{ fileName: string; headers: string[]; sampleRows: string[][] }>;
  assert.equal(colBatch.length, 1);
  assert.equal(colBatch[0].fileName, "helvetia-export.csv");
  assert.deepEqual(colBatch[0].headers, headers);

  // Header validation must reject bogus column names before mutating job
  const invalidLayout = await h.mcpTool(accessToken, "save_layout", {
    job_id: colJob.id,
    reason: "Invalid test mapping",
    mapping: { date: "NotARealHeader", description: "Buchungstext", debit: "Belastung", credit: "Gutschrift" },
  });
  assert.equal(invalidLayout.result?.isError, true);
  assert.match(String(invalidLayout.structured.error), /NotARealHeader/);

  // Valid column mapping completes job and returns return_url + "All done"
  const colReason = "Mapped Helvetia Bank CSV booking date, text, split debit/credit, and balance";
  const savedLayout = await h.mcpTool(accessToken, "save_layout", {
    job_id: colJob.id,
    reason: colReason,
    delimiter: ";",
    date_format: "DD.MM.YYYY",
    mapping: {
      date: "Buchungsdatum",
      description: "Buchungstext",
      debit: "Belastung",
      credit: "Gutschrift",
      balance: "Saldo",
    },
  });
  assert.equal(savedLayout.status, 200);
  assert.equal(savedLayout.result?.isError, undefined);
  assert.equal(savedLayout.structured.saved, true);
  assert.equal(savedLayout.structured.status, "completed");
  assert.equal(savedLayout.structured.date_order, "dmy");
  assert.equal(savedLayout.structured.return_url, `${ORIGIN}/#/files`);
  assert.match(String(savedLayout.structured.message), /All done/);
  assert.deepEqual(savedLayout.structured.mapping, {
    date: "Buchungsdatum",
    description: "Buchungstext",
    debit: "Belastung",
    credit: "Gutschrift",
    balance: "Saldo",
  });

  // GET /api/ai/jobs/:id reflects completed status and stored mapping result
  const completedColJob = await (
    await h.req(`/api/ai/jobs/${colJob.id}`, { jar: ownerJar })
  ).json<AiJobRecord>();
  assert.equal(completedColJob.status, "completed");
  assert.equal(completedColJob.processedItems, 1);
  assert.equal(completedColJob.remainingItems, 0);
  const colResult = completedColJob.result as {
    mapping: Record<string, string>;
    columnMapping: Record<string, number>;
    dateOrder: string;
  };
  assert.deepEqual(colResult.mapping, {
    date: "Buchungsdatum",
    description: "Buchungstext",
    debit: "Belastung",
    credit: "Gutschrift",
    balance: "Saldo",
  });
  assert.equal(colResult.columnMapping.Date, 0);
  assert.equal(colResult.columnMapping.Description, 2);
  assert.equal(colResult.columnMapping.Debit, 3);
  assert.equal(colResult.columnMapping.Credit, 4);
  assert.equal(colResult.columnMapping.Balance, 5);
  assert.equal(colResult.dateOrder, "dmy");

  // --- 2. Recurring round-trip ---
  assert.equal(
    (
      await h.req("/api/import", {
        jar: ownerJar,
        json: {
          filename: "recurring-2026.csv",
          statement: {
            account: "UBS Checking",
            kind: "bank",
            currency: "CHF",
            entries: [
              { date: "2026-01-05", cents: -6900, description: "Swisscom Fiber", flow: "expense", category: "Utilities" },
              { date: "2026-02-05", cents: -6900, description: "Swisscom Fiber", flow: "expense", category: "Utilities" },
              { date: "2026-03-05", cents: -6900, description: "Swisscom Fiber", flow: "expense", category: "Utilities" },
              { date: "2026-01-12", cents: -1450, description: "Coop Pronto", flow: "expense", category: "Groceries" },
              { date: "2026-02-09", cents: -2890, description: "Coop Pronto", flow: "expense", category: "Groceries" },
              { date: "2026-03-02", cents: -910, description: "Coop Pronto", flow: "expense", category: "Groceries" },
              { date: "2026-03-19", cents: -3140, description: "Coop Pronto", flow: "expense", category: "Groceries" },
            ],
          },
        },
      })
    ).status,
    200,
  );

  const recJobRes = await h.req("/api/ai/jobs", {
    jar: ownerJar,
    json: { kind: "recurring", returnPath: "/#/plan" },
  });
  assert.equal(recJobRes.status, 201);
  const recJob = await recJobRes.json<AiJobRecord>();
  assert.equal(recJob.kind, "recurring");
  assert.equal(recJob.totalItems, 2);

  const recQueue = await h.mcpTool(accessToken, "review_queue", {
    kind: "recurring",
    job_id: recJob.id,
  });
  assert.equal(recQueue.status, 200);
  const recBatch = recQueue.structured.batch as Array<{ payee: string; isFixedAmount?: boolean }>;
  assert.equal(recBatch.length, 2);
  assert.equal(recBatch.find((i) => i.payee === "Swisscom Fiber")?.isFixedAmount, true);
  assert.equal(recBatch.find((i) => i.payee === "Coop Pronto")?.isFixedAmount, false);

  const recReason = "Track monthly Swisscom ISP bill and ignore variable Coop Pronto grocery decoy";
  const savedRec = await h.mcpTool(accessToken, "save_recurring", {
    job_id: recJob.id,
    reason: recReason,
    items: [
      { payee: "Swisscom Fiber", action: "track", cadence: "monthly", typical_amount: 69, currency: "CHF" },
      { payee: "Coop Pronto", action: "ignore" },
    ],
  });
  assert.equal(savedRec.status, 200);
  assert.equal(savedRec.result?.isError, undefined);
  assert.equal(savedRec.structured.status, "completed");
  assert.equal(savedRec.structured.tracked_count, 1);
  assert.equal(savedRec.structured.ignored_count, 1);
  assert.equal(savedRec.structured.return_url, `${ORIGIN}/#/plan`);
  assert.match(String(savedRec.structured.message), /All done/);

  const bookAfterRec = await (await h.req("/api/book", { jar: ownerJar })).json<Book>();
  const savedPlan = bookAfterRec.changes.find((c) => c.type === "plan" && c.name === "Swisscom Fiber");
  const savedDismiss = bookAfterRec.changes.find((c) => c.type === "dismiss");
  assert.ok(savedPlan && savedPlan.type === "plan" && savedPlan.cents === -6900 && savedPlan.frequency === "monthly");
  assert.ok(savedDismiss, "Ignored decoy must persist a dismiss decision");

  // GET /api/ai/jobs lists completed jobs
  const jobsList = await (await h.req("/api/ai/jobs", { jar: ownerJar })).json<AiJobRecord[]>();
  assert.ok(jobsList.some((j) => j.id === colJob.id && j.status === "completed"));
  assert.ok(jobsList.some((j) => j.id === recJob.id && j.status === "completed"));

  // --- 3. GET /api/agent-activity logs all calls with reason ---
  const activityRes = await h.req("/api/agent-activity", { jar: ownerJar });
  assert.equal(activityRes.status, 200);
  const activity = await activityRes.json<AgentActivityItem[]>();
  const layoutEntry = activity.find((a) => a.tool === "save_layout");
  const recurringEntry = activity.find((a) => a.tool === "save_recurring");
  const queueEntries = activity.filter((a) => a.tool === "review_queue");
  assert.equal(layoutEntry?.reason, colReason);
  assert.equal(layoutEntry?.mutated, true);
  assert.equal(layoutEntry?.clientName, "Antigravity");
  assert.equal(recurringEntry?.reason, recReason);
  assert.equal(recurringEntry?.mutated, true);
  assert.ok(recurringEntry?.undoRef);
  assert.equal(queueEntries.length, 2);
  assert.ok(queueEntries.every((e) => e.mutated === false && e.reason.length > 0));
});

await test("live household RBAC revocation immediately blocks a removed member's still-valid OAuth token on /mcp with 403", async (t) => {
  const h = await createWorkerHarness(t);
  const { jar: ownerJar } = await h.registerAndSignIn({
    email: "rbac-owner@example.org",
    name: "RBAC Owner",
    password: "rbac-owner-password-1234",
  });

  // Owner invites member
  const inviteRes = await h.req("/api/members", {
    jar: ownerJar,
    json: { intent: "invite", email: "rbac-member@example.org" },
  });
  assert.equal(inviteRes.status, 200);
  const { code } = await inviteRes.json<{ code: string }>();

  // Member registers, signs in, and authorizes their own OAuth client
  const { jar: memberJar, user: memberUser } = await h.registerAndSignIn({
    email: "rbac-member@example.org",
    name: "RBAC Member",
    password: "rbac-member-password-1234",
    code,
  });
  const memberOAuth = await h.completeOAuthFlow({
    jar: memberJar,
    clientName: "Grok CLI",
    redirectUri: "https://grok.com/oauth/callback",
  });
  const ownerOAuth = await h.completeOAuthFlow({
    jar: ownerJar,
    clientName: "Claude Desktop",
    redirectUri: "https://claude.ai/api/mcp/auth_callback",
  });

  // Before removal, member's OAuth token works on /mcp
  const beforeRevoke = await h.mcpTool(memberOAuth.accessToken, "banker_open");
  assert.equal(beforeRevoke.status, 200);
  assert.equal(beforeRevoke.structured.role, "member");

  // Owner removes member from household (WITHOUT revoking their OAuth grant in KV!)
  const removeRes = await h.req("/api/members", {
    jar: ownerJar,
    json: { intent: "remove", id: memberUser.id },
  });
  assert.equal(removeRes.status, 200);

  // Immediately after removal, member's still-valid OAuth token returns 403 "Membership revoked"
  const afterRevoke = await h.mcpRpc(memberOAuth.accessToken, "tools/call", {
    name: "banker_open",
    arguments: {},
  });
  assert.equal(afterRevoke.status, 403);
  assert.equal(afterRevoke.rpc?.error?.code, -32001);
  assert.equal(afterRevoke.rpc?.error?.message, "Membership revoked");

  // Owner's OAuth token remains unaffected
  const ownerCheck = await h.mcpTool(ownerOAuth.accessToken, "banker_open");
  assert.equal(ownerCheck.status, 200);
  assert.equal(ownerCheck.structured.role, "owner");
});

await test("interactive MCP App write tools: inline category edits, manual-label protection, undo_categories, layout re-save, and recurring swaps", async (t) => {
  const h = await createWorkerHarness(t);
  const { jar: ownerJar } = await h.registerAndSignIn({
    email: "apps-owner@example.org",
    name: "Apps Owner",
    password: "apps-owner-password-1234",
  });
  const { accessToken } = await h.completeOAuthFlow({
    jar: ownerJar,
    clientName: "Claude Desktop",
  });

  // --- 1. apply_categories enriched payload, inline edit upsert, manual-label protection, and undo_categories ---
  assert.equal(
    (
      await h.req("/api/import", {
        jar: ownerJar,
        json: {
          filename: "inline-cat-2026.csv",
          statement: {
            account: "Swisscard",
            kind: "card",
            currency: "CHF",
            entries: [
              { date: "2026-03-02", cents: -4200, description: "Migros Inline", flow: "expense", category: "Uncategorised" },
              { date: "2026-03-04", cents: -3100, description: "Migros Inline", flow: "expense", category: "Uncategorised" },
              { date: "2026-03-06", cents: -5500, description: "SBB Inline", flow: "expense", category: "Uncategorised" },
              { date: "2026-03-08", cents: -2900, description: "Later Manual Payee", flow: "expense", category: "Uncategorised" },
              { date: "2026-03-10", cents: -8800, description: "Batch Two Payee", flow: "expense", category: "Uncategorised" },
              { date: "2026-03-12", cents: -1950, description: "Pre Manual Payee", flow: "expense", category: "Uncategorised" },
            ],
          },
        },
      })
    ).status,
    200,
  );

  // Place a manual (non-suggested) label on "Pre Manual Payee" BEFORE job creation
  const initialBook = await (await h.req("/api/book", { jar: ownerJar })).json<Book>();
  const initialLedger = makeLedger(initialBook);
  const preManualEntry = initialLedger.rows.find((r) => r.description === "Pre Manual Payee");
  const laterManualEntry = initialLedger.rows.find((r) => r.description === "Later Manual Payee");
  assert.ok(preManualEntry && laterManualEntry);

  assert.equal(
    (
      await h.req("/api/change", {
        jar: ownerJar,
        json: { type: "label", flow: "expense", id: preManualEntry.id, category: "Shopping" },
      })
    ).status,
    200,
  );

  // Create categories ai_job (4 remaining uncategorized payees)
  const catJobRes = await h.req("/api/ai/jobs", {
    jar: ownerJar,
    json: { kind: "categories", returnPath: "/#/review" },
  });
  assert.equal(catJobRes.status, 201);
  const catJob = await catJobRes.json<AiJobRecord>();
  assert.equal(catJob.totalItems, 4);

  // Manually label "Later Manual Payee" AFTER job creation so fast-path SQL ON CONFLICT protection is tested too
  assert.equal(
    (
      await h.req("/api/change", {
        jar: ownerJar,
        json: { type: "label", flow: "expense", id: laterManualEntry.id, category: "Health" },
      })
    ).status,
    200,
  );

  // Apply Batch 1 (2 uncategorized payees + 1 now-manually-labeled payee in job fast-path)
  const applyBatch1 = await h.mcpTool(accessToken, "apply_categories", {
    job_id: catJob.id,
    reason: "Initial batch 1 classification for inline review",
    items: [
      { payee: "Migros Inline", category: "Groceries", confidence: "high", web_search_used: true, note: "Swiss grocer" },
      { payee: "SBB Inline", category: "Transport", confidence: "high" },
      { payee: "Later Manual Payee", category: "Dining", confidence: "medium" },
    ],
  });
  assert.equal(applyBatch1.status, 200);
  assert.equal(applyBatch1.result?.isError, undefined);
  assert.equal(applyBatch1.structured.undo_available, true);
  assert.equal(applyBatch1.structured.processed_items, 3);
  assert.equal(applyBatch1.structured.remaining_items, 1);
  // Only the 3 uncategorized entries (2 Migros + 1 SBB) should be written; Later Manual Payee must NOT be overwritten
  assert.equal(applyBatch1.structured.entries_updated, 3);
  const batch1SuggestedAt = applyBatch1.structured.suggested_at as number;
  assert.ok(typeof batch1SuggestedAt === "number" && batch1SuggestedAt > 0);

  const appliedItems1 = applyBatch1.structured.applied_items as Array<{
    payee: string;
    category: string;
    web_search_used: boolean;
    count: number;
    total_chf?: string;
    note?: string;
  }>;
  assert.ok(Array.isArray(appliedItems1) && appliedItems1.length === 3);
  const migrosApplied = appliedItems1.find((i) => i.payee === "Migros Inline");
  assert.equal(migrosApplied?.category, "Groceries");
  assert.equal(migrosApplied?.web_search_used, true);
  assert.equal(migrosApplied?.count, 2);
  assert.equal(migrosApplied?.total_chf, "CHF 73.00");
  assert.equal(migrosApplied?.note, "Swiss grocer");

  const availableCats = applyBatch1.structured.available_categories as string[];
  assert.ok(Array.isArray(availableCats) && availableCats.includes("Groceries") && availableCats.includes("Dining"));

  // Confirm manual labels remained untouched after fast-path batch 1
  const bookAfterBatch1 = await (await h.req("/api/book", { jar: ownerJar })).json<Book>();
  const ledgerAfterBatch1 = makeLedger(bookAfterBatch1);
  const preRow1 = ledgerAfterBatch1.rows.find((r) => r.id === preManualEntry.id);
  const laterRow1 = ledgerAfterBatch1.rows.find((r) => r.id === laterManualEntry.id);
  assert.equal(preRow1?.category, "Shopping");
  assert.ok(!preRow1?.suggested);
  assert.equal(laterRow1?.category, "Health");
  assert.ok(!laterRow1?.suggested);

  // Small pause so any mistakenly newly minted timestamp would differ from batch1SuggestedAt
  await new Promise((r) => setTimeout(r, 15));

  // Inline edit upsert: change "Migros Inline" from Groceries -> Dining via apply_categories
  const inlineEdit = await h.mcpTool(accessToken, "apply_categories", {
    job_id: catJob.id,
    reason: "User edited category inline in MCP App",
    items: [{ payee: "Migros Inline", category: "Dining", web_search_used: true, note: "Swiss grocer" }],
  });
  assert.equal(inlineEdit.status, 200);
  assert.equal(inlineEdit.result?.isError, undefined);
  assert.equal(
    inlineEdit.structured.suggested_at,
    batch1SuggestedAt,
    "Inline edit upsert must preserve original batch suggested_at",
  );
  assert.equal(
    inlineEdit.structured.processed_items,
    3,
    "Inline edit must NOT inflate processed_items",
  );
  assert.equal(inlineEdit.structured.remaining_items, 1);
  assert.equal(inlineEdit.structured.entries_updated, 2);

  // Attempt to inline-edit a manually labeled payee -> must be rejected and NOT overwrite manual label
  const editManualAttempt = await h.mcpTool(accessToken, "apply_categories", {
    job_id: catJob.id,
    reason: "Attempt to overwrite manual label inline",
    items: [{ payee: "Pre Manual Payee", category: "Dining" }],
  });
  assert.equal(editManualAttempt.result?.isError, true);

  const bookAfterInlineEdit = await (await h.req("/api/book", { jar: ownerJar })).json<Book>();
  const ledgerAfterInlineEdit = makeLedger(bookAfterInlineEdit);
  const migrosRows = ledgerAfterInlineEdit.rows.filter((r) => r.description === "Migros Inline");
  assert.equal(migrosRows.length, 2);
  assert.ok(migrosRows.every((r) => r.category === "Dining" && r.suggested === true));
  const migrosLabels = bookAfterInlineEdit.changes.filter(
    (c) => c.type === "label" && migrosRows.some((r) => r.id === c.id),
  );
  assert.equal(migrosLabels.length, 2);
  assert.ok(
    migrosLabels.every((c) => c.type === "label" && c.suggested && c.suggestedAt === batch1SuggestedAt),
    "Updated inline labels must retain batch1SuggestedAt in D1",
  );
  assert.equal(ledgerAfterInlineEdit.rows.find((r) => r.id === preManualEntry.id)?.category, "Shopping");

  // Apply Batch 2 ("Batch Two Payee" -> Utilities) so we have two distinct MCP batches
  await new Promise((r) => setTimeout(r, 15));
  const applyBatch2 = await h.mcpTool(accessToken, "apply_categories", {
    job_id: catJob.id,
    reason: "Batch 2 categorization",
    items: [{ payee: "Batch Two Payee", category: "Utilities", confidence: "high" }],
  });
  assert.equal(applyBatch2.status, 200);
  assert.equal(applyBatch2.result?.isError, undefined);
  assert.equal(applyBatch2.structured.status, "completed");
  const batch2SuggestedAt = applyBatch2.structured.suggested_at as number;
  assert.ok(batch2SuggestedAt > batch1SuggestedAt);

  // Undo Batch 1 explicitly via undo_categories(suggested_at=batch1SuggestedAt):
  // reverts both inline-edited Migros (2 rows) + SBB (1 row), leaves manual labels & Batch 2 untouched!
  const undoReason1 = "Undo batch 1 from review-categories widget";
  const undo1 = await h.mcpTool(accessToken, "undo_categories", {
    suggested_at: batch1SuggestedAt,
    job_id: catJob.id,
    reason: undoReason1,
  });
  assert.equal(undo1.status, 200);
  assert.equal(undo1.result?.isError, undefined);
  assert.equal(undo1.structured.undone, true);
  assert.equal(undo1.structured.removed, 3);
  assert.equal(undo1.structured.suggested_at, batch1SuggestedAt);

  const bookAfterUndo1 = await (await h.req("/api/book", { jar: ownerJar })).json<Book>();
  const ledgerAfterUndo1 = makeLedger(bookAfterUndo1);
  assert.ok(
    ledgerAfterUndo1.rows
      .filter((r) => r.description === "Migros Inline" || r.description === "SBB Inline")
      .every((r) => r.category === "Uncategorised"),
    "All Batch 1 entries (including inline-edited Migros) must revert to Uncategorised",
  );
  assert.equal(ledgerAfterUndo1.rows.find((r) => r.description === "Batch Two Payee")?.category, "Utilities");
  assert.equal(ledgerAfterUndo1.rows.find((r) => r.id === preManualEntry.id)?.category, "Shopping");
  assert.equal(ledgerAfterUndo1.rows.find((r) => r.id === laterManualEntry.id)?.category, "Health");

  // Undo latest remaining MCP batch via undo_categories WITHOUT suggested_at (job is completed -> falls back to MAX(suggestedAt))
  const undoReason2 = "Undo latest MCP batch automatically";
  const undo2 = await h.mcpTool(accessToken, "undo_categories", { reason: undoReason2 });
  assert.equal(undo2.status, 200);
  assert.equal(undo2.result?.isError, undefined);
  assert.equal(undo2.structured.undone, true);
  assert.equal(undo2.structured.removed, 1);
  assert.equal(undo2.structured.suggested_at, batch2SuggestedAt);

  const bookAfterUndo2 = await (await h.req("/api/book", { jar: ownerJar })).json<Book>();
  const ledgerAfterUndo2 = makeLedger(bookAfterUndo2);
  assert.equal(ledgerAfterUndo2.rows.find((r) => r.description === "Batch Two Payee")?.category, "Uncategorised");
  assert.equal(ledgerAfterUndo2.rows.find((r) => r.id === preManualEntry.id)?.category, "Shopping");
  assert.equal(ledgerAfterUndo2.rows.find((r) => r.id === laterManualEntry.id)?.category, "Health");

  // --- 2. save_layout enriched payload + inline update re-save cleanly ---
  const headers = ["Buchungsdatum", "Valuta", "Buchungstext", "Belastung", "Gutschrift", "Saldo"];
  const sampleRows = [
    ["15.03.2026", "15.03.2026", "Migros Zurich", "45.20", "", "1200.00"],
    ["18.03.2026", "18.03.2026", "Salary ACME", "", "5000.00", "6200.00"],
  ];
  const colJobRes = await h.req("/api/ai/jobs", {
    jar: ownerJar,
    json: {
      kind: "columns",
      returnPath: "/#/files",
      payload: { fileName: "helvetia-inline.csv", headers, sampleRows, delimiterHint: ";" },
    },
  });
  assert.equal(colJobRes.status, 201);
  const colJob = await colJobRes.json<AiJobRecord>();

  const firstLayout = await h.mcpTool(accessToken, "save_layout", {
    job_id: colJob.id,
    reason: "Initial Helvetia CSV layout",
    delimiter: ";",
    date_format: "DD.MM.YYYY",
    mapping: {
      date: "Buchungsdatum",
      description: "Buchungstext",
      debit: "Belastung",
      credit: "Gutschrift",
      balance: "Saldo",
    },
  });
  assert.equal(firstLayout.status, 200);
  assert.equal(firstLayout.result?.isError, undefined);
  assert.deepEqual(firstLayout.structured.headers, headers);
  assert.deepEqual(firstLayout.structured.sample_rows, sampleRows);
  assert.deepEqual(firstLayout.structured.available_roles, [
    "skip",
    "date",
    "description",
    "amount",
    "debit",
    "credit",
    "currency",
    "balance",
  ]);
  assert.equal(firstLayout.structured.delimiter, ";");
  assert.equal(firstLayout.structured.date_format, "DD.MM.YYYY");

  // Inline update re-saving the already-completed layout job with new column + date format + delimiter
  const updatedLayout = await h.mcpTool(accessToken, "save_layout", {
    job_id: colJob.id,
    reason: "User updated column mapping inline in MCP App",
    delimiter: ",",
    date_format: "YYYY-MM-DD",
    mapping: {
      date: "Valuta",
      description: "Buchungstext",
      debit: "Belastung",
      credit: "Gutschrift",
      balance: "Saldo",
    },
  });
  assert.equal(updatedLayout.status, 200);
  assert.equal(updatedLayout.result?.isError, undefined);
  assert.equal(updatedLayout.structured.saved, true);
  assert.equal(updatedLayout.structured.status, "completed");
  assert.equal(updatedLayout.structured.processed_items, 1);
  assert.equal(updatedLayout.structured.remaining_items, 0);
  assert.equal(updatedLayout.structured.delimiter, ",");
  assert.equal(updatedLayout.structured.date_format, "YYYY-MM-DD");
  assert.equal(updatedLayout.structured.date_order, "ymd");
  assert.deepEqual(updatedLayout.structured.mapping, {
    date: "Valuta",
    description: "Buchungstext",
    debit: "Belastung",
    credit: "Gutschrift",
    balance: "Saldo",
  });
  const colJobAfterUpdate = await (await h.req(`/api/ai/jobs/${colJob.id}`, { jar: ownerJar })).json<AiJobRecord>();
  assert.equal(colJobAfterUpdate.status, "completed");
  assert.equal(colJobAfterUpdate.processedItems, 1);
  const colJobResult = colJobAfterUpdate.result as { columnMapping: Record<string, number>; dateOrder: string };
  assert.equal(colJobResult.columnMapping.Date, 1);
  assert.equal(colJobResult.dateOrder, "ymd");

  // --- 3. save_recurring enriched payload + inline track <-> ignore swaps without duplicate decisions ---
  assert.equal(
    (
      await h.req("/api/import", {
        jar: ownerJar,
        json: {
          filename: "inline-rec-2026.csv",
          statement: {
            account: "UBS Checking",
            kind: "bank",
            currency: "CHF",
            entries: [
              { date: "2026-01-05", cents: -6900, description: "Swisscom Fiber", flow: "expense", category: "Utilities" },
              { date: "2026-02-05", cents: -6900, description: "Swisscom Fiber", flow: "expense", category: "Utilities" },
              { date: "2026-03-05", cents: -6900, description: "Swisscom Fiber", flow: "expense", category: "Utilities" },
              { date: "2026-01-12", cents: -1450, description: "Coop Pronto", flow: "expense", category: "Groceries" },
              { date: "2026-02-09", cents: -2890, description: "Coop Pronto", flow: "expense", category: "Groceries" },
              { date: "2026-03-19", cents: -3140, description: "Coop Pronto", flow: "expense", category: "Groceries" },
              { date: "2026-01-25", cents: 500000, description: "ACME Payroll", flow: "income", category: "Salary" },
              { date: "2026-02-25", cents: 500000, description: "ACME Payroll", flow: "income", category: "Salary" },
              { date: "2026-03-25", cents: 500000, description: "ACME Payroll", flow: "income", category: "Salary" },
            ],
          },
        },
      })
    ).status,
    200,
  );

  const recJobRes = await h.req("/api/ai/jobs", {
    jar: ownerJar,
    json: { kind: "recurring", returnPath: "/#/plan" },
  });
  assert.equal(recJobRes.status, 201);
  const recJob = await recJobRes.json<AiJobRecord>();
  assert.equal(recJob.totalItems, 3);

  const recInitial = await h.mcpTool(accessToken, "save_recurring", {
    job_id: recJob.id,
    reason: "Initial recurring classification",
    items: [
      {
        payee: "Swisscom Fiber",
        action: "track",
        cadence: "monthly",
        typical_amount: 69,
        currency: "CHF",
        category: "Utilities",
        note: "Fixed ISP fiber bill",
      },
      {
        payee: "Coop Pronto",
        action: "ignore",
        note: "Variable convenience store",
      },
      {
        payee: "ACME Payroll",
        action: "track",
        cadence: "monthly",
        typical_amount: 5000,
        currency: "CHF",
        category: "Salary",
      },
    ],
  });
  assert.equal(recInitial.status, 200);
  assert.equal(recInitial.result?.isError, undefined);
  const recItems = recInitial.structured.items as Array<{
    payee: string;
    action: string;
    cadence?: string;
    typical_amount?: number;
    currency?: string;
    category?: string;
    note?: string;
  }>;
  assert.equal(recItems.length, 3);
  const swisscomItem = recItems.find((i) => i.payee === "Swisscom Fiber");
  const coopItem = recItems.find((i) => i.payee === "Coop Pronto");
  assert.deepEqual(swisscomItem, {
    payee: "Swisscom Fiber",
    action: "track",
    cadence: "monthly",
    typical_amount: 69,
    currency: "CHF",
    category: "Utilities",
    note: "Fixed ISP fiber bill",
  });
  assert.equal(coopItem?.action, "ignore");
  assert.equal(coopItem?.typical_amount, 31.4);
  assert.equal(coopItem?.currency, "CHF");
  assert.equal(coopItem?.category, "Groceries");
  assert.equal(coopItem?.note, "Variable convenience store");

  const bookRec1 = await (await h.req("/api/book", { jar: ownerJar })).json<Book>();
  const plans1 = bookRec1.changes.filter((c) => c.type === "plan");
  const dismisses1 = bookRec1.changes.filter((c) => c.type === "dismiss");
  assert.equal(plans1.length, 2);
  assert.equal(dismisses1.length, 1);
  const swisscomPlan1 = plans1.find((c) => c.type === "plan" && c.name === "Swisscom Fiber");
  const payrollPlan1 = plans1.find((c) => c.type === "plan" && c.name === "ACME Payroll");
  assert.ok(swisscomPlan1 && payrollPlan1 && payrollPlan1.type === "plan" && payrollPlan1.cents === 500000);

  // Swap track <-> ignore inline: Swisscom -> ignore, Coop Pronto -> track (weekly), ACME Payroll -> ignore
  const recSwap = await h.mcpTool(accessToken, "save_recurring", {
    job_id: recJob.id,
    reason: "User updated recurring bills inline in MCP App",
    items: [
      { payee: "Swisscom Fiber", action: "ignore", currency: "CHF", typical_amount: 69, note: "Fixed ISP fiber bill" },
      {
        payee: "Coop Pronto",
        action: "track",
        cadence: "weekly",
        typical_amount: 31.4,
        currency: "CHF",
        category: "Groceries",
        note: "Variable convenience store",
      },
      { payee: "ACME Payroll", action: "ignore", currency: "CHF", typical_amount: 5000 },
    ],
  });
  assert.equal(recSwap.status, 200);
  assert.equal(recSwap.result?.isError, undefined);
  assert.equal(recSwap.structured.processed_items, 3);
  assert.equal(recSwap.structured.remaining_items, 0);

  const bookRec2 = await (await h.req("/api/book", { jar: ownerJar })).json<Book>();
  const plans2 = bookRec2.changes.filter((c) => c.type === "plan");
  const dismisses2 = bookRec2.changes.filter((c) => c.type === "dismiss");
  assert.equal(plans2.length, 1, "Swapping track<->ignore must leave exactly 1 plan decision (no duplicates)");
  assert.equal(dismisses2.length, 2, "Swapping track<->ignore must leave exactly 2 dismiss decisions (no duplicates)");
  assert.equal(plans2[0].type === "plan" && plans2[0].name, "Coop Pronto");
  assert.equal(plans2[0].type === "plan" && plans2[0].frequency, "weekly");
  assert.equal(plans2[0].type === "plan" && plans2[0].cents, -3140);
  assert.ok(dismisses2.some((d) => d.id === swisscomPlan1.id), "Dismiss decision must reuse prior Swisscom decisionId");
  assert.ok(dismisses2.some((d) => d.id === payrollPlan1.id), "Dismiss decision must reuse prior ACME Payroll decisionId");
  assert.equal(plans2[0].id, dismisses1[0].id, "Plan decision must reuse prior Coop Pronto decisionId");

  // Swap back once more to confirm repeated toggles remain duplicate-free AND preserve positive income sign
  const recSwapBack = await h.mcpTool(accessToken, "save_recurring", {
    job_id: recJob.id,
    reason: "User reverted recurring toggle inline in MCP App",
    items: [
      { payee: "Swisscom Fiber", action: "track", cadence: "quarterly", typical_amount: 69, currency: "CHF" },
      { payee: "Coop Pronto", action: "ignore", currency: "CHF" },
      { payee: "ACME Payroll", action: "track", cadence: "monthly", typical_amount: 5000, currency: "CHF" },
    ],
  });
  assert.equal(recSwapBack.status, 200);
  assert.equal(recSwapBack.result?.isError, undefined);
  const bookRec3 = await (await h.req("/api/book", { jar: ownerJar })).json<Book>();
  const plans3 = bookRec3.changes.filter((c) => c.type === "plan");
  assert.equal(plans3.length, 2);
  assert.equal(bookRec3.changes.filter((c) => c.type === "dismiss").length, 1);
  const finalSwisscom = plans3.find((c) => c.type === "plan" && c.name === "Swisscom Fiber");
  const finalPayroll = plans3.find((c) => c.type === "plan" && c.name === "ACME Payroll");
  assert.ok(finalSwisscom && finalSwisscom.type === "plan" && finalSwisscom.frequency === "quarterly" && finalSwisscom.cents === -6900);
  assert.ok(finalPayroll && finalPayroll.type === "plan" && finalPayroll.cents === 500000, "Income recurring schedule must keep positive cents across inline toggles");

  // --- 4. Verify undo_categories and inline edits logged to /api/agent-activity ---
  const activity = await (await h.req("/api/agent-activity", { jar: ownerJar })).json<AgentActivityItem[]>();
  const undoLogs = activity.filter((a) => a.tool === "undo_categories");
  assert.equal(undoLogs.length, 2, "Both undo_categories calls must be logged to agent_activity");
  assert.ok(undoLogs.some((a) => a.reason === undoReason1 && a.mutated === true));
  assert.ok(undoLogs.some((a) => a.reason === undoReason2 && a.mutated === true));
});
