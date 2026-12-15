import { z } from "zod";
import { gzipSync, gunzipSync } from "node:zlib";
import { brokerGroup } from "../core/broker.ts";
import { categoryBatchSize, categoryGroups } from "../core/review.ts";
import { change, merchantMatch, posting, removal, schedule, upload } from "../core/model.ts";
import type { Book, Change, Statement } from "../core/model.ts";
import { categoryRule, documentId, makeLedger, normalized } from "../core/ledger.ts";
import { fail, InputError, readBody } from "./env.ts";
import type { Role } from "./env.ts";

// One statement is one D1 row. Most stay queryable as JSON. Large annual
// statements can exceed the 2 MB row limit even when their CSV fits easily.
export function encodeStatement(s: Statement) {
  const body = JSON.stringify(s);
  if (new TextEncoder().encode(body).length < 1_800_000) return body;
  const compressed = JSON.stringify(gzipSync(body).toString("base64"));
  if (compressed.length > 1_900_000) throw new InputError("This statement is too large. Use shorter date ranges.");
  return compressed;
}

function decodeStatement(body: string): Statement {
  const stored: unknown = JSON.parse(body);
  if (typeof stored === "string")
    return JSON.parse(gunzipSync(Uint8Array.from(atob(stored), (c) => c.charCodeAt(0))).toString()) as Statement;
  return stored as Statement;
}

export async function loadBook(db: D1Database): Promise<Book> {
  const [files, choices, rates] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT id,filename,imported,body FROM statement ORDER BY imported DESC,id"),
    db.prepare("SELECT body FROM decision ORDER BY type,id"),
    db.prepare("SELECT currency,date,rate FROM fx ORDER BY currency,date"),
  ]);
  const book: Book = { documents: [], changes: [], rates: {} };
  for (const { id, filename, imported, body } of files.results) {
    book.documents.push({
      id: String(id),
      filename: String(filename),
      imported: Number(imported),
      statement: decodeStatement(String(body)),
    });
  }
  for (const { body } of choices.results) book.changes.push(JSON.parse(String(body)) as Change);
  for (const row of rates.results) (book.rates[String(row.currency)] ??= {})[String(row.date)] = Number(row.rate);
  return book;
}

