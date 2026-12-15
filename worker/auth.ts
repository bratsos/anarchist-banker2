import { betterAuth } from "better-auth";
import { makeSignature, verifyPassword as verifyLegacyPassword } from "better-auth/crypto";
import { twoFactor } from "better-auth/plugins/two-factor";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransport,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { z } from "zod";
import { digest } from "../core/ledger.ts";
import { fail, InputError, readBody } from "./env.ts";
import type { Env, Member, Role } from "./env.ts";
import { setVaultMode } from "./secrets.ts";

const utf8 = new TextEncoder();
const PBKDF2_PREFIX = "pbkdf2";
const PBKDF2_ITERATIONS = 100_000;
const CHALLENGE_TTL_SECONDS = 300;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(input: string): Uint8Array<ArrayBuffer> {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function hashPasswordPbkdf2(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const material = await crypto.subtle.importKey("raw", utf8.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    material,
    256,
  );
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${toBase64Url(salt)}$${toBase64Url(new Uint8Array(bits))}`;
}

export async function verifyPasswordPbkdf2({
  hash,
  password,
}: {
  hash: string;
  password: string;
}): Promise<boolean> {
  if (!hash.startsWith(`${PBKDF2_PREFIX}$`)) {
    return verifyLegacyPassword({ hash, password });
  }
  const parts = hash.split("$");
  if (parts.length !== 4) return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 1_000_000) return false;
  try {
    const salt = fromBase64Url(parts[2]);
    const expected = fromBase64Url(parts[3]);
    const material = await crypto.subtle.importKey("raw", utf8.encode(password), "PBKDF2", false, [
      "deriveBits",
    ]);
    const derived = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
        material,
        expected.length * 8,
      ),
    );
    return constantTimeEqual(derived, expected);
  } catch {
    return false;
  }
}

const email = z
  .email()
  .max(254)
  .transform((v) => v.toLowerCase());
const signup = z.object({
  email,
  name: z.string().trim().min(1).max(60),
  password: z.string().min(12).max(128),
  code: z.string().max(256).optional().default(""),
  vaultMode: z.enum(["kv", "env", "user"]).optional(),
});

export function authFor(env: Env, origin: string, secret?: string) {
  const sessionSecret = secret ?? env.BETTER_AUTH_SECRET ?? "";
  return betterAuth({
    appName: "Anarchist Banker",
    database: env.DB,
    baseURL: origin,
    secret: sessionSecret,
    trustedOrigins: [origin],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      autoSignIn: false,
      password: {
        hash: hashPasswordPbkdf2,
        verify: verifyPasswordPbkdf2,
      },
    },
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      useSecureCookies: origin.startsWith("https:"),
    },
    session: { expiresIn: 7 * 86400, updateAge: 86400 },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 90,
      customRules: { "/sign-in/email": { window: 60, max: 10 }, "/two-factor/*": { window: 60, max: 15 } },
    },
    plugins: [twoFactor({ issuer: "Anarchist Banker", backupCodeOptions: { storeBackupCodes: "encrypted" } })],
    logger: { disabled: true },
  });
}
export type Auth = ReturnType<typeof authFor>;

export async function identity(auth: Auth, db: D1Database, headers: Headers) {
  const session = await auth.api.getSession({ headers });
  if (!session) return null;
  const { user } = session;
  const row = await db
    .prepare(
      `SELECT
    EXISTS(SELECT 1 FROM confirmed WHERE sessionId=?) AS verified,
    (SELECT role FROM member WHERE userId=?) AS role,
    EXISTS(SELECT 1 FROM passkey WHERE userId=?) AS hasPasskey`,
    )
    .bind(session.session.id, user.id, user.id)
    .first<{ verified: number; role: Role | null; hasPasskey: number }>();
  const enrolled = !!user.twoFactorEnabled;
  // TOTP 2FA is optional: users without TOTP enabled are verified immediately;
  // users with TOTP enabled require either TOTP confirmation or a Passkey session (which records confirmed).
  const verified = !enrolled || !!row?.verified;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: row?.role ?? null,
    enrolled,
    verified,
    hasPasskey: !!row?.hasPasskey,
  };
}

// There is one household per deployment. First visitor claims owner atomically when SETUP_CODE is omitted;
// subsequent registrations always require a valid owner-issued invitation.
export async function register(request: Request, env: Env, auth: Auth) {
  const parsed = signup.safeParse(await readBody(request));
  if (!parsed.success)
    return fail("Enter your name, email, and a password of at least 12 characters.");
  const { code, vaultMode, ...details } = parsed.data;
  const db = env.DB;
  const hasOwner = Boolean(await db.prepare("SELECT 1 FROM member WHERE role='owner'").first());
  const setupCode = env.SETUP_CODE?.trim() ?? "";

  let isOwnerClaim = false;
  let inviteDigest = "";

  if (!hasOwner) {
    if (setupCode) {
      if (!code || digest(code) !== digest(setupCode)) {
        return fail("This invitation or setup code is invalid or expired.", 403);
      }
    }
    isOwnerClaim = true;
  } else {
    if (code.length < 20) {
      return fail("This invitation or setup code is invalid or expired.", 403);
    }
    inviteDigest = digest(code);
    const invitation = await db
      .prepare("SELECT 1 FROM invitation WHERE email=? AND digest=? AND expires>?")
      .bind(details.email, inviteDigest, Date.now())
      .first();
    if (!invitation) return fail("This invitation or setup code is invalid or expired.", 403);
  }

  const account = await auth.api.signUpEmail({ body: details, headers: request.headers }).catch(() => null);
  if (!account) return fail("Could not register. If you already have a login, sign in first.");

  if (isOwnerClaim) {
    const saved = await db
      .prepare("INSERT OR IGNORE INTO member SELECT id,'owner' FROM user WHERE id=? AND email=?")
      .bind(account.user.id, details.email)
      .run();
    if (!saved.meta.changes) {
      await db
        .prepare("DELETE FROM user WHERE id=? AND NOT EXISTS (SELECT 1 FROM member WHERE userId=?)")
        .bind(account.user.id, account.user.id)
        .run();
      return fail("This household already has an owner. Sign in or ask the owner for an invitation.", 409);
    }
    if (vaultMode) {
      await setVaultMode(db, vaultMode);
    }
    return Response.json({ ok: true });
  }

  const saved = await redeem(db, account.user.id, details.email, inviteDigest);
  return saved.meta.changes
    ? Response.json({ ok: true })
    : fail("This login already exists or the invitation has expired. Sign in and reopen the link.", 409);
}

async function redeem(db: D1Database, userId: string, address: string, hash: string) {
  const [saved] = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO member SELECT u.id,'member' FROM user u JOIN invitation i ON i.email=u.email
      WHERE u.id=? AND i.email=? AND i.digest=? AND i.expires>?`,
      )
      .bind(userId, address, hash, Date.now()),
    db
      .prepare("DELETE FROM invitation WHERE email=? AND digest=? AND EXISTS(SELECT 1 FROM member WHERE userId=?)")
      .bind(address, hash, userId),
  ]);
  return saved;
}

