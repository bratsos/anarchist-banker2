import { openSecret, resolveVaultSecret, seal, VaultLockedError } from "./secrets.ts";
import { z } from "zod";
import { FlexError, mergeFlex } from "../core/flex.ts";
import { missingRateYears } from "../core/money.ts";
import { saveRates } from "./rates.ts";
import { documentId } from "../core/ledger.ts";
import { brokerGroup } from "../core/broker.ts";
import { holderName, statement } from "../core/model.ts";
import { downloadFlex } from "./flex.ts";
import { fail, readBody } from "./env.ts";
import type { Env, Role } from "./env.ts";
import { encodeStatement, loadBook } from "./store.ts";

const connect = z.object({
  holder: holderName,
  token: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{8,128}$/, "Check the Flex Web Service token."),
  query: z
    .string()
    .trim()
    .regex(/^\d{1,24}$/, "Enter the numeric Flex Query ID."),
});
const command = z.discriminatedUnion("intent", [
  connect.extend({ intent: z.literal("connect") }),
  z.object({ intent: z.literal("refresh") }),
  z.object({ intent: z.literal("disconnect") }),
]);

async function unseal(secret: string, value: string) {
  try {
    const raw = await openSecret(secret, "ibkr", value);
    return connect.extend({ accountId: z.string() }).parse(JSON.parse(raw));
  } catch {
    throw new FlexError("Could not open the saved connection. Disconnect IBKR and connect again.");
  }
}

type StatusRow = {
  account: string | null;
  asOf: string | null;
  synced: number | null;
  issue: string | null;
  lease: number;
};
async function status(db: D1Database) {
  const row = await db.prepare("SELECT account,asOf,synced,issue,lease FROM ibkr WHERE id=1").first<StatusRow>();
  return {
    account: row?.account,
    asOf: row?.asOf,
    synced: row?.synced,
    issue: row?.issue,
    busy: (row?.lease ?? 0) > Date.now(),
  };
}
export type IbkrStatus = Awaited<ReturnType<typeof status>>;

// Manual refresh and the daily trigger share one expiring lock. A disconnect
// during the network request invalidates it, including all three writes below.
export async function syncIbkr(env: Env, credentials?: z.infer<typeof connect>, request?: Request) {
  const db = env.DB;
  let vaultSecret: string;
  try {
    vaultSecret = await resolveVaultSecret(env, db, request);
  } catch (error) {
    if (!request && error instanceof VaultLockedError) return false;
    throw error;
  }
  const now = Date.now();
  const lease = now + 150000;
  if (credentials) await db.prepare("INSERT OR IGNORE INTO ibkr (id) VALUES (1)").run();
  const lock = await db
    .prepare("UPDATE ibkr SET lease=? WHERE id=1 AND lease<=? AND (secret IS NOT NULL OR ?=1) RETURNING secret")
    .bind(lease, now, Number(!!credentials))
    .first<{ secret: string | null }>();
  if (!lock) return false;
  try {
    const saved = lock.secret ? await unseal(vaultSecret, lock.secret) : undefined;
    const access = credentials ?? saved;
    if (!access) throw new FlexError("Connect IBKR first.");
    const { statement: incoming, accountId } = await downloadFlex(access);
    if (saved && saved.accountId !== accountId)
      throw new FlexError("This query selects another account. Disconnect before switching accounts.");
    const { documents, rates } = await loadBook(db);
    incoming.holder = credentials?.holder;
    let group;
    try {
      group = brokerGroup(documents, incoming);
    } catch (error) {
      throw new FlexError(error instanceof Error ? error.message : "Check the owner in Sources.");
    }
    const { holder, previous } = group;
    const s = statement.parse({
      ...(previous ? mergeFlex(previous.statement, incoming) : incoming),
      holder,
    });
    if (!s.balance || !s.flex) throw new FlexError("The report is missing a closing balance.");
    s.flex.automatic = true;
    const id = documentId(s);
    const encrypted = await seal(
      vaultSecret,
      "ibkr",
      JSON.stringify({ token: access.token, query: access.query, accountId }),
    );
    const required = missingRateYears([incoming], rates);
    const quotes = await Promise.all(required.map(({ base, year }) => saveRates(db, base, year)));
    const warning = quotes.some((r) => !r.ok)
      ? "Report saved. Some exchange rates are missing. Refresh them in Settings."
      : null;
    const time = Date.now();
    const writes: D1PreparedStatement[] = [];
    if (id !== previous?.id) {
      if (previous)
        writes.push(
          db
            .prepare("DELETE FROM statement WHERE id=? AND EXISTS (SELECT 1 FROM ibkr WHERE lease=?)")
            .bind(previous.id, lease),
        );
      writes.push(
        db
          .prepare("INSERT INTO statement SELECT ?,?,?,? FROM ibkr WHERE lease=?")
          .bind(id, "IBKR Flex · " + s.account, time, encodeStatement(s), lease),
      );
    }
    writes.push(
      db
        .prepare("UPDATE ibkr SET secret=?,source=?,account=?,asOf=?,synced=?,issue=?,lease=0 WHERE lease=?")
        .bind(encrypted, id, s.account, s.balance.date, time, warning, lease),
    );
    const results = await db.batch(writes);
    return results.at(-1)?.meta.changes === 1;
  } catch (error) {
    if (error instanceof VaultLockedError) {
      await db.prepare("UPDATE ibkr SET lease=0 WHERE lease=?").bind(lease).run();
      throw error;
    }
    const message =
      error instanceof FlexError ? error.message : "Could not save the IBKR report. Previous data is unchanged.";
    const recorded = await db.prepare("UPDATE ibkr SET issue=?,lease=0 WHERE lease=?").bind(message, lease).run();
    if (!recorded.meta.changes) return false;
    throw new FlexError(message);
  }
}

export async function ibkr(request: Request, env: Env, role: Role) {
  if (role !== "owner") return fail("Only the household owner can manage IBKR.", 403);
  if (request.method === "POST") {
    const action = command.parse(await readBody(request));
    if (action.intent === "disconnect") await env.DB.prepare("DELETE FROM ibkr WHERE id=1").run();
    else {
      try {
        if (!(await syncIbkr(env, action.intent === "connect" ? action : undefined, request)))
          return fail("Check the connection or wait for the current sync to finish.", 409);
      } catch (error) {
        if (error instanceof FlexError) return fail(error.message, 422);
        throw error;
      }
    }
  }
  return Response.json(await status(env.DB));
}
