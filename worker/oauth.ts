import {
  AuthorizationError,
  CimdFetchError,
  OAuthProvider,
  authorizationErrorRedirect,
} from "@cloudflare/workers-oauth-provider";
import type { AuthRequest, ConsentDescription, GrantSummary } from "@cloudflare/workers-oauth-provider";
import { z } from "zod";
import { fail, readBody } from "./env.ts";
import type { Env, Role } from "./env.ts";
import { handleMcpRequest } from "./mcp.ts";
import type { McpAuthProps } from "./mcp.ts";

export const SUPPORTED_SCOPES = ["banker:read", "banker:write"] as const;
const CONSENT_TTL_SECONDS = 600;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export type AiProvider = "claude" | "chatgpt" | "agy" | "muse" | "grok" | "other";

export type AuthorizedUser = {
  id: string;
  name: string;
  email: string;
  role: Role | null;
  verified: boolean;
};

type StoredConsent = {
  userId: string;
  bindingHash: string;
  oauthReq: AuthRequest;
  clientName: string;
  clientDomain?: string;
};

const providerCache = new Map<string, OAuthProvider<Env>>();

export function isOAuthEligibleOrigin(url: URL): boolean {
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
}

export function getOAuthProvider(
  origin: string,
  defaultHandler: ExportedHandler<Env>,
  ensureSchema: (db: D1Database) => Promise<void>,
): OAuthProvider<Env> {
  const canonicalOrigin = origin.toLowerCase().replace(/\/+$/, "");
  const existing = providerCache.get(canonicalOrigin);
  if (existing) return existing;
  const provider = new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: {
      async fetch(request, env, ctx) {
        await ensureSchema(env.DB);
        return handleMcpRequest(request, env, ctx as unknown as { props: McpAuthProps });
      },
    },
    defaultHandler,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: [...SUPPORTED_SCOPES],
    clientIdMetadataDocumentEnabled: true,
    allowPrivateUseRedirectUris: true,
    resourceMetadata: {
      resource: `${canonicalOrigin}/mcp`,
      resource_name: "Anarchist Banker",
    },
  });
  providerCache.set(canonicalOrigin, provider);
  return provider;
}

function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function randomHex(bytes = 24): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function consentCookieName(secure: boolean): string {
  return secure ? "__Host-banker-oauth-consent" : "banker-oauth-consent";
}

function buildConsentCookie(name: string, value: string, secure: boolean, maxAge: number): string {
  return [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    ...(secure ? ["Secure"] : []),
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ].join("; ");
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

// Route-specific HTML headers for /authorize: strong isolation while intentionally
// omitting `form-action 'self'` so 302 redirects to cross-origin OAuth callbacks succeed.
function htmlResponse(html: string, status = 200, extraHeaders?: Headers): Response {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  );
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-Content-Type-Options", "nosniff");
  // Use `same-origin` so Chromium sends the true `Origin` header on same-origin
  // POST /authorize form submits while still stripping `Referer` on cross-origin redirects.
  headers.set("Referrer-Policy", "same-origin");
  headers.set("Cache-Control", "private, no-store");
  return new Response(html, { status, headers });
}

