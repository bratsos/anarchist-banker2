import { z } from "zod";
import { modelId } from "./ai.ts";
import { reportCall, toolPlan } from "./assistant.ts";
import { day } from "./model.ts";
import { viewSchema } from "./views.ts";

export const questionText = z.string().trim().min(1).max(1200);
export const chatPeriod = z.string().regex(/^(19|20|21)\d\d(-(0[1-9]|1[0-2]))?$/);
export const transactionQuery = z.strictObject({
  q: z.string().max(100).optional(),
  institution: reportCall.shape.institution,
  currency: reportCall.shape.currency,
  scope: z
    .enum([
      "income",
      "expense",
      "transfer",
      "refunds",
      "asset",
      "ignored",
      "review",
      "missing",
      "paired",
      "unmatched",
    ])
    .optional(),
  from: day.optional(),
  to: day.optional(),
  period: reportCall.shape.period,
});

// Save links and the instructions for drawing a chart, never raw tool results or rendered HTML.
const source = z.strictObject({
  label: z.string().min(1).max(120),
  count: z.number().int().nonnegative(),
  summary: z.string().max(4000).optional(),
  report: reportCall.optional(),
  filter: transactionQuery.extend({ movement: reportCall.shape.movement }).optional(),
  path: z
    .string()
    .regex(/^\/(?:plan|transfers|files|wealth|settings)(?:\?period=[\d-]+|#(?:rules|data))?$/)
    .optional(),
});
const chart = z.strictObject({
  view: viewSchema,
  requested: z.strictObject({ from: day, to: day }).optional(),
});
const common = { question: questionText, period: chatPeriod };
export const chatTurn = z.discriminatedUnion("type", [
  z.strictObject({ ...common, type: z.literal("lookup"), plan: toolPlan }),
  z
    .strictObject({
      ...common,
      type: z.literal("answer"),
      model: modelId.nullable(),
      text: z.string().min(1).max(24000).optional(),
      sources: z.array(source).max(64),
      views: z.array(chart).max(32),
    })
    .refine((t) => t.text || t.views.length || t.sources.some((s) => s.report)),
]);
export type Turn = z.infer<typeof chatTurn>;
export type Chat = { id: string; revision: number; turns: Turn[] };
export type ChatSummary = { id: string; title: string; period: string; updated: number; count: number };
