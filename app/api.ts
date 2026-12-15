import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import type { Settings, AgentEvent, Evidence } from "../core/ai.ts";
import type { SearchMode } from "../core/merchants.ts";
import type { identity } from "../worker/auth.ts";

export type VaultMode = "kv" | "env" | "user";

export type Session = {
  user: Awaited<ReturnType<typeof identity>>;
  setup: boolean;
  ai: Settings | null;
  firecrawl: SearchMode | null;
  setupCodeRequired?: boolean;
  vaultMode?: VaultMode;
  hasEnvVaultSecret?: boolean;
};
export type User = NonNullable<Session["user"]>;

export type AiProvider = "claude" | "chatgpt" | "agy" | "muse" | "grok" | "other";

export type AiConnection = {
  grantId: string;
  clientId: string;
  clientName: string;
  scope: string[];
  createdAt: number;
  provider?: AiProvider;
};

export type AiConnectionsResponse = {
  connections: AiConnection[];
  mcpUrl: string;
  startMdUrl: string;
};

export type AiJobKind = "columns" | "categories" | "recurring";
export type AiJobStatus = "pending" | "in_progress" | "completed";

export type AiColumnMapping = {
  date?: string;
  description?: string;
  amount?: string;
  debit?: string;
  credit?: string;
  currency?: string;
  balance?: string;
  [key: string]: string | undefined;
};

export type AiJobResult = {
  delimiter?: string;
  date_format?: string;
  dateOrder?: string;
  mapping?: AiColumnMapping;
  columnMapping?: Record<string, number>;
  note?: string;
  applied?: number | unknown[];
  remaining?: number;
  tracked?: number;
  ignored?: number;
  [key: string]: unknown;
};

export type AiJob = {
  id: string;
  kind: AiJobKind;
  status: AiJobStatus;
  payload: Record<string, unknown>;
  result: AiJobResult | null;
  totalItems: number;
  processedItems: number;
  remainingItems: number;
  returnPath?: string;
  createdAt: number;
  updatedAt: number;
};

export type AgentActivityItem = {
  id: string;
  clientName?: string;
  tool: string;
  reason: string;
  summary: string;
  mutated: boolean;
  createdAt: number;
};

export type VaultStatus = {
  mode: VaultMode;
  hasEnvSecret: boolean;
  locked: boolean;
  supportsCron: boolean;
  suggestedKey?: string;
};

export type PasskeyItem = {
  id: string;
  name: string | null;
  createdAt: number;
  transports?: string[] | null;
};

export class VaultLockedError extends Error {
  readonly code = "vault_locked";
  constructor(message = "Vault is locked. Enter your user-held vault key to unlock.") {
    super(message);
    this.name = "VaultLockedError";
  }
}

export function isVaultLockedError(error: unknown): error is VaultLockedError {
  return error instanceof VaultLockedError;
}

// Kept strictly in memory (never written to localStorage or cookies).
let sessionVaultKey: string | null = null;

export function getSessionVaultKey(): string | null {
  return sessionVaultKey;
}

export function setSessionVaultKey(key: string | null): void {
  const normalized = key?.trim() ? key.trim() : null;
  sessionVaultKey = normalized;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("vault-key-change", { detail: { unlocked: Boolean(normalized) } }));
  }
}