// The plugin rotates the enrollment session. Authorize only the session returned by
// successful verification. A separate password-only session can never inherit that access.
export async function authAction(request: Request, db: D1Database, auth: Auth, path: string) {
  const verify = path === "/two-factor/verify-totp" || path === "/two-factor/verify-backup-code";
  if (
    !verify &&
    !["/sign-in/email", "/sign-out", "/two-factor/enable", "/two-factor/disable"].includes(path)
  )
    return fail("Unavailable.", 404);
  const input = z.record(z.string(), z.unknown()).parse(await readBody(request));
  if (path === "/two-factor/enable") {
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session || session.user.twoFactorEnabled) return fail("Authenticator setup unavailable.", 403);
  }
  if (path === "/two-factor/disable") {
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session || !session.user.twoFactorEnabled) return fail("Authenticator is not enabled.", 403);
  }
  if (verify) input.trustDevice = false;
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  const result = await auth.handler(
    new Request(request.url, { method: "POST", headers, body: JSON.stringify(input) }),
  );
  if (!result.ok) {
    if (result.status === 429) return fail("Too many attempts. Wait a minute and try again.", 429);
    return fail(
      verify
        ? "Code not accepted. Check your authenticator or use a recovery code."
        : path === "/sign-in/email"
          ? "Email or password incorrect."
          : "Check your password and try again.",
      result.status,
    );
  }
  const output = await result
    .json<{ twoFactorRedirect?: boolean; totpURI?: string; backupCodes?: string[]; status?: boolean }>()
    .catch(() => ({ twoFactorRedirect: undefined, totpURI: undefined, backupCodes: undefined }));
  const response = Response.json({
    ok: true,
    twoFactorRedirect: output.twoFactorRedirect,
    totpURI: output.totpURI,
    backupCodes: output.backupCodes,
  });
  const cookies = result.headers.getSetCookie();
  for (const value of cookies) response.headers.append("set-cookie", value);
  if (verify) {
    const cookie = cookies
      .map((v) => v.split(";")[0])
      .filter((v) => v && !v.endsWith("="))
      .join("; ");
    const session = await auth.api.getSession({ headers: cookie ? new Headers({ cookie }) : request.headers });
    if (!session?.user.twoFactorEnabled) return fail("Please sign in again to finish verification.", 401);
    await db.prepare("INSERT OR IGNORE INTO confirmed VALUES (?)").bind(session.session.id).run();
  }
  return response;
}

