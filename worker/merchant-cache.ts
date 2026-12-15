import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { z } from "zod";
import { merchantMatch } from "../core/model.ts";
import type { SearchMode } from "../core/merchants.ts";
import type { Env } from "./env.ts";
import { InputError } from "./env.ts";
import { openSecret, seal, VaultLockedError } from "./secrets.ts";

type Kind = "web" | "category" | "web-category";
type Key = { kind: Kind; lookup: string };

// Search terms are guessable. Keep even the index private, and bind each
// encrypted result to its owner and the exact input that produced it.
export function merchantCache(env: Env, user: string, vaultSecret?: string) {
  const { DB } = env;
  const resolved = vaultSecret ?? env.VAULT_SECRET ?? env.BETTER_AUTH_SECRET;
  if (!resolved) throw new VaultLockedError();
  const secret: string = resolved;
  const key = (kind: Kind, input: unknown): Key => ({
    kind,
    lookup: bytesToHex(
      hmac(sha256, utf8ToBytes(secret), utf8ToBytes(JSON.stringify(["merchant", user, kind, input]))),
    ),
  });
  const purpose = (lookup: string) => "merchant/" + user + "/" + lookup;
  const searchKey = (mode: SearchMode, query: string) =>
    key("web", [mode, query.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()]);

  async function read<T>(keys: Key[], schema: z.ZodType<T>) {
    const values = new Map<string, T>();
    if (!keys.length) return values;
    const rows = await DB.prepare(
      "SELECT lookup,body FROM merchant_cache WHERE userId=? AND body IS NOT NULL AND lookup IN (SELECT value FROM json_each(?))",
    )
      .bind(user, JSON.stringify(keys.map((k) => k.lookup)))
      .all<{ lookup: string; body: string }>();
    await Promise.all(
      rows.results.map(async ({ lookup, body }) => {
        const text = await openSecret(secret, purpose(lookup), body);
        values.set(lookup, schema.parse(JSON.parse(text)));
      }),
    );
    return values;
  }

  // Reserve before billing so two tabs can't buy the same result. An interrupted
  // request releases its slot on failure, or after a minute if the worker died.
  async function fill<T>(keys: Key[], run: () => Promise<T[]>) {
    const started = Date.now();
    const claims = await DB.batch(
      keys.map(({ kind, lookup }) =>
        DB.prepare(
          "INSERT INTO merchant_cache(userId,kind,lookup,started) VALUES(?,?,?,?) ON CONFLICT(userId,lookup) DO UPDATE SET started=excluded.started WHERE body IS NULL AND started < excluded.started-60000",
        ).bind(user, kind, lookup, started),
      ),
    );
    try {
      if (claims.some((c) => !c.meta.changes))
        throw new InputError("Another review is checking these payees. Reopen to see the saved results.");
      const values = await run();
      const writes = await Promise.all(
        keys.map(async ({ lookup }, i) => {
          const body = await seal(secret, purpose(lookup), JSON.stringify(values[i]));
          return DB.prepare(
            "UPDATE merchant_cache SET body=? WHERE userId=? AND lookup=? AND started=?",
          ).bind(body, user, lookup, started);
        }),
      );
      const stored = await DB.batch(writes);
      if (stored.some((row) => !row.meta.changes))
        throw new InputError("The saved results changed during this review. Reopen it to continue.");
      return values;
    } catch (error) {
      const acquired = keys.filter((_, i) => claims[i].meta.changes);
      if (acquired.length)
        await DB.prepare(
          "DELETE FROM merchant_cache WHERE userId=? AND started=? AND body IS NULL AND lookup IN (SELECT value FROM json_each(?))",
        )
          .bind(user, started, JSON.stringify(acquired.map((k) => k.lookup)))
          .run();
      throw error;
    }
  }

  return {
    searchKey,
    searches: (keys: Key[]) => read(keys, z.array(merchantMatch).max(3)),
    answerKey: (input: unknown, web: boolean) => key(web ? "web-category" : "category", input),
    answers: (keys: Key[]) =>
      read(keys, z.object({ category: z.string(), uncertain: z.boolean() }).nullable()),
    fill,
  };
}

export async function searchMode(db: D1Database, user: string) {
  return db.prepare("SELECT mode FROM firecrawl WHERE userId=?").bind(user).first<SearchMode>("mode");
}
