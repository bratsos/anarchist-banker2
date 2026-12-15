import { z } from "zod";
import { makeLedger } from "../core/ledger.ts";
import { merchantQuery, merchantResults, searchBatchSize } from "../core/merchants.ts";
import type { SearchMode, SearchResponse } from "../core/merchants.ts";
import { categoryGroups } from "../core/review.ts";
import { merchantCache } from "./merchant-cache.ts";
import { fail, InputError, readBody } from "./env.ts";
import type { Env } from "./env.ts";
import { openSecret, resolveVaultSecret, seal } from "./secrets.ts";
import { loadBook } from "./store.ts";

const mode = z.enum(["standard", "zdr"]);
const command = z.discriminatedUnion("intent", [
  z
    .object({
      intent: z.literal("connect"),
      key: z
        .string()
        .trim()
        .regex(/^fc-[A-Za-z0-9_-]{12,220}$/, "Enter a Firecrawl API key."),
      mode,
      consent: z.boolean(),
    })
    .refine((c) => c.mode === "zdr" || c.consent, "Allow standard search or choose Enterprise ZDR."),
  z.object({ intent: z.literal("remove") }),
  z.object({
    intent: z.literal("search"),
    mode,
    terms: z
      .array(z.object({ id: z.hex().length(64), query: z.string().min(1).max(96) }))
      .min(1)
      .max(searchBatchSize),
  }),
]);

export { searchMode } from "./merchant-cache.ts";

class RateLimit extends InputError {
  seconds: number;
  constructor(headers: Headers) {
    super("Firecrawl rate limit reached. Try again later.");
    const retry = headers.get("Retry-After");
    const delay =
      retry && /^\d+$/.test(retry) ? Number(retry) : (Date.parse(retry ?? "") - Date.now()) / 1000;
    this.seconds = Number.isFinite(delay) ? Math.max(1, Math.ceil(delay)) : 60;
  }
}

const response = z.object({
  success: z.literal(true),
  data: z.object({
    web: z.array(
      z.object({ title: z.string().nullish(), description: z.string().nullish(), url: z.string().nullish() }),
    ),
  }),
  creditsUsed: z.number().nonnegative().optional(),
});

async function requestFirecrawl(
  key: string,
  signal: AbortSignal,
  search?: { query: string; mode: SearchMode },
) {
  const url = search
    ? "https://api.firecrawl.dev/v2/search"
    : "https://api.firecrawl.dev/v2/team/credit-usage";
  try {
    const result = await fetch(url, {
      method: search ? "POST" : "GET",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      body:
        search &&
        JSON.stringify({
          query: search.query,
          limit: 5,
          sources: [{ type: "web" }],
          timeout: 15000,
          enterprise: search.mode === "zdr" ? ["zdr"] : undefined,
        }),
    });
    if (result.ok) return await result.json();
    await result.body?.cancel();
    if (result.status === 429) throw new RateLimit(result.headers);
    if (result.status === 402) throw new InputError("Firecrawl credits are unavailable.");
    if (search?.mode === "zdr" && [400, 403, 422].includes(result.status))
      throw new InputError(
        "Firecrawl rejected Enterprise ZDR. Check your team’s access. No standard search was made.",
      );
    if ([401, 403].includes(result.status)) throw new InputError("Check your Firecrawl key in Settings.");
  } catch (error) {
    if (error instanceof InputError) throw error;
  }
  throw new InputError("Could not reach Firecrawl. Try again later.");
}

export async function firecrawl(request: Request, env: Env, user: string) {
  const input = command.parse(await readBody(request));
  const { DB } = env;
  if (input.intent === "remove") {
    await DB.batch([
      DB.prepare("DELETE FROM firecrawl WHERE userId=?").bind(user),
      DB.prepare("DELETE FROM merchant_cache WHERE userId=? AND kind!='category'").bind(user),
    ]);
    return Response.json(null);
  }
  const vaultSecret = await resolveVaultSecret(env, DB, request);
  const purpose = "firecrawl/" + input.mode + "/" + user;
  if (input.intent === "connect") {
    const result = await requestFirecrawl(input.key, request.signal);
    const credits = z.object({ success: z.literal(true), data: z.object({ remainingCredits: z.number() }) });
    if (!credits.safeParse(result).success) return fail("Could not verify this Firecrawl key.", 422);
    const secret = await seal(vaultSecret, purpose, input.key);
    await DB.batch([
      DB.prepare(
        "DELETE FROM merchant_cache WHERE userId=? AND kind!='category' AND EXISTS (SELECT 1 FROM firecrawl WHERE userId=? AND mode!=?)",
      ).bind(user, user, input.mode),
      DB.prepare("INSERT OR REPLACE INTO firecrawl (userId,secret,mode) VALUES(?,?,?)").bind(
        user,
        secret,
        input.mode,
      ),
    ]);
    return Response.json(input.mode);
  }

  const connection = DB.prepare("SELECT secret FROM firecrawl WHERE userId=? AND mode=?").bind(
    user,
    input.mode,
  );
  const secret = await connection.first<string>("secret");
  if (!secret) return fail("Check your Firecrawl connection and reopen the preview.", 409);

  // Never forward a user-supplied search string. Recreate it from eligible records
  // and stop if the labels or the preview have changed on another device.
  const ledger = makeLedger(await loadBook(DB));
  const eligible = new Map<string, string>();
  for (const group of categoryGroups(ledger, ledger.rows)) {
    if (group.previous.length) continue;
    const item = merchantQuery(group.rows);
    if (item) for (const row of group.rows) eligible.set(row.id, item.query);
  }
  if (input.terms.some(({ id, query }) => eligible.get(id) !== query))
    return fail("The expenses changed. Reopen the search preview.", 409);
  const key = await openSecret(vaultSecret, purpose, secret);
  const cache = merchantCache(env, user, vaultSecret);
  const queries = [...new Set(input.terms.map((t) => t.query))].map((query) => ({
    query,
    slot: cache.searchKey(input.mode, query),
  }));
  const saved = await cache.searches(queries.map((q) => q.slot));
  const output: SearchResponse = { results: [], credits: 0 };
  for (const { query, slot } of queries) {
    if (request.signal.aborted) break;
    const cached = saved.get(slot.lookup);
    if (cached) {
      output.results.push({ query, sources: cached, cached: true });
      continue;
    }
    try {
      const [sources] = await cache.fill([slot], async () => {
        if ((await connection.first<string>("secret")) !== secret)
          throw new InputError("Your Firecrawl connection changed. Search stopped.");
        const result = response.parse(
          await requestFirecrawl(key, request.signal, { query, mode: input.mode }),
        );
        if (result.creditsUsed === undefined) output.credits = undefined;
        else if (output.credits !== undefined) output.credits += result.creditsUsed;
        return [merchantResults(query, result.data.web)];
      });
      saved.set(slot.lookup, sources);
      output.results.push({ query, sources });
    } catch (error) {
      output.error = error instanceof InputError ? error.message : "Could not save a valid Firecrawl result.";
      if (error instanceof RateLimit) output.retryAfter = error.seconds;
      else output.credits = undefined;
      break;
    }
  }
  return Response.json(output);
}