export function generateVaultKeyHex(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const OAUTH_NEXT_KEY = "banker_oauth_next";
const OAUTH_NEXT_TTL_MS = 15 * 60 * 1000;

export function safeAuthorizePath(candidate: string | null | undefined): string | null {
  if (!candidate) return null;
  const trimmed = candidate.trim();
  if (!trimmed.startsWith("/authorize") || trimmed.startsWith("//")) return null;
  try {
    const parsed = new URL(trimmed, location.origin);
    if (parsed.origin !== location.origin || parsed.pathname !== "/authorize") return null;
    return parsed.pathname + parsed.search;
  } catch {
    return null;
  }
}

export function extractNextFromLocation(): string | null {
  if (location.pathname === "/authorize") {
    return safeAuthorizePath(location.pathname + location.search);
  }
  const fromSearch = safeAuthorizePath(new URLSearchParams(location.search).get("next"));
  if (fromSearch) return fromSearch;
  if (location.hash) {
    const hashBody = location.hash.slice(1);
    const qIndex = hashBody.indexOf("?");
    const params = new URLSearchParams(qIndex >= 0 ? hashBody.slice(qIndex + 1) : hashBody);
    const fromHash = safeAuthorizePath(params.get("next"));
    if (fromHash) return fromHash;
  }
  return null;
}

export function capturePendingNext(): string | null {
  const fromUrl = extractNextFromLocation();
  if (fromUrl) {
    try {
      sessionStorage.setItem(OAUTH_NEXT_KEY, JSON.stringify({ path: fromUrl, at: Date.now() }));
    } catch {
      // Ignore restricted sessionStorage environments.
    }
    return fromUrl;
  }
  try {
    const raw = sessionStorage.getItem(OAUTH_NEXT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { path?: string; at?: number };
    if (typeof parsed.at === "number" && Date.now() - parsed.at > OAUTH_NEXT_TTL_MS) {
      sessionStorage.removeItem(OAUTH_NEXT_KEY);
      return null;
    }
    return safeAuthorizePath(parsed.path);
  } catch {
    return null;
  }
}

export function clearPendingNext(): void {
  try {
    sessionStorage.removeItem(OAUTH_NEXT_KEY);
  } catch {
    // Ignore restricted sessionStorage environments.
  }
}

export function hasOAuthNextInLocation(): boolean {
  return (
    location.pathname === "/authorize" ||
    location.search.includes("next=") ||
    location.hash.includes("next=")
  );
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

type RequestOptions = {
  method?: "GET" | "POST" | "DELETE";
  body?: object;
  signal?: AbortSignal;
};

async function request(endpoint: string, options?: RequestOptions) {
  const method = options?.method ?? (options?.body !== undefined ? "POST" : "GET");
  const headers = new Headers();
  if (sessionVaultKey) headers.set("X-Banker-Vault-Key", sessionVaultKey);
  if (options?.body !== undefined) headers.set("Content-Type", "application/json");

  const response = await fetch("/api/" + endpoint, {
    method,
    signal: options?.signal,
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    headers,
    ...(options?.body !== undefined && { body: JSON.stringify(options.body) }),
  });

  if (
    response.status === 401 &&
    !endpoint.startsWith("auth/") &&
    !endpoint.startsWith("passkey/login") &&
    !hasOAuthNextInLocation()
  ) {
    window.dispatchEvent(new Event("locked"));
  }

  if (response.status === 423) {
    let message = "Vault is locked. Enter your user-held vault key to unlock.";
    if (response.headers.get("content-type")?.includes("application/json")) {
      const data = await response
        .json<{ error?: string; message?: string }>()
        .catch((): { error?: string; message?: string } => ({}));
      if (data.message) message = data.message;
      else if (data.error && data.error !== "vault_locked") message = data.error;
    }
    window.dispatchEvent(new CustomEvent("vault-locked", { detail: { endpoint } }));
    throw new VaultLockedError(message);
  }

  if (
    endpoint === "ask" &&
    response.ok &&
    response.headers.get("content-type")?.includes("application/x-ndjson")
  )
    return response;
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new Error("Can’t reach the household. Check your connection.");
  if (!response.ok) {
    const { error } = await response.json<{ error?: string }>();
    throw new Error(error || "Could not complete this request.");
  }
  return response;
}

export async function api<T = unknown>(endpoint: string, body?: object, signal?: AbortSignal): Promise<T> {
  return (await request(endpoint, { body, signal })).json<T>();
}

export async function apiDelete<T = unknown>(endpoint: string, signal?: AbortSignal): Promise<T> {
  return (await request(endpoint, { method: "DELETE", signal })).json<T>();
}

export async function askAgent(data: object, signal: AbortSignal, receive: (item: Evidence) => void) {
  const { body } = await request("ask", { body: data, signal });
  if (!body) throw new Error("No response from Banker.");
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  let answer: string | undefined;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const lines = (pending + value).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const event = JSON.parse(line) as AgentEvent;
      if (event.type === "error") throw new Error(event.message);
      if (answer !== undefined) throw new Error("Unexpected response after Banker’s answer.");
      if (event.type === "answer") answer = event.text;
      else receive(event.evidence);
    }
  }
  if (!answer || pending.trim()) throw new Error("The connection ended before an answer arrived.");
  return answer;
}

export async function signOut() {
  setSessionVaultKey(null);
  clearPendingNext();
  await api("auth/sign-out", {});
  new BroadcastChannel("account").postMessage("lock");
  location.replace("/");
}

export function download(name: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: type + ";charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- AI Connections (OAuth 2.1 MCP grants) ---

export async function fetchAiConnections(signal?: AbortSignal): Promise<AiConnectionsResponse> {
  return api<AiConnectionsResponse>("ai/connections", undefined, signal);
}

export async function revokeAiConnection(grantId: string): Promise<void> {
  await api("ai/connections/revoke", { grantId });
}

// --- AI Review Jobs & Agent Activity ---

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Fallback to empty object.
    }
  }
  return {};
}