// --- WebAuthn Passkeys ---

const memoryChallenges = new Map<string, { value: string; expiresAt: number }>();

async function storeChallenge(env: Env, key: string, value: string) {
  if (env.OAUTH_KV) {
    await env.OAUTH_KV.put(key, value, { expirationTtl: CHALLENGE_TTL_SECONDS });
    return;
  }
  const now = Date.now();
  for (const [k, entry] of memoryChallenges) {
    if (entry.expiresAt <= now) memoryChallenges.delete(k);
  }
  memoryChallenges.set(key, { value, expiresAt: now + CHALLENGE_TTL_SECONDS * 1000 });
}

async function consumeChallenge(env: Env, key: string): Promise<string | null> {
  if (env.OAUTH_KV) {
    const value = await env.OAUTH_KV.get(key);
    if (value !== null) await env.OAUTH_KV.delete(key);
    return value;
  }
  const entry = memoryChallenges.get(key);
  memoryChallenges.delete(key);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  return entry.value;
}

function parseTransports(raw: string | null): AuthenticatorTransport[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((t): t is AuthenticatorTransport => typeof t === "string");
    }
  } catch {
    // ignore malformed transports
  }
  return undefined;
}

type PasskeyRow = {
  id: string;
  userId: string;
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string | null;
  name: string | null;
  createdAt: number;
};

export async function listPasskeys(db: D1Database, userId: string) {
  const { results } = await db
    .prepare("SELECT id, name, createdAt, transports FROM passkey WHERE userId=? ORDER BY createdAt DESC")
    .bind(userId)
    .all<Pick<PasskeyRow, "id" | "name" | "createdAt" | "transports">>();
  return Response.json({
    passkeys: results.map((row) => ({
      id: row.id,
      name: row.name,
      createdAt: row.createdAt,
      transports: parseTransports(row.transports) ?? null,
    })),
  });
}

export async function deletePasskey(db: D1Database, userId: string, id: string) {
  if (!id || id.length > 128) return fail("Invalid passkey ID.", 400);
  const result = await db
    .prepare("DELETE FROM passkey WHERE id=? AND userId=?")
    .bind(id, userId)
    .run();
  if (!result.meta.changes) return fail("Passkey not found.", 404);
  return Response.json({ ok: true });
}

export async function passkeyRegisterOptions(
  request: Request,
  env: Env,
  user: { id: string; email: string; name: string },
) {
  const url = new URL(request.url);
  const existing = await env.DB.prepare("SELECT credentialId, transports FROM passkey WHERE userId=?")
    .bind(user.id)
    .all<{ credentialId: string; transports: string | null }>();
  const options = await generateRegistrationOptions({
    rpName: "Anarchist Banker",
    rpID: url.hostname,
    userName: user.email,
    userDisplayName: user.name,
    userID: utf8.encode(user.id),
    attestationType: "none",
    excludeCredentials: existing.results.map((row) => ({
      id: row.credentialId,
      transports: parseTransports(row.transports),
    })),
    authenticatorSelection: {
      residentKey: "preferred",
      userVerification: "preferred",
    },
  });
  await storeChallenge(env, `passkey:reg:${user.id}`, options.challenge);
  return Response.json(options);
}

function unwrapCredentialPayload(raw: unknown): unknown {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.id === "string" && obj.type === "public-key") {
      return obj;
    }
    if ("response" in obj && obj.response && typeof obj.response === "object") {
      return obj.response;
    }
  }
  return raw;
}

