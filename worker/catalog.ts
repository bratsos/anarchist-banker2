import { z } from "zod";
import { decisions, decisionKeys, defaultAsk, modelId } from "../core/ai.ts";
import type { Feature, ModelCatalog } from "../core/ai.ts";
import { InputError } from "./env.ts";

const rate = z
  .string()
  .regex(/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/)
  .transform(Number)
  .pipe(z.number().nonnegative());
const identity = z.object({ model_id: modelId, tag: z.string().catch("") });
const endpoint = z.object({
  model_id: modelId,
  model_name: z.string().trim().min(1).max(200),
  tag: z.string().regex(/^[\w.-]+(?:\/[\w.-]+)*$/),
  status: z.number(),
  safety_retention: z.literal(false),
  supported_parameters: z.array(z.string()),
  supports_tool_choice: z.object({ required: z.boolean(), auto: z.boolean() }).nullish(),
  service_tier: z.string().nullish(),
  pricing: z
    .object({ prompt: rate, completion: rate, input_cache_read: rate.optional() })
    .optional()
    .catch(undefined),
});
type Endpoint = z.infer<typeof endpoint>;

function group(routes: Endpoint[]) {
  // Only opt into a special service tier when there is no standard endpoint.
  const ordinary = routes.filter((e) => !e.service_tier);
  const pool = ordinary.length ? ordinary : routes;
  const required = pool.filter(
    (e) => e.supports_tool_choice?.required && e.supported_parameters.includes("tool_choice"),
  );
  const selected = required.length ? required : pool;
  const first = selected[0];
  const price = first.pricing;
  const consistent =
    price &&
    selected.every(
      (e) =>
        e.pricing?.prompt === price.prompt &&
        e.pricing.completion === price.completion &&
        e.pricing.input_cache_read === price.input_cache_read,
    );
  return {
    id: first.model_id,
    name: first.model_name.replace(/^[^:]+:\s+/, "") || first.model_id,
    only: [...new Set(selected.map((e) => e.tag))],
    requireTools: required.length > 0,
    completionLimit: selected.every(
      (e) =>
        e.supported_parameters.includes("max_completion_tokens") &&
        !e.supported_parameters.includes("max_tokens"),
    ),
    pricing: consistent ? price : undefined,
  };
}
export function parseCatalog(body: unknown) {
  const groups = new Map<string, Endpoint[]>();
  const blocked = new Map<string, string[]>();
  const rows = z.object({ data: z.array(z.unknown()) }).parse(body).data;
  for (const row of rows) {
    const result = endpoint.safeParse(row);
    if (!result.success) {
      // Even a partial row can describe a retaining region. Don't allow its
      // parent tag to silently match it. Unknown region blocks this model.
      const route = identity.safeParse(row).data;
      if (route) {
        const tags = blocked.get(route.model_id) ?? [];
        tags.push(route.tag.toLowerCase());
        blocked.set(route.model_id, tags);
      }
      continue;
    }
    const e = result.data;
    const group = groups.get(e.model_id) ?? [];
    group.push(e);
    groups.set(e.model_id, group);
  }
  const models = new Map<string, ReturnType<typeof group>>();
  for (const [id, routes] of groups) {
    const decision = Object.hasOwn(decisions, id);
    // The ZDR feed also includes Safety Retention. A base tag can match a region
    // or variant, so never send a prefix that would include a retaining sibling.
    const unsafe = blocked.get(id) ?? [];
    const usable = routes.filter(
      (e) =>
        e.status === 0 &&
        !unsafe.some(
          (tag) => !tag || tag === e.tag.toLowerCase() || tag.startsWith(e.tag.toLowerCase() + "/"),
        ) &&
        (decision || (e.supported_parameters.includes("tools") && e.supports_tool_choice?.auto !== false)),
    );
    if (usable.length) models.set(id, group(usable));
  }
  return models;
}

export async function catalog() {
  try {
    const response = await fetch("https://openrouter.ai/api/v1/endpoints/zdr", {
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    });
    if (response.ok) {
      const models = parseCatalog(await response.json());
      if (models.size) return models;
    }
  } catch {
    // The catalog is public. Do not forward remote error bodies or use stale routing rules.
  }
  throw new InputError("Couldn’t verify OpenRouter’s ZDR providers. Try again later.");
}

type Catalog = Awaited<ReturnType<typeof catalog>>;

export function routeFor(models: Catalog, model: string, feature: Feature) {
  const result = models.get(model);
  const decision = Object.hasOwn(decisions, model);
  if (!result || decision !== (feature !== "ask"))
    throw new InputError(
      "No compatible ZDR provider for " +
        model +
        ". Choose another model or turn the feature off in Settings.",
    );
  return result;
}

export function choices(models: Catalog): ModelCatalog {
  const ask = Array.from(models.values())
    .filter((m) => !Object.hasOwn(decisions, m.id))
    .map(({ id, name }) => ({ id, name }))
    .sort(
      (a, b) =>
        Number(b.id === defaultAsk.id) - Number(a.id === defaultAsk.id) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    );
  return { ask, decisions: decisionKeys.filter((id) => models.has(id)) };
}
