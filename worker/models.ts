import { AsyncLocalStorage } from "node:async_hooks";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import {
  calculateCost,
  createAIHelper,
  registerEvaluationProvider,
  registerModels,
  setLogger,
} from "@bratsos/workflow-engine";
import type { AICallLogger, CreateAICallInput, EvaluationQuestions } from "@bratsos/workflow-engine";
import { z } from "zod";
import { decisions, decisionKeys } from "../core/ai.ts";
import type { Access } from "./ai-settings.ts";
import { InputError } from "./env.ts";

// The registry is process-wide. Only public model descriptions live in it.
// A provider for each request keeps two members' credentials independent.
registerModels(
  Object.fromEntries(
    decisionKeys.map((id) => [
      id,
      {
        id,
        name: decisions[id].name,
        provider: "personal-router",
        inputCostPerMillion: decisions[id].input,
        outputCostPerMillion: 0,
        isEvaluationModel: true,
      },
    ]),
  ),
);
type Evaluation = {
  provider: ReturnType<typeof createOpenRouter>;
  usage?: Pick<Meter, "input" | "output" | "reported">;
};
const scoped = new AsyncLocalStorage<Evaluation>();
export function reportedPrice(metadata: unknown) {
  return z.object({ usage: z.object({ cost: z.number().nonnegative() }) }).safeParse(metadata).data?.usage
    .cost;
}
registerEvaluationProvider("personal-router", (id) => {
  const scope = scoped.getStore();
  if (!scope) throw new Error("No model provider for this request.");
  // AI SDK 7.1 wraps text in a parts array. The OpenRouter evaluation
  // provider expects the original single text state.
  const model = scope.provider.evaluationModel(id);
  return {
    specificationVersion: model.specificationVersion,
    supportedQuestionTypes: ["choice"],
    modelId: id,
    provider: model.provider,
    async doEvaluate(options) {
      const [part] = options.state;
      if (options.state.length !== 1 || part.type !== "text")
        throw new Error("Expected a single text input.");
      const questions = z
        .record(
          z.string(),
          z.object({
            type: z.literal("choice"),
            instructions: z.string(),
            criteria: z.record(z.string(), z.string()),
          }),
        )
        .parse(options.questions);
      const result = await model.doEvaluate({ ...options, questions, state: part.text });
      // Decisions may be billed even when the SDK rejects a malformed answer.
      scope.usage = {
        input: result.usage?.inputTokens ?? 0,
        output: result.usage?.outputTokens ?? 0,
        reported: reportedPrice(result.providerMetadata?.openrouter),
      };
      return result;
    },
  };
});

// Provider error payloads can echo input. Log only the result and usage below.
const quiet = () => undefined;
setLogger({ debug: quiet, info: quiet, warn: quiet, error: quiet });

export function providerFor(access: Access) {
  return createOpenRouter({
    apiKey: access.key,
    fetch: async (input, options) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      const chat = access.feature === "ask";
      const path = chat ? "/api/v1/chat/completions" : "/api/alpha/decisions";
      if (url.href !== "https://openrouter.ai" + path || typeof options?.body !== "string")
        throw new Error("Unexpected model endpoint.");
      // Set policy on the final serialized request for both SDKs, after all caller options.
      const body = z.looseObject({ model: z.literal(access.model) }).parse(JSON.parse(options.body));
      const { only, completionLimit } = access.route;
      if (!only.length) throw new Error("No ZDR provider.");
      body.provider = {
        zdr: true,
        data_collection: "deny",
        only,
        allow_fallbacks: false,
        ...(chat && { require_parameters: true }),
      };
      // Auto is the default. Some tool-capable providers reject an explicit tool_choice.
      if (body.tool_choice === "auto") delete body.tool_choice;
      if (chat && completionLimit) {
        body.max_completion_tokens = body.max_tokens;
        delete body.max_tokens;
      }
      return fetch(input, { ...options, body: JSON.stringify(body), cache: "no-store", redirect: "manual" });
    },
  });
}

