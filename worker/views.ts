import { z } from "zod";
import { digest } from "../core/ledger.ts";
import { viewSchema } from "../core/views.ts";
import { readBody } from "./env.ts";

const change = z.union([
  z.strictObject({ save: viewSchema }),
  z.strictObject({ remove: z.hex().length(64) }),
]);

// Only the validated query is saved. It runs against the current ledger when opened.
export async function views(request: Request, db: D1Database, user: string) {
  if (request.method === "POST") {
    const action = change.parse(await readBody(request));
    if ("save" in action) {
      await db
        .prepare("INSERT OR IGNORE INTO saved_view (userId,id,body) VALUES (?,?,?)")
        .bind(user, digest(action.save), JSON.stringify(action.save))
        .run();
    } else {
      await db.prepare("DELETE FROM saved_view WHERE userId=? AND id=?").bind(user, action.remove).run();
    }
  }
  const { results } = await db
    .prepare("SELECT id,body FROM saved_view WHERE userId=? ORDER BY rowid DESC")
    .bind(user)
    .all<{ id: string; body: string }>();
  return Response.json(results.map(({ id, body }) => ({ id, view: viewSchema.parse(JSON.parse(body)) })));
}