export async function passkeyRegisterVerify(
  request: Request,
  env: Env,
  user: { id: string; email: string; name: string },
) {
  const url = new URL(request.url);
  const raw = await readBody(request, 32_768);
  const body = z
    .object({
      response: z.record(z.string(), z.unknown()).optional(),
      name: z.string().trim().max(80).optional(),
    })
    .passthrough()
    .parse(raw);

  const attestation = unwrapCredentialPayload(raw) as RegistrationResponseJSON;
  const expectedChallenge = await consumeChallenge(env, `passkey:reg:${user.id}`);
  if (!expectedChallenge) return fail("Passkey registration expired. Try again.", 400);

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: attestation,
      expectedChallenge,
      expectedOrigin: url.origin,
      expectedRPID: url.hostname,
      requireUserVerification: false,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not verify passkey.";
    return fail(message, 400);
  }
  if (!verification.verified || !verification.registrationInfo) {
    return fail("Passkey verification failed.", 400);
  }

  const { credential } = verification.registrationInfo;
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  const transports = credential.transports?.length ? JSON.stringify(credential.transports) : null;
  const name = body.name?.trim() || "Passkey";

  await env.DB.prepare(
    "INSERT INTO passkey (id, userId, credentialId, publicKey, counter, transports, name, createdAt) VALUES (?,?,?,?,?,?,?,?)",
  )
    .bind(
      id,
      user.id,
      credential.id,
      toBase64Url(credential.publicKey),
      credential.counter,
      transports,
      name,
      createdAt,
    )
    .run();

  return Response.json({
    ok: true,
    id,
    name,
    createdAt,
    transports: credential.transports ?? null,
  });
}

export async function passkeyLoginOptions(request: Request, env: Env) {
  const url = new URL(request.url);
  let emailFilter: string | undefined;
  if (request.headers.get("content-type")?.startsWith("application/json")) {
    const raw = await readBody(request).catch(() => ({}));
    const parsed = z.object({ email: email.optional() }).safeParse(raw);
    if (parsed.success) emailFilter = parsed.data.email;
  }

  let allowCredentials: { id: string; transports?: AuthenticatorTransport[] }[] | undefined;
  if (emailFilter) {
    const rows = await env.DB.prepare(
      "SELECT p.credentialId, p.transports FROM passkey p JOIN user u ON u.id = p.userId WHERE u.email = ?",
    )
      .bind(emailFilter)
      .all<{ credentialId: string; transports: string | null }>();
    if (rows.results.length) {
      allowCredentials = rows.results.map((r) => ({
        id: r.credentialId,
        transports: parseTransports(r.transports),
      }));
    }
  }

  const options = await generateAuthenticationOptions({
    rpID: url.hostname,
    userVerification: "preferred",
    allowCredentials,
  });
  await storeChallenge(env, `passkey:auth:${options.challenge}`, url.hostname);
  return Response.json(options);
}

function extractChallengeFromAssertion(assertion: AuthenticationResponseJSON): string | null {
  try {
    const clientDataB64 = assertion.response?.clientDataJSON;
    if (typeof clientDataB64 !== "string" || !clientDataB64) return null;
    const decoded = new TextDecoder().decode(fromBase64Url(clientDataB64));
    const parsed = JSON.parse(decoded) as { challenge?: unknown };
    if (typeof parsed.challenge !== "string" || parsed.challenge.length < 16 || parsed.challenge.length > 256)
      return null;
    return parsed.challenge;
  } catch {
    return null;
  }
}

export async function createSessionCookieHeader(
  auth: Auth,
  db: D1Database,
  userId: string,
  origin: string,
  secret: string,
): Promise<{ sessionId: string; setCookie: string }> {
  const ctx = await auth.$context;
  const session = await ctx.internalAdapter.createSession(userId, false);
  // Passkey login satisfies MFA automatically even if TOTP 2FA is enabled.
  await db.prepare("INSERT OR IGNORE INTO confirmed VALUES (?)").bind(session.id).run();
  const signature = await makeSignature(session.token, secret);
  const signedValue = encodeURIComponent(`${session.token}.${signature}`);
  const secure = origin.startsWith("https:");
  const cookieName = ctx.authCookies.sessionToken.name;
  const maxAge = Math.floor(ctx.sessionConfig.expiresIn);
  const parts = [
    `${cookieName}=${signedValue}`,
    `Max-Age=${maxAge}`,
    "Path=/",
    "HttpOnly",
    ...(secure ? ["Secure"] : []),
    "SameSite=Lax",
  ];
  return { sessionId: session.id, setCookie: parts.join("; ") };
}

