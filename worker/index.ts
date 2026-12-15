import { ibkr, syncIbkr } from "./ibkr.ts";
import { catalog, choices } from "./catalog.ts";
import { aiSettings, usage, userModels } from "./ai-settings.ts";
import { firecrawl, searchMode } from "./firecrawl.ts";
import { review } from "./review.ts";
import { ask } from "./ask.ts";
import { chats } from "./chats.ts";
import { views } from "./views.ts";
import { restore } from "./restore.ts";
import { importRates, quotes } from "./rates.ts";
import { z } from "zod";
import schema from "./schema.sql";
import {
  accept,
  authAction,
  authFor,
  deletePasskey,
  identity,
  listPasskeys,
  members,
  passkeyLoginOptions,
  passkeyLoginVerify,
  passkeyRegisterOptions,
  passkeyRegisterVerify,
  register,
} from "./auth.ts";
import { fail, InputError, readBody } from "./env.ts";
import type { Env } from "./env.ts";
import {
  generateVaultKey,
  getSessionSecret,
  getVaultMode,
  getVaultStatus,
  hasEnvVaultSecret,
  setVaultMode,
  VaultLockedError,
} from "./secrets.ts";
import { loadBook, updateBook } from "./store.ts";
import {
  getOAuthProvider,
  handleAuthorize,
  handleListConnections,
  handleRevokeConnection,
  isOAuthEligibleOrigin,
} from "./oauth.ts";
import { handleStartMd, handleWellKnownMcp } from "./start-md.ts";
import {
  handleAgentActivity,
  handleCreateAiJob,
  handleGetAiJob,
  handleListAiJobs,
} from "./ai-jobs.ts";

const REQUIRED_TABLES = [
  "merchant_cache",
  "passkey",
  "vault_config",
  "ai_job",
  "agent_activity",
] as const;

const initializedDbs = new WeakSet<D1Database>();

export async function ensureSchema(db: D1Database) {
  if (initializedDbs.has(db)) return;
  const placeholders = REQUIRED_TABLES.map(() => "?").join(",");
  const row = await db
    .prepare(`SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN (${placeholders})`)
    .bind(...REQUIRED_TABLES)
    .first<{ count: number }>();
  if ((row?.count ?? 0) < REQUIRED_TABLES.length) {
    await db.batch(
      schema
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => db.prepare(s)),
    );
  }
  initializedDbs.add(db);
}

const vaultUpdate = z.object({
  mode: z.enum(["kv", "env", "user"]).optional(),
  generateKey: z.boolean().optional(),
});