function renderErrorPage(title: string, message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — Anarchist Banker</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #f6f4ef; color: #18181b; font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif; }
    .card { width: 100%; max-width: 460px; background: #fff; border: 1px solid #fecaca; border-radius: 16px; padding: 28px; box-shadow: 0 12px 32px rgba(24,24,27,0.06); }
    h1 { margin: 0 0 10px; font-size: 20px; color: #b91c1c; letter-spacing: -0.02em; }
    p { margin: 0; font-size: 14px; color: #52525b; line-height: 1.55; }
    a { display: inline-block; margin-top: 18px; font-size: 14px; font-weight: 600; color: #18181b; text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a href="/">Return to Anarchist Banker</a>
  </main>
</body>
</html>`;
}

function renderConsentPage(params: {
  nonce: string;
  desc: ConsentDescription;
  scopes: string[];
  user: AuthorizedUser;
  origin: string;
}): string {
  const { desc, scopes, user } = params;
  const scopePills = scopes.map((s) => `<span class="pill">${escapeHtml(s)}</span>`).join("");
  const verifiedBadge = desc.clientDomain
    ? `Verified domain · ${escapeHtml(desc.clientDomain)}`
    : "Dynamically registered OAuth 2.1 client";
  const loopbackWarning = desc.redirectIsLoopback
    ? `<div class="warn"><strong>Local application redirect:</strong> This client redirects to <code>${escapeHtml(desc.redirectHost)}</code> on your device. Approve only if you initiated this connection locally (for example, CLI or desktop agent).</div>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize ${escapeHtml(desc.clientName)} — Anarchist Banker</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: #f6f4ef;
      color: #18181b;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
    }
    .card {
      width: 100%;
      max-width: 472px;
      background: #ffffff;
      border: 1px solid #e4e0d8;
      border-radius: 16px;
      padding: 28px;
      box-shadow: 0 12px 32px rgba(24, 24, 27, 0.06);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 600;
      color: #065f46;
      background: #ecfdf5;
      border: 1px solid #a7f3d0;
      border-radius: 999px;
      padding: 4px 10px;
      margin-bottom: 14px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 22px;
      line-height: 1.25;
      letter-spacing: -0.02em;
    }
    p.sub {
      margin: 0 0 18px;
      color: #52525b;
      font-size: 14px;
      line-height: 1.5;
    }
    .warn {
      background: #fffbeb;
      border: 1px solid #fde68a;
      color: #92400e;
      border-radius: 10px;
      padding: 12px 14px;
      font-size: 13px;
      line-height: 1.45;
      margin-bottom: 16px;
    }
    .meta {
      background: #faf9f6;
      border: 1px solid #ebe7df;
      border-radius: 12px;
      padding: 14px 16px;
      margin-bottom: 20px;
      font-size: 13px;
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      padding: 7px 0;
      border-bottom: 1px solid #efece6;
    }
    .row:last-child { border-bottom: 0; }
    .label { color: #71717a; flex-shrink: 0; }
    .val {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      color: #18181b;
      text-align: right;
      word-break: break-all;
    }
    .pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      justify-content: flex-end;
    }
    .pill {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      background: #f4f4f5;
      border: 1px solid #e4e4e7;
      border-radius: 6px;
      padding: 2px 7px;
    }
    .actions {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    button {
      width: 100%;
      border: 0;
      border-radius: 10px;
      padding: 12px 16px;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
    }
    .approve {
      background: #18181b;
      color: #ffffff;
    }
    .approve:hover { opacity: 0.92; }
    .deny {
      background: transparent;
      color: #52525b;
      border: 1px solid #d4d4d8;
    }
    .deny:hover { background: #f4f4f5; }
    .foot {
      margin-top: 16px;
      font-size: 12px;
      color: #71717a;
      text-align: center;
      line-height: 1.45;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">${verifiedBadge}</div>
    <h1>Connect ${escapeHtml(desc.clientName)}</h1>
    <p class="sub">
      Allow this AI client to inspect your household ledger, answer questions, and write confirmed category, layout, or recurring bill updates (with full undo &amp; audit trail) to <strong>Anarchist Banker</strong>.
    </p>
    ${loopbackWarning}
    <div class="meta">
      <div class="row">
        <span class="label">Account</span>
        <span class="val">${escapeHtml(user.email)} (${escapeHtml(user.role ?? "member")})</span>
      </div>
      <div class="row">
        <span class="label">Client</span>
        <span class="val">${escapeHtml(desc.clientName)}</span>
      </div>
      <div class="row">
        <span class="label">Redirect</span>
        <span class="val">${escapeHtml(desc.redirectHost)}</span>
      </div>
      <div class="row">
        <span class="label">Scopes</span>
        <span class="pills">${scopePills}</span>
      </div>
    </div>
    <form method="POST" action="/authorize" class="actions">
      <input type="hidden" name="nonce" value="${escapeHtml(params.nonce)}" />
      <button type="submit" name="decision" value="approve" class="approve" autofocus>
        Approve connection
      </button>
      <button type="submit" name="decision" value="deny" class="deny">
        Deny
      </button>
    </form>
    <p class="foot">Revoke anytime from Anarchist Banker → Settings → AI.<br />${escapeHtml(params.origin)}/mcp</p>
  </main>
</body>
</html>`;
}

export async function handleAuthorize(
  request: Request,
  env: Env,
  user: AuthorizedUser | null,
): Promise<Response> {
  const url = new URL(request.url);
  const oauth = env.OAUTH_PROVIDER;
  const kv = env.OAUTH_KV;
  if (!oauth || !kv) {
    return htmlResponse(
      renderErrorPage(
        "OAuth unavailable",
        "OAUTH_KV is not configured on this Worker deployment. Bind OAUTH_KV to enable MCP connections.",
      ),
      503,
    );
  }

  const secure = url.protocol === "https:";
  const cookieName = consentCookieName(secure);

  if (request.method === "GET") {
    if (!user || !user.verified || !user.role) {
      const next = encodeURIComponent(url.pathname + url.search);
      return Response.redirect(`${url.origin}/#login?next=${next}`, 302);
    }

    let oauthReq: AuthRequest;
    let desc: ConsentDescription;
    try {
      oauthReq = await oauth.parseAuthRequest(request);
      desc = await oauth.describeConsent(oauthReq);
    } catch (error) {
      if (error instanceof AuthorizationError) {
        if (error.redirectTo) return Response.redirect(error.redirectTo, 302);
        return htmlResponse(renderErrorPage("Invalid authorization request", error.description), 400);
      }
      if (error instanceof CimdFetchError) {
        return htmlResponse(
          renderErrorPage("Could not verify AI client", "The client metadata document could not be loaded."),
          400,
        );
      }
      const message = error instanceof Error ? error.message : "Could not parse authorization request.";
      return htmlResponse(renderErrorPage("Invalid authorization request", message), 400);
    }

    const nonce = randomHex(24);
    const binding = randomHex(24);
    const bindingHash = await sha256Hex(binding);
    const record: StoredConsent = {
      userId: user.id,
      bindingHash,
      oauthReq,
      clientName: desc.clientName,
      clientDomain: desc.clientDomain,
    };
    await kv.put(`consent:${nonce}`, JSON.stringify(record), { expirationTtl: CONSENT_TTL_SECONDS });

    const requestedSupported = oauthReq.scope.filter((s) =>
      (SUPPORTED_SCOPES as readonly string[]).includes(s),
    );
    const displayScopes = requestedSupported.length > 0 ? requestedSupported : [...SUPPORTED_SCOPES];

    const headers = new Headers();
    headers.append("Set-Cookie", buildConsentCookie(cookieName, binding, secure, CONSENT_TTL_SECONDS));
    return htmlResponse(
      renderConsentPage({ nonce, desc, scopes: displayScopes, user, origin: url.origin }),
      200,
      headers,
    );
  }

  if (request.method === "POST") {
    if (
      request.headers.get("sec-fetch-site") === "cross-site" ||
      (request.headers.get("origin") && request.headers.get("origin") !== url.origin)
    ) {
      return htmlResponse(renderErrorPage("Invalid origin", "Authorization must be submitted from this page."), 403);
    }
    if (!user || !user.verified || !user.role) {
      return htmlResponse(
        renderErrorPage("Sign in required", "Your session expired. Sign in to Anarchist Banker and try again."),
        401,
      );
    }

    let form: URLSearchParams;
    try {
      form = new URLSearchParams(await request.text());
    } catch {
      return htmlResponse(renderErrorPage("Invalid submission", "Could not read your decision."), 400);
    }

    const nonce = form.get("nonce") ?? "";
    const decision = form.get("decision") ?? "deny";
    const binding = readCookie(request, cookieName);
    const clearHeaders = new Headers({
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "Set-Cookie": buildConsentCookie(cookieName, "", secure, 0),
    });

    if (!nonce || !binding) {
      return htmlResponse(
        renderErrorPage(
          "Authorization session expired",
          "Please start the connection flow again from your AI client.",
        ),
        400,
        clearHeaders,
      );
    }

    const raw = await kv.get(`consent:${nonce}`);
    await kv.delete(`consent:${nonce}`);
    if (!raw) {
      return htmlResponse(
        renderErrorPage(
          "Authorization session expired",
          "This approval link expired or was already used. Start again from your AI client.",
        ),
        400,
        clearHeaders,
      );
    }

    let record: StoredConsent;
    try {
      record = JSON.parse(raw) as StoredConsent;
    } catch {
      return htmlResponse(renderErrorPage("Invalid authorization state", "Please try connecting again."), 400, clearHeaders);
    }

    const expectedHash = await sha256Hex(binding);
    if (record.userId !== user.id || !timingSafeEqualStrings(record.bindingHash, expectedHash)) {
      return htmlResponse(
        renderErrorPage(
          "Session mismatch",
          "This authorization was started in a different browser session. Please try again.",
        ),
        403,
        clearHeaders,
      );
    }

    if (decision !== "approve") {
      const redirectTo = authorizationErrorRedirect(
        record.oauthReq,
        "access_denied",
        "User denied authorization",
      );
      clearHeaders.set("Location", redirectTo);
      return new Response(null, { status: 302, headers: clearHeaders });
    }

    const requestedSupported = record.oauthReq.scope.filter((s) =>
      (SUPPORTED_SCOPES as readonly string[]).includes(s),
    );
    const grantedScope = requestedSupported.length > 0 ? requestedSupported : [...SUPPORTED_SCOPES];

    const { redirectTo } = await oauth.completeAuthorization({
      request: record.oauthReq,
      userId: user.id,
      metadata: {
        clientName: record.clientName,
        clientDomain: record.clientDomain,
        createdAt: Date.now(),
      },
      scope: grantedScope,
      props: {
        userId: user.id,
        clientId: record.oauthReq.clientId,
        clientName: record.clientName,
        scope: grantedScope.join(" "),
      } satisfies McpAuthProps,
    });

    clearHeaders.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: clearHeaders });
  }

  return fail("Method not allowed.", 405);
}

export function inferProvider(
  clientName: string,
  clientId: string,
  redirectUri?: string,
): AiProvider {
  const haystack = `${clientName} ${clientId} ${redirectUri ?? ""}`.toLowerCase();
  if (haystack.includes("claude") || haystack.includes("anthropic")) return "claude";
  if (haystack.includes("chatgpt") || haystack.includes("openai")) return "chatgpt";
  if (haystack.includes("antigravity") || /\bagy\b/.test(haystack) || haystack.includes("gemini")) return "agy";
  if (haystack.includes("muse") || haystack.includes("meta.ai")) return "muse";
  if (haystack.includes("grok") || haystack.includes("x.ai") || /\bxai\b/.test(haystack)) return "grok";
  return "other";
}

function grantDisplayName(grant: GrantSummary): string {
  const meta = grant.metadata as { clientName?: unknown; clientDomain?: unknown } | null | undefined;
  if (meta && typeof meta.clientName === "string" && meta.clientName.trim()) {
    return meta.clientName.trim();
  }
  try {
    const parsed = new URL(grant.clientId);
    if (parsed.hostname) return parsed.hostname;
  } catch {
    // not a URL clientId
  }
  return grant.clientId;
}

export async function handleListConnections(env: Env, userId: string, origin: string): Promise<Response> {
  const mcpUrl = `${origin}/mcp`;
  const startMdUrl = `${origin}/START.md`;
  const oauth = env.OAUTH_PROVIDER;
  if (!oauth) {
    return Response.json({ connections: [], mcpUrl, startMdUrl });
  }

  const grants: GrantSummary[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 3; page++) {
    const result = await oauth.listUserGrants(userId, { limit: 100, cursor });
    grants.push(...result.items);
    if (!result.cursor) break;
    cursor = result.cursor;
  }

  const connections = grants
    .map((grant) => {
      const clientName = grantDisplayName(grant);
      const createdAt = grant.createdAt > 1e12 ? grant.createdAt : grant.createdAt * 1000;
      return {
        grantId: grant.id,
        clientId: grant.clientId,
        clientName,
        scope: grant.scope,
        createdAt,
        provider: inferProvider(clientName, grant.clientId, grant.redirectUri),
      };
    })
    .sort((a, b) => b.createdAt - a.createdAt);

  return Response.json({ connections, mcpUrl, startMdUrl });
}

export async function handleRevokeConnection(
  request: Request,
  env: Env,
  userId: string,
): Promise<Response> {
  const { grantId } = z.object({ grantId: z.string().min(1).max(200) }).parse(await readBody(request));
  const oauth = env.OAUTH_PROVIDER;
  if (!oauth) return fail("OAuth provider is not configured.", 503);
  await oauth.revokeGrant(grantId, userId);
  return Response.json({ ok: true });
}