type RawAiJob = Omit<AiJob, "payload" | "result" | "remainingItems"> & {
  payload?: unknown;
  result?: unknown;
  remainingItems?: number;
};

function normalizeAiJob(raw: RawAiJob): AiJob {
  const totalItems = Number(raw.totalItems ?? 0);
  const processedItems = Number(raw.processedItems ?? 0);
  const remainingItems =
    typeof raw.remainingItems === "number"
      ? raw.remainingItems
      : Math.max(0, totalItems - processedItems);
  const parsedResult =
    raw.result === null || raw.result === undefined ? null : (parseJsonObject(raw.result) as AiJobResult);
  return {
    ...raw,
    payload: parseJsonObject(raw.payload),
    result: parsedResult,
    totalItems,
    processedItems,
    remainingItems,
  };
}

export async function createAiJob(input: {
  kind: AiJobKind;
  payload?: Record<string, unknown>;
  returnPath?: string;
}): Promise<AiJob> {
  const res = await api<RawAiJob | { job: RawAiJob }>("ai/jobs", input);
  return normalizeAiJob("job" in res ? res.job : res);
}

export async function getAiJob(jobId: string, signal?: AbortSignal): Promise<AiJob> {
  const res = await api<RawAiJob | { job: RawAiJob }>(
    "ai/jobs/" + encodeURIComponent(jobId),
    undefined,
    signal,
  );
  return normalizeAiJob("job" in res ? res.job : res);
}

export async function fetchAgentActivity(signal?: AbortSignal): Promise<AgentActivityItem[]> {
  const res = await api<AgentActivityItem[] | { items: AgentActivityItem[] }>(
    "agent-activity",
    undefined,
    signal,
  );
  return Array.isArray(res) ? res : res.items;
}

// --- Vault Encryption Mode ---

export async function fetchVaultStatus(signal?: AbortSignal): Promise<VaultStatus> {
  return api<VaultStatus>("vault", undefined, signal);
}

export async function updateVaultMode(
  mode: VaultMode,
  options?: { generateKey?: boolean },
): Promise<VaultStatus> {
  return api<VaultStatus>("vault", { mode, ...options });
}

// --- WebAuthn Passkeys ---

function extractOptions<T>(data: T | { options: T }): T {
  if (data && typeof data === "object" && "options" in data) {
    return data.options;
  }
  return data;
}

export async function listPasskeys(signal?: AbortSignal): Promise<PasskeyItem[]> {
  const res = await api<PasskeyItem[] | { passkeys: PasskeyItem[] }>("passkey", undefined, signal);
  return Array.isArray(res) ? res : res.passkeys;
}

export async function registerPasskey(name?: string): Promise<PasskeyItem | { ok: boolean }> {
  const trimmed = name?.trim() || undefined;
  const rawOptions = await api<
    PublicKeyCredentialCreationOptionsJSON | { options: PublicKeyCredentialCreationOptionsJSON }
  >("passkey/register/options", trimmed ? { name: trimmed } : {});
  const optionsJSON = extractOptions(rawOptions);
  const response = await startRegistration({ optionsJSON });
  return api<PasskeyItem | { ok: boolean }>("passkey/register/verify", {
    response,
    ...(trimmed ? { name: trimmed } : {}),
  });
}

export async function signInWithPasskey(email?: string): Promise<{ ok?: boolean }> {
  const trimmed = email?.trim() || undefined;
  const rawOptions = await api<
    PublicKeyCredentialRequestOptionsJSON | { options: PublicKeyCredentialRequestOptionsJSON }
  >("passkey/login/options", trimmed ? { email: trimmed } : {});
  const optionsJSON = extractOptions(rawOptions);
  const response = await startAuthentication({ optionsJSON });
  return api<{ ok?: boolean }>("passkey/login/verify", { response });
}

export async function deletePasskey(id: string): Promise<void> {
  await apiDelete("passkey/" + encodeURIComponent(id));
}
