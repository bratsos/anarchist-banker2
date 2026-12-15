import { z } from "zod";
import { features, preferences, storedPreferences } from "../core/ai.ts";
import type { Feature, Usage } from "../core/ai.ts";
import { fail, InputError, readBody } from "./env.ts";
import type { Env } from "./env.ts";
import { catalog, routeFor } from "./catalog.ts";
import { openSecret, resolveVaultSecret, seal } from "./secrets.ts";

const command = z.discriminatedUnion("intent", [
  z.object({ intent: z.literal("remove") }),
  z.object({
    intent: z.literal("save"),
    key: z
      .string()
      .trim()
      .regex(/^sk-or-[a-zA-Z0-9_-]{12,224}$/, "Enter an OpenRouter API key.")
      .optional(),
    models: preferences,
  }),
]);

export async function userModels(db: D1Database, id: string) {
  const settings = await db
    .prepare("SELECT models FROM ai_settings WHERE userId=?")
    .bind(id)
    .first<string>("models");
  return settings ? storedPreferences.parse(JSON.parse(settings)) : null;
}

export async function aiSettings(request: Request, env: Env, id: string) {
  const db = env.DB;
  const action = command.parse(await readBody(request));
  if (action.intent === "remove") {
    await db.batch([
      db.prepare("DELETE FROM ai_settings WHERE userId=?").bind(id),
      db.prepare("DELETE FROM merchant_cache WHERE userId=? AND kind!='web'").bind(id),
    ]);
    return Response.json(null);
  }
  const selected = action.models;
  const enabled = (Object.keys(features) as Feature[]).filter((f) => selected[f]);
  let askName: string | undefined;
  if (enabled.length) {
    const routes = await catalog();
    for (const feature of enabled) {
      const id = selected[feature];
      if (id) routeFor(routes, id, feature);
    }
    if (selected.ask) askName = routes.get(selected.ask)?.name;
  }
  const settings = { ...selected, askName };
  const models = JSON.stringify(settings);
  if (action.key) {
    let response: Response;
    try {
      response = await fetch("https://openrouter.ai/api/v1/key", {
        headers: { Authorization: "Bearer " + action.key },
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(12000),
      });
      await response.body?.cancel();
    } catch {
      return fail("Could not reach OpenRouter. Try again later.", 502);
    }
    if (!response.ok)
      return fail(
        response.status === 401 || response.status === 403
          ? "OpenRouter rejected this key. Check it and try again."
          : "OpenRouter could not verify this key. Try again later.",
        422,
      );
    const vaultSecret = await resolveVaultSecret(env, db, request);
    const secret = await seal(vaultSecret, "openrouter/" + id, action.key);
    await db
      .prepare("INSERT OR REPLACE INTO ai_settings (userId,secret,models) VALUES(?,?,?)")
      .bind(id, secret, models)
      .run();
  } else {
    const result = await db.prepare("UPDATE ai_settings SET models=? WHERE userId=?").bind(models, id).run();
    if (!result.meta.changes) return fail("Enter an OpenRouter key to enable AI.");
  }
  return Response.json(settings);
}

export async function accessFor(env: Env, id: string, feature: Feature, request?: Request) {
  const row = await env.DB.prepare("SELECT secret,models FROM ai_settings WHERE userId=?")
    .bind(id)
    .first<{ secret: string; models: string }>();
  if (!row) throw new InputError("Add your own OpenRouter key in Settings first.");
  const model = storedPreferences.parse(JSON.parse(row.models))[feature];
  if (!model) throw new InputError("Enable this feature in AI settings first.");
  const route = routeFor(await catalog(), model, feature);
  const vaultSecret = await resolveVaultSecret(env, env.DB, request);
  try {
    const key = await openSecret(vaultSecret, "openrouter/" + id, row.secret);
    return { key, model, route, id, feature, db: env.DB, run: crypto.randomUUID() };
  } catch {
    throw new InputError("Enter your OpenRouter key again in Settings.");
  }
}
export type Access = Awaited<ReturnType<typeof accessFor>>;

export async function usage(db: D1Database, id: string, request: Request) {
  const value = new URL(request.url).searchParams.get("before");
  const before = value ? z.coerce.number().int().positive().parse(value) : Number.MAX_SAFE_INTEGER;
  const calls = await db
    .prepare(
      "SELECT id,feature,model,time,input,output,cost,source,status,duration,run FROM ai_call WHERE userId=? AND id<? ORDER BY id DESC LIMIT 100",
    )
    .bind(id, before)
    .all<Usage>();
  return Response.json(calls.results);
}