export async function passkeyLoginVerify(
  request: Request,
  env: Env,
  auth: Auth,
  sessionSecret: string,
) {
  const url = new URL(request.url);
  const raw = await readBody(request, 32_768);
  z.object({ response: z.record(z.string(), z.unknown()).optional() })
    .passthrough()
    .parse(raw);
  const assertion = unwrapCredentialPayload(raw) as AuthenticationResponseJSON;
  if (!assertion || typeof assertion.id !== "string" || !assertion.id) {
    throw new InputError("Missing passkey assertion.");
  }

  const challenge = extractChallengeFromAssertion(assertion);
  if (!challenge) return fail("Invalid passkey response.", 400);
  const storedRpId = await consumeChallenge(env, `passkey:auth:${challenge}`);
  if (!storedRpId || storedRpId !== url.hostname) {
    return fail("Passkey sign-in expired. Try again.", 400);
  }

  const row = await env.DB.prepare(
    "SELECT id, userId, credentialId, publicKey, counter, transports, name, createdAt FROM passkey WHERE credentialId=?",
  )
    .bind(assertion.id)
    .first<PasskeyRow>();
  if (!row) return fail("Passkey not recognized.", 401);

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: assertion,
      expectedChallenge: challenge,
      expectedOrigin: url.origin,
      expectedRPID: url.hostname,
      requireUserVerification: false,
      credential: {
        id: row.credentialId,
        publicKey: fromBase64Url(row.publicKey),
        counter: row.counter,
        transports: parseTransports(row.transports),
      },
    });
  } catch {
    return fail("Passkey verification failed.", 401);
  }
  if (!verification.verified) return fail("Passkey verification failed.", 401);

  await env.DB.prepare("UPDATE passkey SET counter=? WHERE id=?")
    .bind(verification.authenticationInfo.newCounter, row.id)
    .run();

  const { setCookie } = await createSessionCookieHeader(auth, env.DB, row.userId, url.origin, sessionSecret);
  const response = Response.json({ ok: true });
  response.headers.append("set-cookie", setCookie);
  return response;
}

export async function accept(request: Request, db: D1Database, user: { id: string; email: string }) {
  const { code } = z.object({ code: z.string().min(20).max(256) }).parse(await readBody(request));
  const saved = await redeem(db, user.id, user.email, digest(code));
  return saved.meta.changes ? Response.json({ ok: true }) : fail("Invitation invalid or expired.", 403);
}

export async function members(request: Request, db: D1Database, user: Member) {
  if (user.role !== "owner") return fail("Only the household owner can manage invitations.", 403);
  if (request.method === "GET") {
    const list = await db
      .prepare("SELECT u.id,u.name,u.email,m.role FROM user u JOIN member m ON u.id=m.userId ORDER BY u.name")
      .all<Member>();
    const pending = await db
      .prepare("SELECT email,expires FROM invitation WHERE expires>?")
      .bind(Date.now())
      .all();
    return Response.json({ members: list.results, pending: pending.results });
  }
  const action = z
    .discriminatedUnion("intent", [
      z.object({ intent: z.literal("invite"), email }),
      z.object({ intent: z.literal("cancel"), email }),
      z.object({ intent: z.literal("remove"), id: z.string().max(100) }),
    ])
    .parse(await readBody(request));
  switch (action.intent) {
    case "invite": {
      if (
        await db
          .prepare("SELECT 1 FROM user JOIN member ON user.id=member.userId WHERE email=?")
          .bind(action.email)
          .first()
      )
        return fail("Already a household member.");
      const code = crypto.randomUUID() + crypto.randomUUID();
      await db
        .prepare("INSERT OR REPLACE INTO invitation VALUES (?,?,?)")
        .bind(action.email, digest(code), Date.now() + 48 * 3600000)
        .run();
      return Response.json({ code });
    }
    case "cancel":
      await db.prepare("DELETE FROM invitation WHERE email=?").bind(action.email).run();
      break;
    case "remove":
      if (action.id === user.id) return fail("The owner cannot be removed.");
      await db.batch([
        db.prepare("DELETE FROM ai_settings WHERE userId=?").bind(action.id),
        db.prepare("DELETE FROM member WHERE userId=? AND role='member'").bind(action.id),
        db.prepare("DELETE FROM session WHERE userId=?").bind(action.id),
      ]);
      break;
  }
  return Response.json({ ok: true });
}
