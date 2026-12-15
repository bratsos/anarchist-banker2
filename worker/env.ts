import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export type Env = {
  DB: D1Database;
  OAUTH_KV?: KVNamespace;
  ASSETS?: Fetcher;
  OAUTH_PROVIDER?: OAuthHelpers;
  BETTER_AUTH_SECRET?: string;
  VAULT_SECRET?: string;
  SETUP_CODE?: string;
};
export type Role = "owner" | "member";
export type Member = { id: string; email: string; name: string; role: Role };

export function fail(message: string, status = 400) {
  return Response.json({ error: message }, { status });
}

export class InputError extends Error {}

export async function readBody(request: Request, limit = 16_384): Promise<unknown> {
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw new InputError("Use JSON.");
  const reader = request.body?.getReader();
  if (!reader || Number(request.headers.get("content-length")) > limit)
    throw new InputError("Invalid request size.");
  const decoder = new TextDecoder();
  let n = 0,
    text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > limit) {
      await reader.cancel();
      throw new InputError("Request too large. Use a smaller statement.");
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode());
  } catch {
    throw new InputError("Invalid JSON.");
  }
}