async function handleApi(request: Request, env: Env, pathname: string, origin: string) {
  if (!["GET", "POST", "DELETE"].includes(request.method)) return fail("Method unavailable.", 405);
  const post = request.method === "POST";
  const del = request.method === "DELETE";
  if ((post || del || request.headers.has("origin")) && request.headers.get("origin") !== origin)
    return fail("Invalid origin.", 403);
  if (request.headers.get("sec-fetch-site") === "cross-site") return fail("Invalid request.", 403);

  const db = env.DB;
  await ensureSchema(db);
  const sessionSecret = await getSessionSecret(env);
  const auth = authFor(env, origin, sessionSecret);

  if (post && pathname === "/api/register") return register(request, env, auth);
  if (post && pathname.startsWith("/api/auth/"))
    return authAction(request, db, auth, pathname.slice("/api/auth".length));
  if (post && pathname === "/api/passkey/login/options") return passkeyLoginOptions(request, env);
  if (post && pathname === "/api/passkey/login/verify")
    return passkeyLoginVerify(request, env, auth, sessionSecret);

  const user = await identity(auth, db, request.headers);
  if (!post && !del && pathname === "/api/session") {
    const hasOwner = Boolean(await db.prepare("SELECT 1 FROM member WHERE role='owner'").first());
    const vaultMode = await getVaultMode(db, env);
    return Response.json({
      user,
      setup: !user && !hasOwner,
      setupCodeRequired: Boolean(env.SETUP_CODE?.trim()),
      vaultMode,
      hasEnvVaultSecret: hasEnvVaultSecret(env),
      ai: user?.verified && user.role ? await userModels(db, user.id) : null,
      firecrawl: user?.verified && user.role ? await searchMode(db, user.id) : null,
    });
  }

  if (!user?.verified) return fail("Sign in to continue.", 401);
  if (post && pathname === "/api/accept") return accept(request, db, user);
  if (!user.role) return fail("An active household invitation is required.", 403);

  // Passkey management
  if (!post && !del && pathname === "/api/passkey") return listPasskeys(db, user.id);
  if (post && pathname === "/api/passkey/register/options") return passkeyRegisterOptions(request, env, user);
  if (post && pathname === "/api/passkey/register/verify") return passkeyRegisterVerify(request, env, user);
  if (del && pathname.startsWith("/api/passkey/")) {
    const id = decodeURIComponent(pathname.slice("/api/passkey/".length));
    return deletePasskey(db, user.id, id);
  }

  // Vault key mode management
  if (!post && !del && pathname === "/api/vault") {
    return Response.json(await getVaultStatus(env, db, request));
  }
  if (post && pathname === "/api/vault") {
    if (user.role !== "owner") return fail("Only the household owner can manage vault encryption.", 403);
    const input = vaultUpdate.parse(await readBody(request));
    if (input.mode) await setVaultMode(db, input.mode);
    const status = await getVaultStatus(env, db, request);
    return Response.json({
      ...status,
      ...(input.generateKey ? { suggestedKey: generateVaultKey() } : {}),
    });
  }

  // OAuth 2.1 AI connections
  if (!post && !del && pathname === "/api/ai/connections") return handleListConnections(env, user.id, origin);
  if (post && pathname === "/api/ai/connections/revoke") return handleRevokeConnection(request, env, user.id);

  // Smart Hack AI Jobs & Agent Activity
  if (post && pathname === "/api/ai/jobs") return handleCreateAiJob(request, env, user.id);
  if (!post && !del && pathname === "/api/ai/jobs") return handleListAiJobs(env, user.id);
  if (!post && !del && pathname.startsWith("/api/ai/jobs/")) {
    const jobId = decodeURIComponent(pathname.slice("/api/ai/jobs/".length));
    return handleGetAiJob(env, user.id, jobId);
  }
  if (!post && !del && pathname === "/api/agent-activity") return handleAgentActivity(env, user.id);

  // Existing Banker household routes
  if (pathname === "/api/chats") return chats(request, env, user.id);
  if (pathname === "/api/views") return views(request, db, user.id);
  if (pathname === "/api/ibkr") return ibkr(request, env, user.role);
  if (pathname === "/api/members") return members(request, db, { ...user, role: user.role });
  if (!post && !del && pathname === "/api/book") return Response.json(await loadBook(db));
  if (post && pathname === "/api/rates") return importRates(request, db);
  if (!post && !del && pathname === "/api/quotes") return quotes();
  if (post && pathname === "/api/restore") return restore(request, db, user.role);
  if (!post && !del && pathname === "/api/ai/models") return Response.json(choices(await catalog()));
  if (post && pathname === "/api/ai") return aiSettings(request, env, user.id);
  if (post && pathname === "/api/firecrawl") return firecrawl(request, env, user.id);
  if (!post && !del && pathname === "/api/ai/usage") return usage(db, user.id, request);
  if (post && pathname === "/api/ai/review") return review(request, env, user.id);
  if (post && pathname === "/api/ask") return ask(request, env, user.id);
  if (post) return updateBook(request, db, pathname, user.role);
  return fail("Unknown endpoint.", 404);
}

async function handleDefault(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const { pathname, origin } = url;

  if (pathname === "/START.md") {
    if (request.method !== "GET" && request.method !== "HEAD") return fail("Method unavailable.", 405);
    return handleStartMd(origin);
  }

  if (pathname === "/.well-known/mcp") {
    if (request.method !== "GET" && request.method !== "HEAD") return fail("Method unavailable.", 405);
    return handleWellKnownMcp(origin);
  }

  if (pathname === "/authorize") {
    await ensureSchema(env.DB);
    const sessionSecret = await getSessionSecret(env);
    const auth = authFor(env, origin, sessionSecret);
    const user = await identity(auth, env.DB, request.headers);
    return handleAuthorize(request, env, user);
  }

  if (pathname.startsWith("/api/")) {
    let result: Response;
    try {
      result = await handleApi(request, env, pathname, origin);
    } catch (error) {
      if (error instanceof VaultLockedError) {
        result = Response.json({ error: "vault_locked", message: error.message }, { status: 423 });
      } else if (error instanceof z.ZodError) {
        result = fail("Check the input. " + error.issues[0]?.message);
      } else if (error instanceof InputError) {
        result = fail(error.message);
      } else {
        console.error("Request failed", error instanceof Error ? error.name : "Unknown error");
        result = fail("Could not complete this request. Please try again.", 500);
      }
    }
    result.headers.set("Cache-Control", "private, no-store");
    result.headers.set("X-Content-Type-Options", "nosniff");
    result.headers.set("Referrer-Policy", "no-referrer");
    return result;
  }

  if (env.ASSETS) {
    return env.ASSETS.fetch(request);
  }
  return fail("Not found.", 404);
}

const defaultHandler: ExportedHandler<Env> = {
  fetch(request: Request, env: Env) {
    return handleDefault(request, env);
  },
};

export default {
  async scheduled(_event: ScheduledController, env: Env) {
    await ensureSchema(env.DB);
    await syncIbkr(env);
  },
  async fetch(request: Request, env: Env, ctx?: ExecutionContext) {
    const url = new URL(request.url);
    const execCtx =
      ctx ??
      ({
        waitUntil() {},
        passThroughOnException() {},
      } as unknown as ExecutionContext);
    if (env.OAUTH_KV && isOAuthEligibleOrigin(url)) {
      const provider = getOAuthProvider(url.origin, defaultHandler, ensureSchema);
      return provider.fetch(request, env, execCtx);
    }
    return handleDefault(request, env);
  },
} satisfies ExportedHandler<Env>;
