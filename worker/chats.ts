import { z } from "zod";
import { chatTurn } from "../core/chat.ts";
import type { Chat, ChatSummary } from "../core/chat.ts";
import { fail, readBody } from "./env.ts";
import type { Env } from "./env.ts";
import { openSecret, resolveVaultSecret, seal } from "./secrets.ts";

const action = z.union([
  z.strictObject({ remove: z.uuid() }),
  z.strictObject({
    id: z.uuid(),
    revision: z.number().int().nonnegative(),
    index: z.number().int().nonnegative(),
    turn: chatTurn,
  }),
]);

export async function chats(request: Request, env: Env, user: string) {
  const { DB } = env;
  const secret = await resolveVaultSecret(env, DB, request);
  const purpose = (id: string, index: number) => `chat/${user}/${id}/${index}`;
  const read = async (id: string, index: number, body: string) =>
    chatTurn.parse(JSON.parse(await openSecret(secret, purpose(id, index), body)));
  const missing = () => fail("This chat is no longer available.", 404);
  if (request.method === "GET") {
    const key = new URL(request.url).searchParams.get("id");
    if (key !== null) {
      const id = z.uuid().parse(key);
      const { results } = await DB.prepare(
        "SELECT position,revision,body FROM chat_turn WHERE userId=? AND chatId=? ORDER BY position",
      )
        .bind(user, id)
        .all<{ position: number; revision: number; body: string }>();
      if (!results.length) return missing();
      const turns = await Promise.all(results.map((r) => read(id, r.position, r.body)));
      return Response.json({
        id,
        revision: Math.max(...results.map((r) => r.revision)),
        turns,
      } satisfies Chat);
    }
    const { results } = await DB.prepare(
      `SELECT chatId AS id, MAX(updated) AS updated, COUNT(*) AS count,
        MAX(CASE WHEN position=0 THEN body END) AS firstTurn
        FROM chat_turn WHERE userId=? GROUP BY chatId ORDER BY updated DESC, chatId`,
    )
      .bind(user)
      .all<{ id: string; updated: number; count: number; firstTurn: string }>();
    return Response.json(
      await Promise.all(
        results.map(async ({ id, updated, count, firstTurn }) => {
          const { question, period } = await read(id, 0, firstTurn);
          return { id, title: question, period, updated, count } satisfies ChatSummary;
        }),
      ),
    );
  }

  const change = action.parse(await readBody(request, 65536));
  if ("remove" in change) {
    const result = await DB.prepare("DELETE FROM chat_turn WHERE userId=? AND chatId=?")
      .bind(user, change.remove)
      .run();
    return result.meta.changes ? Response.json({ ok: true }) : missing();
  }

  // One atomic write appends a turn or updates a chart. A stale tab cannot overwrite
  // a newer answer, skip a position, or recreate a conversation after deletion.
  const { id, revision, index, turn } = change;
  const body = JSON.stringify(turn);
  const encrypted = await seal(secret, purpose(id, index), body);
  const result = await DB.prepare(
    `INSERT INTO chat_turn (userId,chatId,position,revision,updated,body)
     SELECT ?,?,?,?,?,? WHERE (SELECT COALESCE(MAX(revision),0)=? AND COUNT(*)>=?
       FROM chat_turn WHERE userId=? AND chatId=?)
     ON CONFLICT(userId,chatId,position) DO UPDATE SET
       revision=excluded.revision,updated=excluded.updated,body=excluded.body`,
  )
    .bind(user, id, index, revision + 1, Date.now(), encrypted, revision, index, user, id)
    .run();
  if (!result.meta.changes) {
    // A retry after a lost response is safe only for the identical write.
    const prior = await DB.prepare(
      "SELECT body FROM chat_turn WHERE userId=? AND chatId=? AND position=? AND revision=?",
    )
      .bind(user, id, index, revision + 1)
      .first<string>("body");
    if (!prior || (await openSecret(secret, purpose(id, index), prior)) !== body)
      return fail("This chat changed in another tab. Reopen it from History.", 409);
  }
  return Response.json({ revision: revision + 1 });
}
