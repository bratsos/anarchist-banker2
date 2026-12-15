import type { Env } from "./env.ts";

// Credentials are encrypted separately from household data. The purpose
// includes the owner of a personal key, so ciphertext cannot be swapped.
const utf8 = new TextEncoder();

export type VaultMode = "kv" | "env" | "user";

export const VAULT_KEY_HEADER = "X-Banker-Vault-Key";
const KV_SESSION_SECRET_KEY = "sys:session_secret";
const KV_VAULT_SECRET_KEY = "sys:vault_secret";

export class VaultLockedError extends Error {
  readonly code = "vault_locked";
  constructor(message = "Vault is locked. Provide your vault key to continue.") {
    super(message);
    this.name = "VaultLockedError";
  }
}

const sessionCache = new WeakMap<KVNamespace, string>();
const vaultCache = new WeakMap<KVNamespace, string>();
let fallbackSessionSecret: string | null = null;
let fallbackVaultSecret: string | null = null;

function randomHex(bytes = 32): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function generateVaultKey(): string {
  return randomHex(32);
}

export function hasEnvVaultSecret(env: Env): boolean {
  return Boolean(
    (env.VAULT_SECRET && env.VAULT_SECRET.length >= 16) ||
      (env.BETTER_AUTH_SECRET && env.BETTER_AUTH_SECRET.length >= 16),
  );
}

export async function getSessionSecret(env: Env): Promise<string> {
  if (env.BETTER_AUTH_SECRET && env.BETTER_AUTH_SECRET.length >= 16) {
    return env.BETTER_AUTH_SECRET;
  }
  const kv = env.OAUTH_KV;
  if (kv) {
    const cached = sessionCache.get(kv);
    if (cached) return cached;
    const stored = await kv.get(KV_SESSION_SECRET_KEY);
    if (stored && stored.length >= 16) {
      sessionCache.set(kv, stored);
      return stored;
    }
    const generated = randomHex(32);
    await kv.put(KV_SESSION_SECRET_KEY, generated);
    sessionCache.set(kv, generated);
    return generated;
  }
  if (!fallbackSessionSecret) fallbackSessionSecret = randomHex(32);
  return fallbackSessionSecret;
}

export async function getVaultMode(db: D1Database, env: Env): Promise<VaultMode> {
  const row = await db.prepare("SELECT mode FROM vault_config WHERE id = 1").first<{ mode: string }>();
  if (row?.mode === "kv" || row?.mode === "env" || row?.mode === "user") {
    return row.mode;
  }
  return hasEnvVaultSecret(env) ? "env" : "kv";
}

export async function setVaultMode(db: D1Database, mode: VaultMode): Promise<VaultMode> {
  await db
    .prepare(
      "INSERT INTO vault_config (id, mode, updatedAt) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET mode = excluded.mode, updatedAt = excluded.updatedAt",
    )
    .bind(mode, Date.now())
    .run();
  return mode;
}

function readUserVaultHeader(request?: Request): string | null {
  const supplied = request?.headers.get(VAULT_KEY_HEADER)?.trim();
  return supplied && supplied.length >= 16 ? supplied : null;
}

export async function resolveVaultSecret(env: Env, db: D1Database, request?: Request): Promise<string> {
  const mode = await getVaultMode(db, env);
  if (mode === "env") {
    const secret = env.VAULT_SECRET || env.BETTER_AUTH_SECRET;
    if (!secret || secret.length < 16) {
      throw new VaultLockedError(
        "Vault mode is set to Cloudflare Worker Secret, but VAULT_SECRET is not configured yet.",
      );
    }
    return secret;
  }
  if (mode === "user") {
    const supplied = readUserVaultHeader(request);
    if (!supplied) {
      throw new VaultLockedError("Enter your user-held vault key to unlock encrypted credentials and chats.");
    }
    return supplied;
  }
  const kv = env.OAUTH_KV;
  if (kv) {
    const cached = vaultCache.get(kv);
    if (cached) return cached;
    const stored = await kv.get(KV_VAULT_SECRET_KEY);
    if (stored && stored.length >= 16) {
      vaultCache.set(kv, stored);
      return stored;
    }
    const generated = randomHex(32);
    await kv.put(KV_VAULT_SECRET_KEY, generated);
    vaultCache.set(kv, generated);
    return generated;
  }
  if (!fallbackVaultSecret) fallbackVaultSecret = randomHex(32);
  return fallbackVaultSecret;
}

export async function getVaultStatus(env: Env, db: D1Database, request?: Request) {
  const mode = await getVaultMode(db, env);
  const hasEnvSecret = hasEnvVaultSecret(env);
  const locked =
    mode === "user" ? !readUserVaultHeader(request) : mode === "env" ? !hasEnvSecret : false;
  const supportsCron = mode !== "user" && (mode === "kv" || hasEnvSecret);
  return { mode, hasEnvSecret, locked, supportsCron };
}

async function key(secret: string, purpose: string) {
  const material = await crypto.subtle.importKey("raw", utf8.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: utf8.encode("banker/" + purpose + "/v1") },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
export async function seal(secret: string, purpose: string, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await key(secret, purpose),
    utf8.encode(text),
  );
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(bytes)));
}
export async function openSecret(secret: string, purpose: string, value: string) {
  const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  const body = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.slice(0, 12) },
    await key(secret, purpose),
    bytes.slice(12),
  );
  return new TextDecoder().decode(body);
}