export function modelError(error: unknown) {
  const code = z.object({ statusCode: z.number() }).safeParse(error);
  const status = code.success ? code.data.statusCode : 0;
  const message =
    status === 401
      ? "Check your OpenRouter key in Settings."
      : status === 402
        ? "OpenRouter credits are unavailable. Check your key’s limit."
        : status === 404 || status === 503
          ? "No compatible ZDR provider is available for this model. Try again or choose another model in Settings."
          : status === 429
            ? "OpenRouter is busy. Wait a minute before trying again."
            : "The model could not complete this request. Try another model in Settings.";
  return new InputError(message);
}

type Meter = {
  input: number;
  output: number;
  reported?: number;
  cached?: number;
  failed?: boolean;
  duration: number;
};
export async function record(access: Access, call: Meter) {
  const { model, db, id, feature, run } = access;
  const { input, output, duration, reported, cached } = call;
  const price = access.route.pricing;
  const estimate = !(input || output)
    ? null
    : access.feature !== "ask"
      ? calculateCost(model, input, output, cached).totalCost
      : price
        ? (input - (cached ?? 0)) * price.prompt +
          (cached ?? 0) * (price.input_cache_read ?? price.prompt) +
          output * price.completion
        : null;
  const cost = reported ?? estimate;
  const source = reported !== undefined ? "reported" : cost === null ? "unknown" : "estimated";
  const status = call.failed ? "failed" : "ok";
  await db
    .prepare(
      "INSERT INTO ai_call (userId,feature,model,time,input,output,cost,source,status,duration,run) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(id, feature, model, Date.now(), input, output, cost, source, status, duration, run)
    .run();
}

// Project the engine's log onto a small billing record. Never persist the
// prompt, provider response, transaction data or error text.
function callLogger(access: Access, scope: Evaluation): AICallLogger {
  function logCall(call: CreateAICallInput) {
    const metadata = z.object({ durationMs: z.number(), status: z.string().optional() }).parse(call.metadata);
    return record(access, {
      input: scope.usage?.input ?? call.inputTokens,
      output: scope.usage?.output ?? call.outputTokens,
      reported: scope.usage?.reported ?? call.reportedCost,
      duration: metadata.durationMs,
      failed: metadata.status === "error",
    });
  }
  return {
    logCall,
    async logBatchResults(_, calls) {
      for (const call of calls) await logCall(call);
    },
    async isRecorded(run) {
      return !!(await access.db
        .prepare("SELECT id FROM ai_call WHERE run=? AND userId=? LIMIT 1")
        .bind(run, access.id)
        .first());
    },
    async getStats(prefix) {
      const rows = await access.db
        .prepare(
          "SELECT model,count(*) calls,sum(input) inputTokens,sum(output) outputTokens,coalesce(sum(cost),0) cost FROM ai_call WHERE userId=? AND feature LIKE ? GROUP BY model",
        )
        .bind(access.id, prefix + "%")
        .all<{ model: string; calls: number; inputTokens: number; outputTokens: number; cost: number }>();
      return {
        totalCalls: rows.results.reduce((n, r) => n + r.calls, 0),
        totalCost: rows.results.reduce((n, r) => n + r.cost, 0),
        totalInputTokens: rows.results.reduce((n, r) => n + r.inputTokens, 0),
        totalOutputTokens: rows.results.reduce((n, r) => n + r.outputTokens, 0),
        perModel: Object.fromEntries(rows.results.map((r) => [r.model, r])),
      };
    },
  };
}

export async function decide(access: Access, state: string, questions: EvaluationQuestions) {
  const scope: Evaluation = { provider: providerFor(access) };
  const ai = createAIHelper(access.feature, callLogger(access, scope));
  let result;
  try {
    result = await scoped.run(scope, () =>
      ai.evaluate(access.model, { state, questions }, { maxRetries: 0, timeoutMs: 30000 }),
    );
  } catch (error) {
    await ai.flush().catch(quiet);
    throw modelError(error);
  }
  const writes = await ai.flush();
  if (writes.failed || writes.pending)
    throw new InputError("The call completed but usage could not be recorded.");
  if (Object.keys(questions).length !== Object.keys(result.answers).length)
    throw new InputError("The model returned incomplete choices.");
  return Object.fromEntries(
    Object.entries(questions).map(([id, spec]) => {
      const answer = result.answers[id];
      if (answer?.type !== "choice" || spec.type !== "choice" || !Object.hasOwn(spec.criteria, answer.choice))
        throw new InputError("The model returned an invalid choice.");
      return [id, answer];
    }),
  );
}
