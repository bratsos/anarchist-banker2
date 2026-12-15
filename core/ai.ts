import { z } from "zod";
import type { ToolPlan } from "./assistant.ts";
import type { DateRange, View } from "./views.ts";
import type { Filter } from "./ledger.ts";

// Decision models use a separate API. Ask models come from live endpoint capabilities.
export const decisions = {
  "cloudflare/clef-2": { name: "Clef 2", input: 0.24 },
  "cloudflare/clef-flash": { name: "Clef Flash", input: 0.038 },
  "typesafe/jev-1.13": { name: "Jev 1.13", input: 0.042 },
  "liquid/d1.3-ultra": { name: "Liquid D1.3 Ultra", input: 0.042 },
};
export type Decision = keyof typeof decisions;
export const decisionKeys = Object.keys(decisions) as Decision[];
export const modelId = z
  .string()
  .max(200)
  .regex(/^[~A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const chat = modelId.refine((id) => !Object.hasOwn(decisions, id)).nullable();
const decision = z.enum(decisionKeys).nullable();
export type ChatModel = { id: string; name: string };
export type ModelCatalog = { ask: ChatModel[]; decisions: Decision[] };
export const preferences = z
  .object({ ask: chat, columns: decision, categories: decision, recurring: decision })
  .strict();
export type Preferences = z.infer<typeof preferences>;
// The server supplies this label for display without a catalog lookup on every sign-in.
export const storedPreferences = preferences.extend({ askName: z.string().max(200).optional() });
export type Settings = z.infer<typeof storedPreferences>;
export type Feature = keyof Preferences;
export const features = {
  ask: "Ask Banker",
  columns: "Statement layouts",
  categories: "Categories",
  recurring: "Recurring payments",
} satisfies Record<Feature, string>;
export const defaultAsk = { id: "z-ai/glm-5.3-flash", name: "GLM 5.3 Flash" };
export const defaults: Preferences = {
  ask: defaultAsk.id,
  columns: "cloudflare/clef-2",
  categories: "cloudflare/clef-2",
  recurring: "cloudflare/clef-2",
};

export function askName(settings: Settings) {
  return settings.ask
    ? (settings.askName ?? (settings.ask === defaultAsk.id ? defaultAsk.name : settings.ask))
    : "Off";
}

export type Usage = {
  id: number;
  feature: Feature;
  model: string;
  time: number;
  input: number;
  output: number;
  cost: number | null;
  source: "reported" | "estimated" | "unknown";
  status: "ok" | "failed";
  duration: number;
  run: string;
};

export type Evidence = {
  label: string;
  count: number;
  summary?: string;
  report?: ToolPlan["calls"][number];
  view?: View;
  requested?: DateRange;
  filter?: Filter;
  path?: string;
};
// The client draws these results directly from its copy of the ledger.
export function isVisual(item: Evidence) {
  return !!item.view || item.report?.tool === "portfolio";
}

export type AgentEvent =
  | { type: "tool"; evidence: Evidence }
  | { type: "answer"; text: string }
  | { type: "error"; message: string };
