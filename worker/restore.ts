import { z } from "zod";
import { change, rates, upload } from "../core/model.ts";
import { documentId } from "../core/ledger.ts";
import { encodeStatement } from "./store.ts";
import { fail, readBody } from "./env.ts";
import type { Role } from "./env.ts";

const snapshot = z.object({
  version: z.literal(1),
  changes: z.array(change),
  documents: z.array(upload.extend({ id: z.string().length(64), imported: z.int().nonnegative() })),
  rates,
});

export async function restore(request: Request, db: D1Database, role: Role) {
  if (role !== "owner") return fail("Only the owner can restore a household.", 403);
  const backup = snapshot.parse(await readBody(request, 16_000_000));
  if (!backup.documents.length && !backup.changes.length)
    return fail("There are no statements or decisions in this backup.");
  const occupied = await db.prepare("SELECT id FROM statement UNION ALL SELECT id FROM decision LIMIT 1").first();
  if (occupied) return fail("Restore works in an empty household. Your existing entries are unchanged.", 409);
  // One D1 batch is a single transaction. Keep the statement bytes in
  // individual rows, and insert decisions and exchange rates as sets.
  const batch: D1PreparedStatement[] = [];
  for (const item of backup.documents) {
    if (documentId(item.statement) !== item.id) return fail("A statement does not match its saved identifier.");
    const body = encodeStatement(item.statement);
    batch.push(
      db.prepare("INSERT INTO statement VALUES (?,?,?,?)").bind(item.id, item.filename, item.imported, body),
    );
  }
  for (let i = 0; i < backup.changes.length; i += 200) {
    batch.push(
      db
        .prepare(
          `INSERT INTO decision SELECT json_extract(value,'$.type'), json_extract(value,'$.id'),value FROM json_each(?)`,
        )
        .bind(JSON.stringify(backup.changes.slice(i, i + 200))),
    );
  }
  for (const [unit, series] of Object.entries(backup.rates)) {
    batch.push(
      db
        .prepare("INSERT OR REPLACE INTO fx SELECT ?,key,value FROM json_each(?)")
        .bind(unit, JSON.stringify(series)),
    );
  }
  await db.batch(batch);
  return Response.json({ ok: true });
}