export async function updateBook(request: Request, db: D1Database, path: string, role: Role) {
  if (path === "/api/import" || path === "/api/cash") {
    const { filename, statement, replace } = upload
      .extend({ replace: z.string().length(64).optional() })
      .parse(await readBody(request, 16_000_000));
    if (statement.flex?.automatic) return fail("Use Settings to sync IBKR.");
    const ibkr = statement.kind === "broker" && statement.account.startsWith("IBKR ");
    let legacy: string | undefined;
    if (ibkr) {
      const { documents } = await loadBook(db);
      try {
        statement.holder = brokerGroup(documents, statement).holder;
        // Older PDF/CSV imports kept only the masked account number. Upgrade
        // only the exact report, including all its entries and positions.
        if (statement.brokerId && !statement.flex) {
          const masked = documentId({ ...statement, brokerId: undefined });
          if (documents.some((d) => d.id === masked)) legacy = masked;
        }
      } catch (error) {
        return fail(error instanceof Error ? error.message : "Check the owner in Sources.", 409);
      }
    }
    const id = documentId(statement);
    const body = encodeStatement(statement);
    if (legacy && path === "/api/import") {
      const result = await db
        .prepare(
          "UPDATE OR IGNORE statement SET id=?,body=? WHERE id=? AND NOT EXISTS (SELECT 1 FROM ibkr WHERE lease>?)",
        )
        .bind(id, body, legacy, Date.now())
        .run();
      if (!result.meta.changes) return fail("The broker records changed. Refresh and check Sources.", 409);
      return Response.json({ id, added: false });
    }
    if (path === "/api/cash") {
      if (!replace || !statement.manual) return fail("Choose an existing cash entry.");
      // A suggestion belongs to the receipt it described. Retain human notes
      // and matches on the cash ID, but release the old machine label atomically.
      const [updated] = await db.batch([
        db
          .prepare("UPDATE statement SET id=?,filename=?,body=? WHERE id=? AND json_extract(body,'$.manual')=?")
          .bind(id, filename, body, replace, statement.manual),
        db
          .prepare(
            "DELETE FROM decision WHERE type='label' AND json_extract(body,'$.cashSource')=? AND NOT EXISTS (SELECT 1 FROM statement WHERE id=?)",
          )
          .bind(replace, replace),
      ]);
      return updated.meta.changes
        ? Response.json({ id })
        : fail("This cash entry changed. Refresh and try again.", 409);
    }
    const saved = await db
      .prepare(
        "INSERT OR IGNORE INTO statement SELECT ?,?,?,? WHERE ?=0 OR NOT EXISTS (SELECT 1 FROM ibkr WHERE lease>?)",
      )
      .bind(id, filename, Date.now(), body, Number(ibkr), Date.now())
      .run();
    if (!saved.meta.changes) {
      const existing = await db.prepare("SELECT body FROM statement WHERE id=?").bind(id).first<string>("body");
      if (!existing) return fail("Wait for the current IBKR sync to finish, then import this report again.", 409);
      const savedStatement = decodeStatement(existing);
      if (savedStatement.holder !== statement.holder)
        return fail("Already imported under another owner. Check Sources before changing the owner.", 409);
      // The ID verifies the booked amounts and row order. Re-reading the
      // same source may supply a missing wallet amount or instrument name.
      let updated = false;
      if (statement.kind === "card") {
        for (const [i, row] of statement.entries.entries()) {
          const amount = row.originalAmount;
          if (!amount) continue;
          const savedRow = savedStatement.entries[i];
          const prior = savedRow.originalAmount;
          if (prior && (prior.currency !== amount.currency || prior.cents !== amount.cents))
            return fail("This top-up has a different original amount. Check both statements.", 409);
          if (!prior) {
            savedRow.originalAmount = amount;
            updated = true;
          }
        }
      }
      for (const [i, p] of (savedStatement.balance?.positions ?? []).entries()) {
        const name = statement.balance?.positions?.[i]?.instrumentName;
        if (name && !p.instrumentName) {
          p.instrumentName = name;
          updated = true;
        }
      }
      if (updated)
        await db
          .prepare("UPDATE statement SET body=? WHERE id=? AND body=?")
          .bind(encodeStatement(savedStatement), id, existing)
          .run();
    }
    return Response.json({ id, added: saved.meta.changes === 1 });
  }
  if (path === "/api/forget") {
    if (role !== "owner") return fail("Only the owner can remove a statement.", 403);
    const { id } = z.object({ id: z.string().length(64) }).parse(await readBody(request));
    const removed = await db
      .prepare("DELETE FROM statement WHERE id=? AND NOT EXISTS (SELECT 1 FROM ibkr WHERE source=?)")
      .bind(id, id)
      .run();
    if (!removed.meta.changes && (await db.prepare("SELECT 1 FROM ibkr WHERE source=?").bind(id).first()))
      return fail("Disconnect IBKR in Settings before removing its synced history.", 409);
    return Response.json({ ok: true });
  }
  if (path === "/api/undo") {
    const { type, id } = removal.parse(await readBody(request));
    if (type === "reporting" && role !== "owner")
      return fail("Only the owner can change reporting dates.", 403);
    await db.prepare("DELETE FROM decision WHERE type=? AND id=?").bind(type, id).run();
    return Response.json({ ok: true });
  }
  if (path === "/api/undo-categories") {
    const { suggestedAt, ids } = z
      .object({
        suggestedAt: z.int().positive(),
        ids: z.array(z.hex().length(64)).min(1).max(categoryBatchSize),
      })
      .parse(await readBody(request, 100_000));
    const result = await db
      .prepare(
        `DELETE FROM decision WHERE type='label' AND id IN (SELECT value FROM json_each(?))
         AND json_extract(body,'$.suggested')=1 AND json_extract(body,'$.suggestedAt')=?`,
      )
      .bind(JSON.stringify(ids), suggestedAt)
      .run();
    return Response.json({ removed: result.meta.changes });
  }
  if (path === "/api/categories") {
    const items = z
      .array(
        z.object({
          id: z.string().length(64),
          cashSource: z.hex().length(64).optional(),
          category: posting.shape.category.refine((name) => name !== "Uncategorised"),
          previous: posting.shape.category.optional(),
          research: merchantMatch.optional(),
        }),
      )
      .min(1)
      .max(categoryBatchSize)
      .parse(await readBody(request, 1_000_000));
    const book = await loadBook(db);
    const ledger = makeLedger(book);
    const selected = new Map(items.map((item) => [item.id, item]));
    const candidates = ledger.rows.filter((r) => selected.has(r.id));
    const labels: Change[] = [];
    const suggestedAt = Date.now();
    for (const { previous, rows } of categoryGroups(ledger, candidates)) {
      if (previous.length > 1) continue;
      for (const { id, cashSource } of rows) {
        const item = selected.get(id);
        if (!item || item.cashSource !== cashSource) continue;
        if (previous[0] !== item.previous && previous[0] !== item.category) continue;
        const category = categoryRule(book.changes, item.category)?.id ?? item.category;
        labels.push({
          type: "label",
          flow: "expense",
          id,
          category,
          cashSource,
          suggested: true,
          suggestedAt,
          research: item.research,
        });
      }
    }
    if (!labels.length) return Response.json({ applied: 0 });
    // One write for the whole review. A concurrent edit or replaced cash receipt wins.
    const saved = await db
      .prepare(
        `INSERT OR IGNORE INTO decision
         SELECT 'label', json_extract(value,'$.id'), value FROM json_each(?)
         WHERE json_extract(value,'$.cashSource') IS NULL
            OR EXISTS (SELECT 1 FROM statement WHERE id=json_extract(value,'$.cashSource'))`,
      )
      .bind(JSON.stringify(labels))
      .run();
    return Response.json({ applied: saved.meta.changes });
  }
  if (path === "/api/schedule") {
    const value = schedule.parse(await readBody(request));
    const saved = await db
      .prepare(
        "INSERT INTO decision SELECT 'plan',?,? WHERE NOT EXISTS (SELECT 1 FROM decision WHERE type IN ('plan','dismiss') AND id=?)",
      )
      .bind(value.id, JSON.stringify(value), value.id)
      .run();
    return saved.meta.changes
      ? Response.json({ ok: true })
      : fail("This suggestion was already reviewed. Refresh to see the current schedule.", 409);
  }
  if (path !== "/api/change") return fail("Unknown action.", 404);
  const c = change.parse(await readBody(request));
  if (c.type === "reporting" && role !== "owner")
    return fail("Only the owner can change reporting dates.", 403);
  if (c.type === "rule" && !normalized(c.contains)) return fail("Enter part of a merchant or description.");
  if (c.type === "pair") {
    const { byId } = makeLedger(await loadBook(db));
    const a = byId.get(c.id),
      b = byId.get(c.other);
    if (
      !a ||
      !b ||
      (a.currency === b.currency && a.cents !== -b.cents) ||
      a.pair ||
      b.pair ||
      a.ignored ||
      b.ignored ||
      a.account === b.account ||
      a.cents >= 0 ||
      b.cents <= 0
    ) {
      return fail("Choose an unmatched debit and credit in different accounts.");
    }
  }
  const save = db.prepare("INSERT OR REPLACE INTO decision VALUES (?,?,?)").bind(c.type, c.id, JSON.stringify(c));
  if (c.type === "unpair") {
    await db.batch([
      db
        .prepare("DELETE FROM decision WHERE type='pair' AND (id=? OR json_extract(body,'$.other')=?)")
        .bind(c.id, c.id),
      save,
    ]);
  } else await save.run();
  return Response.json({ ok: true });
}
