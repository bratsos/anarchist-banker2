import { z } from "zod";
import { reportCall, runTool, validPeriod } from "../core/assistant.ts";
import { transactionQuery } from "../core/chat.ts";
import {
  budgetProgress,
  dueDates,
  occurrences,
  plans,
  portfolio,
  recurring,
} from "../core/finance.ts";
import { bankTable, learnLayout } from "../core/layout.ts";
import type { Mapping, Role as LayoutRole } from "../core/layout.ts";
import {
  categoryRule,
  digest,
  makeLedger,
  normalized,
  receipts,
  report,
  transferCoverage,
  walletSpending,
} from "../core/ledger.ts";
import type { Entry, Filter, Ledger } from "../core/ledger.ts";
import { accountName, change, schedule } from "../core/model.ts";
import type { Book, Change, Layout, Plan } from "../core/model.ts";
import { money, periodBounds, today } from "../core/money.ts";
import { canClassify, categoryBatchSize, categoryChoices, categoryGroups } from "../core/review.ts";
import { expenseCategories } from "../core/statements.ts";
import {
  breakdown,
  presentView,
  readView,
  sourceNotice,
  viewName,
  viewSchema,
  viewSummary,
} from "../core/views.ts";
import type { View } from "../core/views.ts";
import {
  DEFAULT_BATCH_LIMIT,
  DEFAULT_RETURN_PATHS,
  MAX_BATCH_LIMIT,
  MAX_SESSION_ITEMS,
  entryPayee,
  getJobById,
  getLatestActiveJob,
  getPendingJobCounts,
  loadPendingQueue,
  logAgentActivity,
  normalizePayeeKey,
  recordJobProgress,
} from "./ai-jobs.ts";
import type { AiJobKind, AiJobRecord, CategoryEntryRef } from "./ai-jobs.ts";
import type { Env, Role } from "./env.ts";
import {
  HANDOFF_WIDGET_URI,
  LAYOUT_PREVIEW_WIDGET_URI,
  MCP_APP_MIME_TYPE,
  RECURRING_WIDGET_URI,
  REVIEW_CATEGORIES_WIDGET_URI,
  VIEW_WIDGET_URI,
  renderHandoffWidgetHtml,
  renderLayoutPreviewWidgetHtml,
  renderRecurringWidgetHtml,
  renderReviewCategoriesWidgetHtml,
  renderViewWidgetHtml,
} from "./mcp-ui.ts";
import { currentQuotes } from "./rates.ts";
import { loadBook } from "./store.ts";

export type McpAuthProps = {
  userId: string;
  clientId?: string;
  clientName?: string;
  scope?: string;
};

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
};

type McpToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  _meta?: Record<string, unknown>;
};

type McpToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

type ToolContext = {
  env: Env;
  userId: string;
  role: Role;
  clientName?: string;
  origin: string;
};

const DEFAULT_PROTOCOL_VERSION = "2025-11-25";
const MAX_MCP_BODY_BYTES = 2_000_000;

const VIEW_META = {
  ui: { resourceUri: VIEW_WIDGET_URI, visibility: ["model", "app"] },
  "ui/resourceUri": VIEW_WIDGET_URI,
} as const;

const REVIEW_CATEGORIES_META = {
  ui: { resourceUri: REVIEW_CATEGORIES_WIDGET_URI, visibility: ["model", "app"] },
  "ui/resourceUri": REVIEW_CATEGORIES_WIDGET_URI,
} as const;

const LAYOUT_PREVIEW_META = {
  ui: { resourceUri: LAYOUT_PREVIEW_WIDGET_URI, visibility: ["model", "app"] },
  "ui/resourceUri": LAYOUT_PREVIEW_WIDGET_URI,
} as const;

const RECURRING_META = {
  ui: { resourceUri: RECURRING_WIDGET_URI, visibility: ["model", "app"] },
  "ui/resourceUri": RECURRING_WIDGET_URI,
} as const;

const APP_VISIBLE_META = {
  ui: { visibility: ["model", "app"] },
} as const;

const AVAILABLE_LAYOUT_ROLES = [
  "skip",
  "date",
  "description",
  "amount",
  "debit",
  "credit",
  "currency",
  "balance",
] as const;

const VALID_TABLES = [
  "sources",
  "transferCoverage",
  "wallets",
  "plans",
  "recurring",
  "rules",
  "balances",
  "holdings",
  "investments",
  "exchangeRates",
] as const;
type TableName = (typeof VALID_TABLES)[number];

const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "banker_open",
    description:
      "Open Anarchist Banker household metadata: accounts, ledger date span, allowed expense categories, pending AI review job counts (columns, categories, recurring), and concise workflow rules.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "household_brief",
    description:
      "Fast single-call household financial snapshot: net worth, monthly & yearly cashflow (income, spending, net), top spending categories, budget pace, broker portfolio summary, upcoming scheduled bills, and pending review counts. Call this FIRST for financial overview questions.",
    inputSchema: {
      type: "object",
      properties: {
        period: {
          type: "string",
          description:
            "Optional YYYY or YYYY-MM period to focus cashflow and budgets on (defaults to latest active month in the ledger).",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "show_view",
    description:
      "Build an interactive household finance view (monthly bar trend, category/merchant/account breakdown, matching receipts, and warnings) for spending, income, or refunds over an inclusive ISO date range. Default currency is CHF.",
    inputSchema: {
      type: "object",
      required: ["measure", "from", "to"],
      properties: {
        measure: {
          type: "string",
          enum: ["spending", "income", "refunds"],
          description: "Metric to summarize.",
        },
        from: {
          type: "string",
          pattern: "^\\d{4}-\\d{2}-\\d{2}$",
          description: "Inclusive start date (YYYY-MM-DD).",
        },
        to: {
          type: "string",
          pattern: "^\\d{4}-\\d{2}-\\d{2}$",
          description: "Inclusive end date (YYYY-MM-DD).",
        },
        subject: {
          type: "string",
          description: "Optional payee, category, or 'Supermarkets' filter.",
        },
        institution: {
          type: "string",
          description: "Optional bank/card/wallet institution substring.",
        },
        currency: {
          type: "string",
          pattern: "^[A-Z]{3}$",
          description: "Optional 3-letter currency code for original-currency entries without CHF conversion.",
        },
        only: { type: "string", description: "Optional sub-filter within subject." },
        omit: { type: "string", description: "Optional merchant or category to exclude." },
        excludeInstitution: { type: "string", description: "Optional institution to exclude." },
        versus: { type: "string", description: "Optional second subject to compare side-by-side." },
        blocks: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          items: {
            type: "string",
            enum: ["Trend", "Merchants", "Categories", "Accounts", "Table", "Entries"],
          },
          description: "Ordered visual blocks (defaults to ['Trend', 'Categories' or 'Merchants']).",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: VIEW_META,
  },
  {
    name: "reports",
    description:
      "Calculate any of Banker's 11 household reports: spending, income, refunds, categories, transactions, transfers, portfolio, balances, bills, budgets, or rates. Period accepts YYYY, YYYY-MM, or YYYY-MM-DD; omit period for latest balances, portfolio, or live rates.",
    inputSchema: {
      type: "object",
      required: ["tool"],
      properties: {
        tool: {
          type: "string",
          enum: [
            "spending",
            "income",
            "refunds",
            "categories",
            "transactions",
            "transfers",
            "portfolio",
            "balances",
            "bills",
            "budgets",
            "rates",
          ],
          description: "Report kind to compute.",
        },
        period: {
          type: "string",
          description: "Optional YYYY, YYYY-MM, or YYYY-MM-DD.",
        },
        search: { type: "string", description: "Optional payee, category, account, or ticker filter." },
        institution: { type: "string", description: "Optional institution substring." },
        currency: { type: "string", pattern: "^[A-Z]{3}$", description: "Optional 3-letter currency filter." },
        movement: {
          type: "string",
          enum: ["top-up", "payment", "exchange", "funding"],
          description: "Optional transfer movement filter (for tool='transfers').",
        },
        status: {
          type: "string",
          enum: ["paired", "unmatched"],
          description: "Optional transfer pairing status (for tool='transfers').",
        },
        direction: {
          type: "string",
          enum: ["income", "expense"],
          description: "Optional flow direction for bills/categories/transactions.",
        },
        repeating: {
          type: "boolean",
          description: "Optional filter for repeating schedules only (for tool='bills').",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "transactions",
    description:
      "Search actual ledger entries by text, institution, currency, scope, period, or inclusive date range. Paginated (default 15 rows per page, max 50) with original amount, CHF value, category, flow, note, and transfer partner.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Text search over payee, description, category, or account." },
        institution: { type: "string", description: "Filter by account/institution substring." },
        currency: { type: "string", pattern: "^[A-Z]{3}$", description: "3-letter currency code." },
        scope: {
          type: "string",
          enum: [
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
          ],
          description: "Optional entry scope filter.",
        },
        period: { type: "string", description: "Optional YYYY, YYYY-MM, or YYYY-MM-DD." },
        from: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Inclusive start date." },
        to: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Inclusive end date." },
        offset: { type: "integer", minimum: 0, description: "Pagination offset (default 0)." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Page size (default 15, max 50)." },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "records",
    description:
      "Inspect structured household tables (15 results/page): sources, transferCoverage, wallets, plans, recurring, rules, balances, holdings, investments, or exchangeRates.",
    inputSchema: {
      type: "object",
      required: ["table"],
      properties: {
        table: {
          type: "string",
          enum: [...VALID_TABLES],
          description: "Household table to inspect.",
        },
        search: {
          type: "string",
          description: "Optional exact ticker symbol (holdings/investments) or substring filter.",
        },
        period: { type: "string", description: "Optional YYYY, YYYY-MM, or YYYY-MM-DD." },
        history: { type: "boolean", description: "Set true to include historical balance/holding snapshots." },
        analyze: { type: "boolean", description: "Set true when analyzing holdings beyond simple listing." },
        offset: { type: "integer", minimum: 0, description: "Pagination offset (default 0)." },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "review_queue",
    description:
      "Fetch the next batch of pending AI review items ('categories', 'columns', or 'recurring'). Reads directly from D1 ai_job snapshots when available (fast even for 10k+ transactions). Respects batch caps (default 20, max 30 per call; max 40 per session).",
    inputSchema: {
      type: "object",
      required: ["kind"],
      properties: {
        kind: {
          type: "string",
          enum: ["categories", "columns", "recurring"],
          description: "Review queue kind to load.",
        },
        job_id: {
          type: "string",
          description: "Optional ai_job ID supplied by Anarchist Banker.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: MAX_BATCH_LIMIT,
          description: `Batch size (default ${DEFAULT_BATCH_LIMIT}, max ${MAX_BATCH_LIMIT}).`,
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "apply_categories",
    description:
      "Write verified expense categories back to Anarchist Banker (max 30 payees per call; recommend 20/call, max 40/session). Web-search ONLY unfamiliar/cryptic merchants first. Preserves user rules, supports 1-click Undo in Banker, updates job progress, and returns a clickable return_url.",
    inputSchema: {
      type: "object",
      required: ["reason", "items"],
      properties: {
        reason: {
          type: "string",
          minLength: 3,
          description: "Concise human-readable reason recorded in Banker's activity log.",
        },
        job_id: {
          type: "string",
          description: "Optional ai_job ID from review_queue(kind='categories').",
        },
        items: {
          type: "array",
          minItems: 1,
          maxItems: MAX_BATCH_LIMIT,
          items: {
            type: "object",
            required: ["payee", "category"],
            properties: {
              payee: { type: "string", description: "Payee name from review_queue(kind='categories')." },
              category: { type: "string", description: "Allowed household expense category name." },
              confidence: {
                type: "string",
                enum: ["high", "medium", "low"],
                description: "Optional classification confidence level.",
              },
              web_search_used: {
                type: "boolean",
                description: "Set true if you web-searched this merchant to confirm what it sells.",
              },
              note: {
                type: "string",
                description: "Optional brief note (e.g. verified business type).",
              },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: REVIEW_CATEGORIES_META,
  },
  {
    name: "save_layout",
    description:
      "Save a verified CSV/spreadsheet column mapping for an unknown bank statement job from review_queue(kind='columns'). Validates mapped column names against the job's headers, stores the result so Banker finishes importing immediately, and returns a clickable return_url.",
    inputSchema: {
      type: "object",
      required: ["reason", "job_id", "mapping"],
      properties: {
        reason: {
          type: "string",
          minLength: 3,
          description: "Concise human-readable reason recorded in Banker's activity log.",
        },
        job_id: {
          type: "string",
          description: "Job ID from review_queue(kind='columns').",
        },
        delimiter: {
          type: "string",
          description: "Optional CSV field delimiter (e.g. ',', ';', '\\t').",
        },
        date_format: {
          type: "string",
          description: "Optional booking date format (e.g. 'DD.MM.YYYY', 'YYYY-MM-DD', 'MM/DD/YYYY', 'dmy', 'ymd', 'mdy').",
        },
        mapping: {
          type: "object",
          required: ["date", "description"],
          properties: {
            date: { type: "string", description: "Exact header name for booking/posting date (NOT value date)." },
            description: { type: "string", description: "Exact header name for payment description/memo." },
            amount: { type: "string", description: "Exact header name for single signed amount column (omit if using debit+credit)." },
            debit: { type: "string", description: "Exact header name for outgoing money/debit column (use with credit)." },
            credit: { type: "string", description: "Exact header name for incoming money/credit column (use with debit)." },
            account: { type: "string", description: "Optional header name for account name/number." },
            currency: { type: "string", description: "Optional header name for 3-letter currency code." },
            reference: { type: "string", description: "Optional header name for bank transaction reference." },
            status: { type: "string", description: "Optional header name for settlement status." },
            balance: { type: "string", description: "Optional header name for running balance." },
          },
          additionalProperties: false,
        },
        note: {
          type: "string",
          description: "Optional brief note explaining how columns and formats were verified.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: LAYOUT_PREVIEW_META,
  },
  {
    name: "save_recurring",
    description:
      "Save recurring payment decisions ('track' for genuine fixed bills/subscriptions, 'ignore' for variable discretionary spending) back to Anarchist Banker. Writes undoable schedule/dismiss decisions to D1, updates job progress, and returns a clickable return_url.",
    inputSchema: {
      type: "object",
      required: ["reason", "items"],
      properties: {
        reason: {
          type: "string",
          minLength: 3,
          description: "Concise human-readable reason recorded in Banker's activity log.",
        },
        job_id: {
          type: "string",
          description: "Optional ai_job ID from review_queue(kind='recurring').",
        },
        items: {
          type: "array",
          minItems: 1,
          maxItems: MAX_BATCH_LIMIT,
          items: {
            type: "object",
            required: ["payee", "action"],
            properties: {
              payee: { type: "string", description: "Payee name from review_queue(kind='recurring')." },
              action: {
                type: "string",
                enum: ["track", "ignore"],
                description: "'track' to add as a recurring schedule; 'ignore' to dismiss discretionary spend.",
              },
              cadence: {
                type: "string",
                enum: ["weekly", "monthly", "quarterly", "yearly"],
                description: "Payment frequency (for action='track').",
              },
              typical_amount: {
                type: "number",
                description: "Typical positive payment amount in major currency units (e.g. 69.00).",
              },
              currency: {
                type: "string",
                pattern: "^[A-Z]{3}$",
                description: "3-letter currency code (e.g. CHF, EUR).",
              },
              category: { type: "string", description: "Optional category for this recurring payment." },
              note: { type: "string", description: "Optional concise explanation." },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: RECURRING_META,
  },
  {
    name: "undo_categories",
    description:
      "Safely revert the latest (or specified suggested_at) MCP-applied category batch in Anarchist Banker, returning only those AI-suggested labels back to Uncategorised without touching manual user rules or confirmed edits.",
    inputSchema: {
      type: "object",
      properties: {
        suggested_at: {
          type: "integer",
          minimum: 1,
          description: "Optional suggested_at timestamp returned by apply_categories. Omit to undo the latest AI-applied batch.",
        },
        job_id: {
          type: "string",
          description: "Optional ai_job ID associated with the category batch.",
        },
        reason: {
          type: "string",
          minLength: 3,
          description: "Optional concise reason recorded in Banker's activity log.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: APP_VISIBLE_META,
  },
] as const;

const BUILTIN_PROMPTS = [
  {
    name: "financial-brief",
    description: "Get a fast single-call household financial brief (net worth, cashflow, budgets, portfolio).",
    arguments: [{ name: "question", description: "Optional specific question to answer.", required: false }],
  },
  {
    name: "categorize-payees",
    description: "Categorize the next batch of uncategorized payees (web-searching only unfamiliar merchants).",
    arguments: [{ name: "job_id", description: "Optional Banker ai_job ID.", required: false }],
  },
  {
    name: "map-statement-columns",
    description: "Inspect headers and sample rows of a new bank statement and save its column mapping.",
    arguments: [{ name: "job_id", description: "Optional Banker ai_job ID.", required: false }],
  },
  {
    name: "review-recurring-bills",
    description: "Distinguish genuine fixed bills/subscriptions from variable discretionary spend.",
    arguments: [{ name: "job_id", description: "Optional Banker ai_job ID.", required: false }],
  },
] as const;

function corsHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID",
    "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
    "Cache-Control": "no-store",
    ...extra,
  };
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: corsHeaders({
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    }),
  });
}

function okResult(payload: Record<string, unknown>): McpToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function errorResult(message: string, details?: Record<string, unknown>): McpToolResult {
  const payload: Record<string, unknown> = { error: message, ...details };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stripNullish(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null && v !== "") out[k] = v;
  }
  return out;
}

function containsValue(value: unknown, query: string): boolean {
  if (typeof value === "string") return normalized(value).includes(query);
  return (
    !!value &&
    typeof value === "object" &&
    Object.entries(value).some(([key, v]) => key !== "id" && containsValue(v, query))
  );
}

function ledgerDefaults(ledger: Ledger): {
  todayDate: string;
  latestDate: string | null;
  firstDate: string | null;
  latestMonth: string;
  defaultYear: string;
  months: string[];
  activeCount: number;
} {
  const todayDate = today();
  let firstDate: string | null = null;
  let latestDate: string | null = null;
  let activeCount = 0;
  const monthSet = new Set<string>();
  for (const row of ledger.rows) {
    if (row.ignored) continue;
    activeCount++;
    if (!latestDate || row.date > latestDate) latestDate = row.date;
    if (!firstDate || row.date < firstDate) firstDate = row.date;
    monthSet.add(row.date.slice(0, 7));
  }
  const latestMonth = latestDate ? latestDate.slice(0, 7) : todayDate.slice(0, 7);
  const defaultYear = latestDate ? latestDate.slice(0, 4) : todayDate.slice(0, 4);
  const months = [...monthSet].sort();
  return { todayDate, latestDate, firstDate, latestMonth, defaultYear, months, activeCount };
}

function resolveCategoryName(input: string, allowed: readonly string[]): string | undefined {
  const trimmed = input.trim();
  if (!trimmed || trimmed.toLowerCase() === "uncategorised" || trimmed.toLowerCase() === "uncategorized") {
    return undefined;
  }
  const exact = allowed.find((c) => c === trimmed);
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  const ci = allowed.find((c) => c.toLowerCase() === lower);
  if (ci) return ci;
  const norm = normalized(trimmed);
  return norm ? allowed.find((c) => normalized(c) === norm) : undefined;
}

function resolveHeaderName(headers: string[], candidate: string): string | undefined {
  const trimmed = candidate.trim();
  const exact = headers.find((h) => h === trimmed);
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  const ci = headers.find((h) => h.toLowerCase() === lower);
  if (ci) return ci;
  const norm = normalized(trimmed);
  return norm ? headers.find((h) => normalized(h) === norm) : undefined;
}

function parseDateOrder(dateFormat: string): {
  order: Layout["dateOrder"];
  canonical: string;
} | null {
  const trimmed = dateFormat.trim();
  const upper = trimmed.toUpperCase();
  if (upper === "DMY" || /^D{1,2}[./-]M{1,2}[./-]Y{2,4}$/.test(upper)) {
    return { order: "dmy", canonical: upper === "DMY" ? "DD.MM.YYYY" : upper };
  }
  if (upper === "YMD" || /^Y{2,4}[./-]M{1,2}[./-]D{1,2}$/.test(upper)) {
    return { order: "ymd", canonical: upper === "YMD" ? "YYYY-MM-DD" : upper };
  }
  if (upper === "MDY" || /^M{1,2}[./-]D{1,2}[./-]Y{2,4}$/.test(upper)) {
    return { order: "mdy", canonical: upper === "MDY" ? "MM/DD/YYYY" : upper };
  }
  return null;
}

function normalizeConfidence(raw: unknown): "high" | "medium" | "low" {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw >= 0.8) return "high";
    if (raw >= 0.5) return "medium";
    return "low";
  }
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "high" || s === "medium" || s === "low") return s;
  return "medium";
}

function makeReturnUrl(origin: string, returnPath: string): string {
  const base = origin.replace(/\/+$/, "");
  const path = returnPath.startsWith("/") ? returnPath : "/" + returnPath;
  return base + path;
}

async function handleBankerOpen(ctx: ToolContext): Promise<McpToolResult> {
  const [book, pendingJobs] = await Promise.all([
    loadBook(ctx.env.DB),
    getPendingJobCounts(ctx.env, ctx.userId),
  ]);
  const ledger = makeLedger(book);
  const meta = ledgerDefaults(ledger);
  const wealth = portfolio(book, {});
  const categories = categoryChoices(ledger).sort();
  const liveUncategorized = categoryGroups(ledger, ledger.rows).length;

  const payload: Record<string, unknown> = {
    app: "Anarchist Banker",
    today: meta.todayDate,
    role: ctx.role,
    default_period: meta.defaultYear,
    latest_month: meta.latestMonth,
    ledger_span: {
      from: meta.firstDate,
      to: meta.latestDate,
      months: meta.months,
      total_entries: meta.activeCount,
      statements_count: book.documents.length,
    },
    accounts: wealth.accounts.map((a) => ({
      name: a.name,
      kind: a.kind,
      currency: a.currency,
      balance: a.balance ? money(a.balance.cents, a.currency) : null,
      balance_chf: a.chf !== null ? money(a.chf, "CHF") : null,
      as_of: a.balance?.date ?? a.latest,
    })),
    available_categories: categories,
    pending_jobs: {
      columns: pendingJobs.columns,
      categories: pendingJobs.categories,
      recurring: pendingJobs.recurring,
      live_uncategorized_payees: liveUncategorized,
      active_jobs: pendingJobs.jobs,
    },
    guidance: [
      "Call household_brief first for fast net worth, cashflow, budgets, and portfolio overviews in one call.",
      "Use review_queue(kind='columns' | 'categories' | 'recurring') before calling write tools.",
      `When categorizing payees, web-search ONLY unfamiliar/cryptic merchants, cap at ${DEFAULT_BATCH_LIMIT} payees/call and ${MAX_SESSION_ITEMS} payees/session.`,
      "Always include a concise 'reason' on write calls (apply_categories, save_layout, save_recurring) and share the returned return_url with the user.",
    ],
  };

  await logAgentActivity(ctx.env, {
    userId: ctx.userId,
    clientName: ctx.clientName,
    tool: "banker_open",
    reason: "Opened household overview",
    summary: `Loaded ${book.documents.length} statements, ${categories.length} categories, ${pendingJobs.jobs.length} active job(s)`,
    mutated: false,
  });
  return okResult(payload);
}

async function handleHouseholdBrief(
  ctx: ToolContext,
  rawArgs: Record<string, unknown>,
): Promise<McpToolResult> {
  const periodArg = typeof rawArgs.period === "string" ? rawArgs.period.trim() : undefined;
  if (periodArg && !validPeriod(periodArg)) {
    return errorResult("Invalid period. Use YYYY or YYYY-MM (e.g. '2026-11' or '2026').");
  }

  const [book, pendingJobs] = await Promise.all([
    loadBook(ctx.env.DB),
    getPendingJobCounts(ctx.env, ctx.userId),
  ]);
  const ledger = makeLedger(book);
  const meta = ledgerDefaults(ledger);
  const wealth = portfolio(book, {});

  const focusMonth =
    periodArg && periodArg.length >= 7 ? periodArg.slice(0, 7) : meta.latestMonth;
  const focusYear = periodArg ? periodArg.slice(0, 4) : focusMonth.slice(0, 4);

  const monthRep = report(ledger, focusMonth);
  const yearRep = report(ledger, focusYear);
  const budgetPeriod = periodArg && periodArg.length === 4 ? focusYear : focusMonth;
  const budgets = budgetProgress(ledger, book.changes, budgetPeriod);
  const activePlans = plans(book.changes);
  const monthBounds = periodBounds(focusMonth);
  const dueThisMonth = occurrences(activePlans, ledger, monthBounds.from, monthBounds.to);
  const liveUncategorized = categoryGroups(ledger, ledger.rows).length;
  const liveRecurring = recurring(ledger, book.changes, undefined, 3).length;

  const brokerAccounts = wealth.accounts.filter((a) => a.kind === "broker");
  const brokerTotalChf = brokerAccounts.reduce((sum, a) => sum + (a.chf ?? 0), 0);
  const allPositions = brokerAccounts
    .flatMap((a) =>
      (a.balance?.positions ?? []).map((p) => ({
        account: a.name,
        symbol: p.symbol,
        name: p.instrumentName,
        currency: p.currency,
        quantity: p.quantity,
        value_cents: p.baseValue ?? p.value,
        value: money(p.value, p.currency),
        cost: money(p.cost, p.currency),
      })),
    )
    .sort((a, b) => b.value_cents - a.value_cents);

  const formatTopCats = (rep: ReturnType<typeof report>) =>
    rep.categories.slice(0, 8).map((c) => ({
      category: c.name,
      amount: money(c.cents, "CHF"),
      cents: c.cents,
      share_pct: rep.spent > 0 ? Math.round((c.cents / rep.spent) * 1000) / 10 : 0,
    }));

  const payload: Record<string, unknown> = {
    today: meta.todayDate,
    focus_month: focusMonth,
    focus_year: focusYear,
    ledger_span: {
      from: meta.firstDate,
      to: meta.latestDate,
      months_count: meta.months.length,
      total_entries: meta.activeCount,
    },
    net_worth: {
      total_chf: money(wealth.total, "CHF"),
      total_cents: wealth.total,
      account_count: wealth.accounts.length,
      missing_valuations: wealth.missing,
      valuation_basis: "Saved statement-date exchange rates (call reports(tool='balances') for live FX quotes).",
      accounts: wealth.accounts.map((a) => ({
        name: a.name,
        kind: a.kind,
        currency: a.currency,
        balance: a.balance ? money(a.balance.cents, a.currency) : null,
        balance_chf: a.chf !== null ? money(a.chf, "CHF") : null,
        as_of: a.balance?.date ?? a.latest,
      })),
    },
    cashflow: {
      month: {
        period: focusMonth,
        available: monthRep.available,
        income: money(monthRep.income, "CHF"),
        spending: money(monthRep.spent, "CHF"),
        net: money(monthRep.net, "CHF"),
        expense_entries: monthRep.count,
        missing_rates: monthRep.missing,
        unpaired_transfers: monthRep.unmatched,
      },
      year: {
        period: focusYear,
        available: yearRep.available,
        income: money(yearRep.income, "CHF"),
        spending: money(yearRep.spent, "CHF"),
        net: money(yearRep.net, "CHF"),
        expense_entries: yearRep.count,
        missing_rates: yearRep.missing,
        unpaired_transfers: yearRep.unmatched,
      },
    },
    top_spending_categories: {
      month: formatTopCats(monthRep),
      year: formatTopCats(yearRep),
    },
    budget_pace: {
      period: budgetPeriod,
      available: budgets.available,
      budgets: budgets.budgets.map((b) => ({
        category: b.name,
        spent: money(b.spent, "CHF"),
        cap: money(b.cap, "CHF"),
        remaining: money(b.cap - b.spent, "CHF"),
        percent_used: b.cap > 0 ? Math.round((b.spent / b.cap) * 100) : 0,
        exceeded: b.spent > b.cap,
        missing_rates: b.missing,
      })),
    },
    portfolio_summary: {
      broker_count: brokerAccounts.length,
      total_chf: brokerAccounts.length ? money(brokerTotalChf, "CHF") : null,
      holdings_count: allPositions.length,
      top_holdings: allPositions.slice(0, 8).map((p) => ({
        account: p.account,
        symbol: p.symbol,
        name: p.name,
        currency: p.currency,
        quantity: p.quantity,
        value: p.value,
        cost: p.cost,
      })),
    },
    scheduled_bills: {
      active_schedules: activePlans.length,
      month_occurrences: dueThisMonth.length,
      matched_count: dueThisMonth.filter((d) => Boolean(d.entry)).length,
      items: dueThisMonth.slice(0, 8).map((d) => ({
        date: d.date,
        name: d.plan.name,
        amount: money(d.plan.cents, d.plan.currency),
        frequency: d.plan.frequency,
        status: d.entry ? "matched" : d.uncertain ? "ambiguous" : "expected",
      })),
    },
    pending_reviews: {
      uncategorized_payees: pendingJobs.categories || liveUncategorized,
      column_mappings: pendingJobs.columns,
      recurring_candidates: pendingJobs.recurring || liveRecurring,
      active_jobs: pendingJobs.jobs,
    },
  };

  await logAgentActivity(ctx.env, {
    userId: ctx.userId,
    clientName: ctx.clientName,
    tool: "household_brief",
    reason: `Fetched household brief for ${periodArg ?? focusMonth}`,
    summary: `Net worth ${money(wealth.total, "CHF")} · ${focusMonth} spent ${money(monthRep.spent, "CHF")} / income ${money(monthRep.income, "CHF")}`,
    mutated: false,
  });
  return okResult(payload);
}

async function handleShowView(
  ctx: ToolContext,
  rawArgs: Record<string, unknown>,
): Promise<McpToolResult> {
  const cleaned = stripNullish(rawArgs);
  if (!cleaned.blocks) {
    cleaned.blocks = ["Trend", cleaned.subject ? "Merchants" : "Categories"];
  }
  const parsed = viewSchema.safeParse(cleaned);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("; ");
    return errorResult("Invalid show_view parameters: " + msg);
  }

  const book = await loadBook(ctx.env.DB);
  const ledger = makeLedger(book);
  const plan: View = parsed.data;
  const { view, requested } = presentView(ledger, plan);
  const data = readView(ledger, view);
  const summary = viewSummary(data, view, requested);
  const title = viewName(view);

  const requestedBreakdowns = view.blocks.filter(
    (b): b is "Merchants" | "Categories" | "Accounts" =>
      b === "Merchants" || b === "Categories" || b === "Accounts",
  );
  const breakdownKinds =
    requestedBreakdowns.length > 0
      ? requestedBreakdowns
      : ([view.subject ? "Merchants" : "Categories"] as const);

  const groups = breakdownKinds.flatMap((by) =>
    breakdown(data.rows, view, by)
      .slice(0, 10)
      .map((g) => ({
        by,
        name: g.name,
        cents: g.total,
        amount: money(g.total, view.currency),
        count: g.rows.length,
      })),
  );

  const monthly = data.months.map(({ date, recorded, total, rows }, i) => {
    const cmp = data.other?.months[i];
    return {
      date,
      recorded,
      count: rows.length,
      cents: total,
      amount: rows.length ? money(total, view.currency) : null,
      comparison_cents: cmp?.rows.length ? cmp.total : undefined,
      comparison: cmp?.rows.length ? money(cmp.total, view.currency) : undefined,
    };
  });

  const entriesLimit = view.blocks.includes("Entries") ? 20 : 8;
  const entries = data.rows.slice(0, entriesLimit).map((r) => ({
    date: r.date,
    account: r.account,
    payee: entryPayee(r),
    description: r.description.slice(0, 160),
    category: r.category,
    amount: money(r.cents, r.currency),
    chf: money(r.chf, "CHF"),
  }));

  const warnings: string[] = [];
  if (data.reportingStart) warnings.push(`Reports start in ${data.reportingStart.slice(0, 7)}`);
  const absent = data.months.filter((m) => !m.recorded).length;
  if (absent) warnings.push(`${absent} month${absent === 1 ? "" : "s"} without records`);
  const gapNotice = sourceNotice(data);
  if (gapNotice) warnings.push(gapNotice);
  const skipped = data.missing.length + (data.other?.missing.length ?? 0);
  if (skipped) warnings.push(`${skipped} entries missing exchange rates`);
  if (data.unpaired.length) warnings.push(`${data.unpaired.length} unpaired transfer entries excluded`);

  const payload: Record<string, unknown> = {
    title,
    period: `${view.from} – ${view.to}`,
    view,
    summary,
    currency: view.currency ?? "CHF",
    total_cents: data.total,
    total_formatted: money(data.total, view.currency),
    ...(data.other
      ? {
          comparison_total_cents: data.other.total,
          comparison_total_formatted: money(data.other.total, view.currency),
        }
      : {}),
    count: data.rows.length,
    warnings,
    source_gaps: data.sourceGaps,
    monthly,
    groups,
    entries,
  };

  await logAgentActivity(ctx.env, {
    userId: ctx.userId,
    clientName: ctx.clientName,
    tool: "show_view",
    reason: `Rendered view ${title}`,
    summary: `${title} (${view.from}..${view.to}) · ${money(data.total, view.currency)} (${data.rows.length} rows)`,
    mutated: false,
  });
  return okResult(payload);
}

async function handleReports(
  ctx: ToolContext,
  rawArgs: Record<string, unknown>,
): Promise<McpToolResult> {
  const cleaned = stripNullish(rawArgs);
  const parsed = reportCall.safeParse(cleaned);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("; ");
    return errorResult("Invalid reports parameters: " + msg);
  }

  const book = await loadBook(ctx.env.DB);
  const ledger = makeLedger(book);
  const meta = ledgerDefaults(ledger);
  const needsQuotes = (parsed.data.tool === "balances" || parsed.data.tool === "rates") && !parsed.data.period;
  const quotes = needsQuotes ? await currentQuotes().catch(() => ({})) : {};
  const result = runTool(parsed.data, { book, ledger, quotes }, meta.defaultYear);

  const payload: Record<string, unknown> = {
    tool: result.tool,
    answer: result.answer,
    count: result.count,
    details: result.details ?? [],
    filter: result.filter,
    path: result.path,
    brokers: result.brokers?.map((b) => ({
      name: b.name,
      currency: b.currency,
      date: b.balance?.date,
      total: b.balance ? money(b.balance.cents, b.currency) : null,
      chf: b.chf !== null ? money(b.chf, "CHF") : null,
      positions: (b.balance?.positions ?? []).map((p) => ({
        symbol: p.symbol,
        name: p.instrumentName,
        currency: p.currency,
        quantity: p.quantity,
        price: p.price,
        value: money(p.value, p.currency),
        cost: money(p.cost, p.currency),
        chf_value: p.baseValue !== undefined ? money(p.baseValue, "CHF") : undefined,
      })),
    })),
  };

  await logAgentActivity(ctx.env, {
    userId: ctx.userId,
    clientName: ctx.clientName,
    tool: "reports",
    reason: `Ran ${parsed.data.tool} report`,
    summary: `${parsed.data.tool}: ${result.answer}`.slice(0, 240),
    mutated: false,
  });
  return okResult(payload);
}

async function handleTransactions(
  ctx: ToolContext,
  rawArgs: Record<string, unknown>,
): Promise<McpToolResult> {
  const cleaned = stripNullish(rawArgs);
  const offset =
    typeof cleaned.offset === "number" && Number.isFinite(cleaned.offset) && cleaned.offset >= 0
      ? Math.floor(cleaned.offset)
      : 0;
  const limit =
    typeof cleaned.limit === "number" && Number.isFinite(cleaned.limit) && cleaned.limit >= 1
      ? Math.min(50, Math.floor(cleaned.limit))
      : 15;
  const queryFields = { ...cleaned };
  delete queryFields.offset;
  delete queryFields.limit;
  const parsed = transactionQuery.safeParse(queryFields);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("; ");
    return errorResult("Invalid transactions parameters: " + msg);
  }

  const book = await loadBook(ctx.env.DB);
  const ledger = makeLedger(book);
  const meta = ledgerDefaults(ledger);
  const q = parsed.data;
  const filter: Filter = {
    ...q,
    period: q.period ?? (q.from || q.to ? undefined : meta.defaultYear),
  };
  const rows = receipts(ledger, filter);
  const scope = filter.scope;
  const excludedMissing =
    !filter.currency &&
    (scope === "income" || scope === "asset" || scope === "expense" || scope === "refunds")
      ? receipts(ledger, { ...filter, scope: "missing" }).filter((r) =>
          scope === "refunds" ? r.flow === "expense" && r.cents > 0 : r.flow === scope,
        ).length
      : 0;

  const entries = rows.slice(offset, offset + limit).map((r) => {
    const partner = r.pair ? ledger.byId.get(r.pair) : undefined;
    return {
      date: r.date,
      account: r.account,
      payee: entryPayee(r),
      description: r.description.slice(0, 160),
      merchant: r.merchant,
      category: r.category,
      flow: r.flow,
      amount: money(r.cents, r.currency),
      chf: money(r.chf, "CHF"),
      note: r.note,
      reviewed: Boolean(r.reviewed),
      suggested: Boolean(r.suggested),
      transfer: partner
        ? {
            account: partner.account,
            date: partner.date,
            amount: money(partner.cents, partner.currency),
          }
        : undefined,
      sourceCount: r.sources.length,
    };
  });

  const payload: Record<string, unknown> = {
    totalEntries: rows.length,
    excludedMissing,
    offset,
    limit,
    hasMore: offset + entries.length < rows.length,
    entries,
  };

  await logAgentActivity(ctx.env, {
    userId: ctx.userId,
    clientName: ctx.clientName,
    tool: "transactions",
    reason: "Searched ledger transactions",
    summary: `Returned ${entries.length} of ${rows.length} matching transactions`,
    mutated: false,
  });
  return okResult(payload);
}

async function handleRecords(
  ctx: ToolContext,
  rawArgs: Record<string, unknown>,
): Promise<McpToolResult> {
  const cleaned = stripNullish(rawArgs);
  const table = typeof cleaned.table === "string" ? (cleaned.table as TableName) : undefined;
  if (!table || !VALID_TABLES.includes(table)) {
    return errorResult(`Invalid table. Must be one of: ${VALID_TABLES.join(", ")}`);
  }

  const search = typeof cleaned.search === "string" ? cleaned.search : undefined;
  const at = typeof cleaned.period === "string" ? cleaned.period : undefined;
  if (at && !validPeriod(at)) {
    return errorResult("Invalid period. Use YYYY, YYYY-MM, or YYYY-MM-DD.");
  }
  const history = Boolean(cleaned.history);
  const offset =
    typeof cleaned.offset === "number" && Number.isFinite(cleaned.offset) && cleaned.offset >= 0
      ? Math.floor(cleaned.offset)
      : 0;

  const book = await loadBook(ctx.env.DB);
  const ledger = makeLedger(book);
  const meta = ledgerDefaults(ledger);
  const bounds = at ? periodBounds(at) : undefined;
  const matching = (date: string) => !at || date.startsWith(at);
  const query = normalized(search ?? "");

  function snapshots(a: ReturnType<typeof portfolio>["accounts"][number]) {
    if (history) return a.history.slice().reverse();
    return a.balance ? [a.balance] : [];
  }

  let rows: unknown[];
  switch (table) {
    case "transferCoverage":
      rows = transferCoverage(ledger, at ?? meta.defaultYear).map((g) => ({
        route: g.route,
        period: at ?? meta.defaultYear,
        matched: g.matched,
        total: g.total,
        matchedAmount: money(g.matchedCents, g.currency),
        unpairedAmount: money(g.cents - g.matchedCents, g.currency),
      }));
      break;
    case "wallets":
      rows = walletSpending(ledger, at ?? meta.defaultYear, book.documents).map((w) => ({
        account: w.account,
        period: at ?? meta.defaultYear,
        spending: money(w.cents, w.currency),
        entries: w.count,
        opening: w.opening === undefined ? null : money(w.opening, w.currency),
        closing: w.closing === undefined ? null : money(w.closing, w.currency),
        gapAfter: w.gapAfter,
        missingMonths: w.gaps,
        reconciled:
          w.opening === undefined || w.closing === undefined
            ? null
            : !w.conflict && w.opening + w.change === w.closing,
        change: money(w.change, w.currency),
        lines: w.lines.map((l) => ({
          label: l.label,
          count: l.count,
          change: money(l.cents, w.currency),
        })),
      }));
      break;
    case "sources":
      rows = book.documents
        .map(({ filename, statement: s }) => ({
          filename,
          account: accountName(s),
          kind: s.kind,
          currency: s.currency,
          entries: s.entries.length,
          skipped: s.skipped,
          from: s.balance?.from ?? s.entries.map((e) => e.date).sort()[0],
          through:
            s.balance?.date ??
            s.entries
              .map((e) => e.date)
              .sort()
              .at(-1),
        }))
        .filter(
          (s) =>
            !at ||
            ((!s.from || s.from.slice(0, at.length) <= at) &&
              (!s.through || s.through.slice(0, at.length) >= at)),
        );
      break;
    case "rules":
      rows = book.changes.filter(
        (c) => c.type === "rule" || c.type === "category" || c.type === "budget",
      );
      break;
    case "plans":
      rows = book.changes
        .filter((c): c is Plan => c.type === "plan")
        .filter((p) => !bounds || dueDates(p, bounds.from, bounds.to).length > 0)
        .map((p) => ({
          id: p.id,
          name: p.name,
          amount: money(p.cents, p.currency),
          currency: p.currency,
          frequency: p.frequency,
          first: p.first,
          end: p.end,
          match: p.match,
          note: p.note,
          proposed: Boolean(p.proposed),
        }));
      break;
    case "recurring":
      rows = recurring(ledger, book.changes, bounds?.to, 2)
        .filter((p) => !bounds || p.last >= bounds.from)
        .map((p) => ({
          id: p.id,
          name: p.name,
          amount: money(p.cents, p.currency),
          currency: p.currency,
          frequency: p.frequency,
          count: p.count,
          first: p.first,
          last: p.last,
        }));
      break;
    case "exchangeRates":
      rows = Object.entries(book.rates)
        .flatMap(([curr, dates]) =>
          Object.entries(dates)
            .filter(([d]) => matching(d))
            .map(([date, chfPerUnit]) => ({ date, currency: curr, chfPerUnit })),
        )
        .sort((a, b) => b.date.localeCompare(a.date));
      break;
    case "investments":
      rows = portfolio(book, {}).accounts.flatMap((a) =>
        a.events
          .filter((e) => matching(e.date))
          .map((e) => ({ account: a.name, ...e, id: undefined })),
      );
      break;
    case "holdings":
      rows = portfolio(book, {}, at)
        .accounts.filter((a) => a.kind === "broker")
        .flatMap((a) =>
          snapshots(a).flatMap((b) =>
            (b.positions ?? []).map((p) => ({
              date: b.date,
              account: a.name,
              symbol: p.symbol,
              name: p.instrumentName,
              currency: p.currency,
              quantity: p.quantity,
              price: p.price,
              value: money(p.value, p.currency),
              cost: money(p.cost, p.currency),
              statementValue: p.baseValue === undefined ? undefined : money(p.baseValue, a.currency),
              rateInferred: Boolean(p.inferredRate),
            })),
          ),
        );
      break;
    case "balances":
      rows = portfolio(book, {}, at).accounts.flatMap((a) =>
        snapshots(a).map((b) => {
          const { positions, products, ...snapshot } = b;
          return {
            account: a.name,
            kind: a.kind,
            currency: a.currency,
            formattedBalance: money(b.cents, a.currency),
            chfBalance: a.chf !== null ? money(a.chf, "CHF") : null,
            stockCount: positions?.length,
            products: products?.map((p) => ({
              name: p.name,
              amount: money(p.cents, a.currency),
              date: p.date,
            })),
            ...snapshot,
            investmentResult:
              b.opening !== undefined && b.netTransfers !== undefined
                ? money(b.cents - b.opening - b.netTransfers, a.currency)
                : undefined,
          };
        }),
      );
      break;
  }

  const found = query
    ? rows.filter((item) => {
        if (
          (table === "holdings" || table === "investments") &&
          item &&
          typeof item === "object" &&
          "symbol" in item &&
          typeof item.symbol === "string"
        ) {
          return normalized(item.symbol) === query;
        }
        return containsValue(item, query);
      })
    : rows;

  const payload: Record<string, unknown> = {
    table,
    total: found.length,
    offset,
    hasMore: offset + 15 < found.length,
    scope:
      table === "holdings" || table === "balances"
        ? history
          ? "All statement dates"
          : "Latest per account"
        : undefined,
    units:
      "cents, cost, commission, tax, fees, stocks, cash, opening, netTransfers, dividends are hundredths unless formatted with a currency.",
    records: found.slice(offset, offset + 15),
  };

  await logAgentActivity(ctx.env, {
    userId: ctx.userId,
    clientName: ctx.clientName,
    tool: "records",
    reason: `Queried ${table} table`,
    summary: `Queried ${table}: ${found.length} matching records`,
    mutated: false,
  });
  return okResult(payload);
}

async function handleReviewQueue(
  ctx: ToolContext,
  rawArgs: Record<string, unknown>,
): Promise<McpToolResult> {
  const kindRaw = typeof rawArgs.kind === "string" ? rawArgs.kind.trim().toLowerCase() : "";
  if (kindRaw !== "categories" && kindRaw !== "columns" && kindRaw !== "recurring") {
    return errorResult("Invalid kind. Expected one of: 'categories', 'columns', 'recurring'.");
  }
  const kind: AiJobKind = kindRaw;
  const jobId = typeof rawArgs.job_id === "string" && rawArgs.job_id.trim() ? rawArgs.job_id.trim() : undefined;
  const limit =
    typeof rawArgs.limit === "number" && Number.isFinite(rawArgs.limit)
      ? Math.min(MAX_BATCH_LIMIT, Math.max(1, Math.floor(rawArgs.limit)))
      : DEFAULT_BATCH_LIMIT;

  const queue = await loadPendingQueue(ctx.env, ctx.userId, kind, jobId, limit);
  const returnUrl = makeReturnUrl(ctx.origin, queue.returnPath);

  const instructionsByKind: Record<AiJobKind, string> = {
    categories:
      `Classify this batch of payees into one of allowed_categories. Web-search ONLY unfamiliar, cryptic, abbreviated, or regional/foreign merchants — skip web search for obvious well-known brands. Save via apply_categories (max ${DEFAULT_BATCH_LIMIT}/call, max ${MAX_SESSION_ITEMS}/session) with a clear reason, then direct the user back to return_url.`,
    columns:
      "Inspect headers, shapes, and sampleRows to identify delimiter, booking/posting date (NOT value date), date_format, description, and either a single signed amount OR separate debit + credit columns (plus currency/balance if present). Call save_layout with job_id and a clear reason, then direct the user back to return_url.",
    recurring:
      "Inspect amounts, dates, and day intervals for each candidate. Call save_recurring with action='track' (plus cadence and typical_amount) for genuine fixed bills/subscriptions, and action='ignore' for frequent variable discretionary spend. Then direct the user back to return_url.",
  };

  const payload: Record<string, unknown> = {
    kind: queue.kind,
    job_id: queue.jobId,
    status: queue.status,
    source: queue.source,
    batch_size: queue.batch.length,
    batch: queue.batch,
    total_remaining: queue.totalRemaining,
    total_items: queue.totalItems,
    processed_items: queue.processedItems,
    batch_budget_hint: {
      max_per_batch: queue.batchBudgetHint.maxPerBatch,
      max_per_session: queue.batchBudgetHint.maxPerSession,
      guidance: queue.batchBudgetHint.guidance,
    },
    ...(queue.categories ? { allowed_categories: queue.categories } : {}),
    ...(queue.existingRulesSummary?.length
      ? { existing_rules_summary: queue.existingRulesSummary }
      : {}),
    instructions: instructionsByKind[kind],
    return_url: returnUrl,
  };

  await logAgentActivity(ctx.env, {
    userId: ctx.userId,
    clientName: ctx.clientName,
    tool: "review_queue",
    reason: `Loaded ${kind} review queue`,
    summary: `Loaded ${queue.batch.length} ${kind} item(s) (${queue.totalRemaining} remaining, source=${queue.source})`,
    mutated: false,
  });
  return okResult(payload);
}

const applyCategoriesArgsSchema = z.object({
  reason: z.string().trim().min(3, "A descriptive 'reason' (>= 3 chars) is required.").max(500),
  job_id: z.string().trim().min(1).max(128).optional(),
  items: z
    .array(
      z.object({
        payee: z.string().trim().min(1).max(200),
        category: z.string().trim().min(1).max(120),
        confidence: z.union([z.string(), z.number()]).optional(),
        web_search_used: z.boolean().optional(),
        note: z.string().trim().max(380).optional(),
      }),
    )
    .min(1, "Provide at least one item in 'items'.")
    .max(MAX_BATCH_LIMIT, `At most ${MAX_BATCH_LIMIT} payees per call (recommended ${DEFAULT_BATCH_LIMIT}).`),
});

async function loadCategoryDecisions(db: D1Database): Promise<Change[]> {
  const { results } = await db
    .prepare("SELECT body FROM decision WHERE type='category'")
    .all<{ body: string }>();
  const out: Change[] = [];
  for (const row of results) {
    try {
      out.push(JSON.parse(row.body) as Change);
    } catch {
      // Ignore malformed legacy row if any.
    }
  }
  return out;
}

async function handleApplyCategories(
  ctx: ToolContext,
  rawArgs: Record<string, unknown>,
): Promise<McpToolResult> {
  const parsed = applyCategoriesArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("; ");
    return errorResult("Invalid apply_categories input: " + msg);
  }

  const { reason, job_id: jobIdInput, items } = parsed.data;
  const job: AiJobRecord | null = jobIdInput
    ? await getJobById(ctx.env, ctx.userId, jobIdInput)
    : await getLatestActiveJob(ctx.env, ctx.userId, "categories");

  const jobRecord = job && job.kind === "categories" ? job : null;

  type CategoryBucket = {
    payee: string;
    entries?: CategoryEntryRef[];
    count?: number;
    totalChf?: string;
    isInlineEdit?: boolean;
    existingSuggestedAt?: number;
  };

  // Map job items (if present) by normalized payee key to check for fast-path entry IDs.
  const jobItemsByKey = new Map<string, CategoryBucket>();
  const jobAllowedCategories: string[] = [];
  const completedPayeeKeys = new Set<string>();
  const priorResultObj = jobRecord ? asObject(jobRecord.result) : {};
  const priorLastSuggestedAt =
    typeof priorResultObj.lastSuggestedAt === "number" && Number.isFinite(priorResultObj.lastSuggestedAt)
      ? Math.trunc(priorResultObj.lastSuggestedAt)
      : undefined;

  if (jobRecord) {
    if (Array.isArray(jobRecord.payload.completedPayees)) {
      for (const p of jobRecord.payload.completedPayees) {
        if (typeof p === "string" && p.trim()) completedPayeeKeys.add(normalizePayeeKey(p));
      }
    }
    if (Array.isArray(jobRecord.payload.categories)) {
      for (const c of jobRecord.payload.categories) {
        if (typeof c === "string" && c.trim()) jobAllowedCategories.push(c.trim());
      }
    }
    if (Array.isArray(jobRecord.payload.items)) {
      for (const rawItem of jobRecord.payload.items) {
        const rec = asObject(rawItem);
        const name =
          typeof rec.payee === "string"
            ? rec.payee.trim()
            : typeof rec.name === "string"
              ? rec.name.trim()
              : "";
        if (!name) continue;
        const rawEntries = Array.isArray(rec.entries) ? rec.entries : [];
        const entries: CategoryEntryRef[] = [];
        for (const e of rawEntries) {
          const erec = asObject(e);
          if (typeof erec.id === "string" && erec.id.length === 64) {
            entries.push(
              typeof erec.cashSource === "string" && erec.cashSource.length === 64
                ? { id: erec.id, cashSource: erec.cashSource }
                : { id: erec.id },
            );
          }
        }
        const totalChf =
          typeof rec.totalChf === "string" && rec.totalChf.trim()
            ? rec.totalChf.trim()
            : typeof rec.totalAmount === "string" && rec.totalAmount.trim()
              ? rec.totalAmount.trim()
              : undefined;
        const count =
          typeof rec.count === "number" && Number.isFinite(rec.count) && rec.count > 0
            ? Math.floor(rec.count)
            : entries.length || undefined;
        jobItemsByKey.set(normalizePayeeKey(name), {
          payee: name,
          entries: entries.length ? entries : undefined,
          count,
          totalChf,
        });
      }
    }
  }

  const canUseFastPath =
    jobRecord !== null &&
    items.every((item) => {
      const hit = jobItemsByKey.get(normalizePayeeKey(item.payee));
      return Boolean(hit?.entries?.length);
    });

  let categoryChanges: Change[];
  let allowedCategories: string[];
  let ledgerByPayee: Map<string, CategoryBucket & { totalChfCents: number; entries: CategoryEntryRef[] }> | null = null;
  let ledgerSuggestedByPayee: Map<
    string,
    CategoryBucket & { totalChfCents: number; entries: CategoryEntryRef[] }
  > | null = null;
  let bookForFallback: Book | null = null;

  if (canUseFastPath) {
    categoryChanges = await loadCategoryDecisions(ctx.env.DB);
    const catSet = new Set<string>([...expenseCategories, ...jobAllowedCategories]);
    for (const c of categoryChanges) {
      if (c.type === "category") {
        catSet.add(c.id);
        if (c.rename) catSet.add(c.rename);
      }
    }
    allowedCategories = [...catSet];
  } else {
    bookForFallback = await loadBook(ctx.env.DB);
    const ledger = makeLedger(bookForFallback);
    categoryChanges = bookForFallback.changes;
    allowedCategories = [...new Set([...categoryChoices(ledger), ...jobAllowedCategories])];

    const suggestedAtByEntryId = new Map<string, number>();
    for (const c of bookForFallback.changes) {
      if (c.type === "label" && c.suggested && typeof c.suggestedAt === "number") {
        suggestedAtByEntryId.set(c.id, c.suggestedAt);
      }
    }

    ledgerByPayee = new Map();
    ledgerSuggestedByPayee = new Map();
    for (const row of ledger.rows) {
      if (ledger.start && row.date < ledger.start) continue;
      const payee = entryPayee(row);
      if (!payee) continue;
      const key = normalizePayeeKey(payee);
      const ref: CategoryEntryRef = row.cashSource
        ? { id: row.id, cashSource: row.cashSource }
        : { id: row.id };
      const rowChf = Math.abs(row.chf ?? row.cents);

      if (canClassify(row)) {
        const bucket = ledgerByPayee.get(key) ?? {
          payee,
          entries: [],
          totalChfCents: 0,
        };
        bucket.entries.push(ref);
        bucket.totalChfCents += rowChf;
        bucket.count = bucket.entries.length;
        bucket.totalChf = money(bucket.totalChfCents, "CHF");
        ledgerByPayee.set(key, bucket);
      } else if (
        row.flow === "expense" &&
        row.suggested &&
        !row.pair &&
        !row.movement &&
        !row.reviewed &&
        !row.ignored
      ) {
        const bucket = ledgerSuggestedByPayee.get(key) ?? {
          payee,
          entries: [],
          totalChfCents: 0,
          isInlineEdit: true,
        };
        bucket.entries.push(ref);
        bucket.totalChfCents += rowChf;
        bucket.count = bucket.entries.length;
        bucket.totalChf = money(bucket.totalChfCents, "CHF");
        const existingTs = suggestedAtByEntryId.get(row.id);
        if (existingTs && (!bucket.existingSuggestedAt || existingTs > bucket.existingSuggestedAt)) {
          bucket.existingSuggestedAt = existingTs;
        }
        ledgerSuggestedByPayee.set(key, bucket);
      }
    }
  }

  // First resolve all matched buckets so we can determine whether this is a pure inline edit
  // of existing AI-suggested labels (preserving the batch's suggestedAt for 1-click Undo).
  const matchedEntries: Array<{
    item: (typeof items)[number];
    resolvedName: string;
    sourceBucket: CategoryBucket & { entries: CategoryEntryRef[] };
    isInlineEdit: boolean;
  }> = [];
  const rejected: { payee: string; error: string }[] = [];

  for (const item of items) {
    const resolvedName = resolveCategoryName(item.category, allowedCategories);
    if (!resolvedName) {
      rejected.push({
        payee: item.payee,
        error: `Unknown category '${item.category}'. Allowed categories: ${allowedCategories.slice(0, 30).join(", ")}`,
      });
      continue;
    }

    const payeeKey = normalizePayeeKey(item.payee);
    let sourceBucket: CategoryBucket | undefined;
    let isInlineEdit = false;
    if (canUseFastPath) {
      sourceBucket = jobItemsByKey.get(payeeKey);
    } else {
      sourceBucket = ledgerByPayee?.get(payeeKey);
      if (!sourceBucket?.entries?.length) {
        const suggestedBucket = ledgerSuggestedByPayee?.get(payeeKey);
        if (suggestedBucket?.entries?.length) {
          sourceBucket = suggestedBucket;
          isInlineEdit = true;
        }
      }
    }

    if (!sourceBucket?.entries?.length) {
      rejected.push({
        payee: item.payee,
        error: `No uncategorized expense entries found for '${item.payee}'.`,
      });
      continue;
    }

    matchedEntries.push({
      item,
      resolvedName,
      sourceBucket: sourceBucket as CategoryBucket & { entries: CategoryEntryRef[] },
      isInlineEdit,
    });
  }

  if (matchedEntries.length === 0) {
    return errorResult("No categories could be applied.", { rejected });
  }

  const isPureInlineEdit = matchedEntries.every((m) => m.isInlineEdit);
  const reusedSuggestedAt = isPureInlineEdit
    ? (matchedEntries.find((m) => m.sourceBucket.existingSuggestedAt)?.sourceBucket.existingSuggestedAt ??
      priorLastSuggestedAt)
    : undefined;
  const suggestedAt = reusedSuggestedAt ?? Date.now();

  const labelsToInsert: Change[] = [];
  const applied: {
    payee: string;
    category: string;
    confidence: "high" | "medium" | "low";
    web_search_used: boolean;
    entry_count: number;
    count: number;
    total_chf?: string;
    note?: string;
  }[] = [];

  for (const { item, resolvedName, sourceBucket } of matchedEntries) {
    const canonicalCategoryId = categoryRule(categoryChanges, resolvedName)?.id ?? resolvedName;
    const confidence = normalizeConfidence(item.confidence);
    const note = item.note?.trim() ? item.note.trim().slice(0, 380) : undefined;

    for (const entry of sourceBucket.entries) {
      labelsToInsert.push(
        change.parse({
          type: "label",
          flow: "expense",
          id: entry.id,
          category: canonicalCategoryId,
          ...(entry.cashSource ? { cashSource: entry.cashSource } : {}),
          ...(note ? { note } : {}),
          suggested: true,
          suggestedAt,
        }),
      );
    }

    const entryCount = sourceBucket.entries.length;
    applied.push({
      payee: sourceBucket.payee,
      category: resolvedName,
      confidence,
      web_search_used: Boolean(item.web_search_used),
      entry_count: entryCount,
      count: sourceBucket.count ?? entryCount,
      ...(sourceBucket.totalChf ? { total_chf: sourceBucket.totalChf } : {}),
      ...(note ? { note } : {}),
    });
  }

  // Write real Banker label decisions: insert new labels and allow updating existing AI-suggested
  // labels (inline edits in MCP App), while NEVER overwriting manual user labels/rules.
  const chunkSize = Math.min(500, categoryBatchSize);
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < labelsToInsert.length; i += chunkSize) {
    const chunk = labelsToInsert.slice(i, i + chunkSize);
    statements.push(
      ctx.env.DB.prepare(
        `INSERT INTO decision (type, id, body)
         SELECT 'label', json_extract(value,'$.id'), value FROM json_each(?)
         WHERE json_extract(value,'$.cashSource') IS NULL
            OR EXISTS (SELECT 1 FROM statement WHERE id=json_extract(value,'$.cashSource'))
         ON CONFLICT(type, id) DO UPDATE SET body = excluded.body
         WHERE json_extract(decision.body, '$.suggested') = 1`,
      ).bind(JSON.stringify(chunk)),
    );
  }
  const batchResults = await ctx.env.DB.batch(statements);
  const entriesUpdated = batchResults.reduce((sum, r) => sum + (r.meta.changes ?? 0), 0);

  let updatedJob: AiJobRecord | null = null;
  if (jobRecord) {
    const priorAppliedRaw: unknown[] = Array.isArray(priorResultObj.applied)
      ? (priorResultObj.applied as unknown[])
      : [];
    const mergedByKey = new Map<string, unknown>();
    const order: string[] = [];
    for (const raw of priorAppliedRaw) {
      const rec = asObject(raw);
      const p = typeof rec.payee === "string" ? rec.payee.trim() : "";
      if (!p) continue;
      const k = normalizePayeeKey(p);
      if (!mergedByKey.has(k)) order.push(k);
      mergedByKey.set(k, raw);
    }
    let newlyCompletedCount = 0;
    for (const a of applied) {
      const k = normalizePayeeKey(a.payee);
      if (!completedPayeeKeys.has(k)) newlyCompletedCount++;
      if (!mergedByKey.has(k)) order.push(k);
      mergedByKey.set(k, a);
    }
    const mergedApplied = order.map((k) => mergedByKey.get(k)).slice(-200);
    const prevTotalUpdated = Number(priorResultObj.totalEntriesUpdated) || 0;

    updatedJob = await recordJobProgress(ctx.env, jobRecord.id, ctx.userId, {
      processedDelta: newlyCompletedCount,
      completedPayees: applied.map((a) => a.payee),
      result: {
        ...priorResultObj,
        lastSuggestedAt: suggestedAt,
        lastReason: reason,
        totalEntriesUpdated: isPureInlineEdit ? prevTotalUpdated : prevTotalUpdated + entriesUpdated,
        applied: mergedApplied,
      },
    });
  }

  let remainingItems = updatedJob?.remainingItems ?? 0;
  let totalItems = updatedJob?.totalItems ?? applied.length;
  let processedItems = updatedJob?.processedItems ?? applied.length;

  if (!updatedJob && bookForFallback) {
    const appliedKeys = new Set(applied.map((a) => normalizePayeeKey(a.payee)));
    const uncatCount = ledgerByPayee?.size ?? 0;
    if (isPureInlineEdit) {
      remainingItems = uncatCount;
      totalItems = uncatCount + applied.length;
      processedItems = applied.length;
    } else {
      remainingItems = Math.max(0, uncatCount - appliedKeys.size);
      totalItems = Math.max(uncatCount, applied.length);
      processedItems = applied.length;
    }
  }

  const returnPath = updatedJob?.returnPath ?? jobRecord?.returnPath ?? DEFAULT_RETURN_PATHS.categories;
  const returnUrl = makeReturnUrl(ctx.origin, returnPath);
  const webSearchCount = applied.filter((a) => a.web_search_used).length;
  const isComplete = remainingItems === 0;
  const sortedCategories = [...allowedCategories].sort((a, b) => a.localeCompare(b));

  const appliedItems = applied.map((a) => ({
    payee: a.payee,
    category: a.category,
    confidence: a.confidence,
    web_search_used: a.web_search_used,
    count: a.count,
    ...(a.total_chf ? { total_chf: a.total_chf } : {}),
    ...(a.note ? { note: a.note } : {}),
  }));

  const summary = isPureInlineEdit
    ? `Updated ${applied.length} payee categor${applied.length === 1 ? "y" : "ies"} (${entriesUpdated} entr${entriesUpdated === 1 ? "y" : "ies"})`
    : `Categorized ${applied.length} payee${applied.length === 1 ? "" : "s"} (${entriesUpdated} entr${entriesUpdated === 1 ? "y" : "ies"}${webSearchCount ? `, ${webSearchCount} web-searched` : ""})${remainingItems > 0 ? ` · ${remainingItems} remaining` : ""}`;

  const message = isComplete
    ? `All done! Categorized ${applied.length} payee${applied.length === 1 ? "" : "s"} (${entriesUpdated} entries). Return to Anarchist Banker to review or undo: ${returnUrl}`
    : `Batch saved — ${applied.length} payee${applied.length === 1 ? "" : "s"} categorized (${entriesUpdated} entries), ${remainingItems} remaining. Return to Anarchist Banker to launch the next fresh batch: ${returnUrl}`;

  await logAgentActivity(ctx.env, {
    userId: ctx.userId,
    clientName: ctx.clientName,
    tool: "apply_categories",
    reason,
    summary,
    mutated: true,
    undoRef: JSON.stringify({
      type: "undo-categories",
      suggestedAt,
      entryCount: entriesUpdated,
    }),
  });

  return okResult({
    kind: "categories",
    job_id: updatedJob?.id ?? jobRecord?.id ?? null,
    status: isComplete ? "completed" : "in_progress",
    title: isComplete
      ? "All done! Categories saved"
      : `Batch saved (${processedItems} / ${totalItems} done)`,
    message,
    summary,
    applied,
    applied_items: appliedItems,
    available_categories: sortedCategories,
    rejected,
    entries_updated: entriesUpdated,
    suggested_at: suggestedAt,
    processed_items: processedItems,
    total_items: totalItems,
    remaining_items: remainingItems,
    undo_supported: true,
    undo_available: true,
    return_url: returnUrl,
    next_step: isComplete
      ? `Tell the user "All done! Return to Anarchist Banker" and provide the clickable return_url.`
      : `If you have processed fewer than ${MAX_SESSION_ITEMS} payees in this chat, you may fetch one more batch of up to ${DEFAULT_BATCH_LIMIT} via review_queue(kind='categories'). Otherwise stop now and tell the user to return to Anarchist Banker (${returnUrl}) to launch the next fresh batch.`,
  });
}

const undoCategoriesArgsSchema = z.object({
  suggested_at: z.number().int().positive().optional(),
  job_id: z.string().trim().min(1).max(128).optional(),
  reason: z.string().trim().min(3).max(500).optional(),
});

async function handleUndoCategories(
  ctx: ToolContext,
  rawArgs: Record<string, unknown>,
): Promise<McpToolResult> {
  const parsed = undoCategoriesArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("; ");
    return errorResult("Invalid undo_categories input: " + msg);
  }

  const { suggested_at: suggestedAtInput, job_id: jobIdInput, reason: reasonInput } = parsed.data;
  const effectiveReason = reasonInput ?? "Reverted latest MCP-applied category batch";

  const job: AiJobRecord | null = jobIdInput
    ? await getJobById(ctx.env, ctx.userId, jobIdInput)
    : await getLatestActiveJob(ctx.env, ctx.userId, "categories");
  const jobRecord = job && job.kind === "categories" ? job : null;

  let targetSuggestedAt = suggestedAtInput;
  if (!targetSuggestedAt && jobRecord) {
    const resObj = asObject(jobRecord.result);
    if (typeof resObj.lastSuggestedAt === "number" && Number.isInteger(resObj.lastSuggestedAt) && resObj.lastSuggestedAt > 0) {
      targetSuggestedAt = resObj.lastSuggestedAt;
    }
  }
  if (!targetSuggestedAt) {
    const latestRow = await ctx.env.DB.prepare(
      `SELECT MAX(CAST(json_extract(body, '$.suggestedAt') AS INTEGER)) AS latest
       FROM decision
       WHERE type='label'
         AND json_extract(body, '$.suggested')=1
         AND json_extract(body, '$.suggestedAt') IS NOT NULL`,
    ).first<{ latest: number | null }>();
    if (typeof latestRow?.latest === "number" && latestRow.latest > 0) {
      targetSuggestedAt = latestRow.latest;
    }
  }

  if (!targetSuggestedAt) {
    return errorResult("No MCP-applied category batch found to undo.");
  }

  const { results: matchingRows } = await ctx.env.DB.prepare(
    `SELECT id FROM decision
     WHERE type='label'
       AND json_extract(body,'$.suggested')=1
       AND json_extract(body,'$.suggestedAt')=?`,
  )
    .bind(targetSuggestedAt)
    .all<{ id: string }>();

  const ids = matchingRows.map((r) => r.id).filter((id) => typeof id === "string" && id.length === 64);
  let removed = 0;

  if (ids.length > 0) {
    // Reuse the exact same suggestedAt + suggested=1 deletion predicate as /api/undo-categories in worker/store.ts.
    const chunkSize = Math.min(500, categoryBatchSize);
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize);
      statements.push(
        ctx.env.DB.prepare(
          `DELETE FROM decision
           WHERE type='label'
             AND id IN (SELECT value FROM json_each(?))
             AND json_extract(body,'$.suggested')=1
             AND json_extract(body,'$.suggestedAt')=?`,
        ).bind(JSON.stringify(chunk), targetSuggestedAt),
      );
    }
    const batchResults = await ctx.env.DB.batch(statements);
    removed = batchResults.reduce((sum, r) => sum + (r.meta.changes ?? 0), 0);
  }

  const returnPath = jobRecord?.returnPath ?? DEFAULT_RETURN_PATHS.categories;
  const returnUrl = makeReturnUrl(ctx.origin, returnPath);
  const summary =
    removed > 0
      ? `Reverted ${removed} AI-suggested category label${removed === 1 ? "" : "s"} (batch ${targetSuggestedAt})`
      : `No AI-suggested category labels remained to undo for batch ${targetSuggestedAt}`;

  await logAgentActivity(ctx.env, {
    userId: ctx.userId,
    clientName: ctx.clientName,
    tool: "undo_categories",
    reason: effectiveReason,
    summary,
    mutated: removed > 0,
  });

  return okResult({
    kind: "categories",
    undone: removed > 0,
    removed,
    suggested_at: targetSuggestedAt,
    job_id: jobRecord?.id ?? null,
    return_url: returnUrl,
    summary,
    message:
      removed > 0
        ? `Undid ${removed} AI-suggested category label${removed === 1 ? "" : "s"}. They are back in Uncategorised.`
        : "No AI-suggested category labels remained to undo for that batch.",
  });
}

const saveLayoutArgsSchema = z.object({
  reason: z.string().trim().min(3, "A descriptive 'reason' (>= 3 chars) is required.").max(500),
  job_id: z.string().trim().min(1).max(128).optional(),
  draft_id: z.string().trim().min(1).max(128).optional(),
  delimiter: z.string().max(8).optional(),
  date_format: z.string().trim().max(32).optional(),
  mapping: z.object({
    date: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(80),
    amount: z.string().trim().min(1).max(80).optional(),
    debit: z.string().trim().min(1).max(80).optional(),
    credit: z.string().trim().min(1).max(80).optional(),
    account: z.string().trim().min(1).max(80).optional(),
    currency: z.string().trim().min(1).max(80).optional(),
    reference: z.string().trim().min(1).max(80).optional(),
    status: z.string().trim().min(1).max(80).optional(),
    balance: z.string().trim().min(1).max(80).optional(),
  }),
  note: z.string().trim().max(380).optional(),
});

async function handleSaveLayout(
  ctx: ToolContext,
  rawArgs: Record<string, unknown>,
): Promise<McpToolResult> {
  const parsed = saveLayoutArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("; ");
    return errorResult("Invalid save_layout input: " + msg);
  }

  const { reason, job_id, draft_id, delimiter, date_format, mapping, note } = parsed.data;
  const targetJobId = job_id ?? draft_id;
  const job = targetJobId
    ? await getJobById(ctx.env, ctx.userId, targetJobId)
    : await getLatestActiveJob(ctx.env, ctx.userId, "columns");

  if (!job || job.kind !== "columns") {
    return errorResult(
      targetJobId
        ? `Column-mapping job '${targetJobId}' not found.`
        : "No pending column-mapping job found. Upload an unknown bank statement in Anarchist Banker first.",
    );
  }

  const headers = Array.isArray(job.payload.headers)
    ? job.payload.headers.filter((h): h is string => typeof h === "string")
    : [];
  if (headers.length < 2) {
    return errorResult("This column-mapping job does not contain valid headers.");
  }

  const hasSplit = Boolean(mapping.debit || mapping.credit);
  if (hasSplit) {
    if (mapping.amount || !mapping.debit || !mapping.credit) {
      return errorResult(
        "Provide either mapping.amount (single signed column) OR both mapping.debit and mapping.credit (never mixed).",
      );
    }
  } else if (!mapping.amount) {
    return errorResult("Provide either mapping.amount OR both mapping.debit and mapping.credit.");
  }

  let parsedDateOrder: Layout["dateOrder"] | undefined;
  let canonicalDateFormat: string | undefined;
  if (date_format) {
    const parsedDate = parseDateOrder(date_format);
    if (!parsedDate) {
      return errorResult(
        `Unrecognized date_format '${date_format}'. Use e.g. 'DD.MM.YYYY', 'YYYY-MM-DD', 'MM/DD/YYYY', 'dmy', 'ymd', or 'mdy'.`,
      );
    }
    parsedDateOrder = parsedDate.order;
    canonicalDateFormat = parsedDate.canonical;
  }

  const rolePairs: Array<[keyof typeof mapping, LayoutRole]> = [
    ["date", "Date"],
    ["description", "Description"],
    ["amount", "Amount"],
    ["debit", "Debit"],
    ["credit", "Credit"],
    ["account", "Account"],
    ["currency", "Currency"],
    ["reference", "Reference"],
    ["status", "Status"],
    ["balance", "Balance"],
  ];

  const resolvedMapping: Record<string, string> = {};
  const coreMapping: Mapping = {};
  const usedIndices = new Set<number>();

  for (const [inputKey, roleKey] of rolePairs) {
    const candidate = mapping[inputKey];
    if (!candidate) continue;
    const header = resolveHeaderName(headers, candidate);
    if (!header) {
      return errorResult(
        `Header '${candidate}' for mapping.${inputKey} was not found in job headers. Available headers: ${headers.join(", ")}`,
      );
    }
    const idx = headers.indexOf(header);
    if (usedIndices.has(idx)) {
      return errorResult(`Header '${header}' cannot be mapped to multiple roles.`);
    }
    usedIndices.add(idx);
    resolvedMapping[inputKey] = header;
    coreMapping[roleKey] = idx;
  }

  // Attempt to construct and persist a household Layout decision when sample rows & headings pass Banker's layout engine.
  let savedLayout: Layout | null = null;
  const rawSampleRows = Array.isArray(job.payload.sampleRows)
    ? job.payload.sampleRows.filter(
        (r): r is string[] => Array.isArray(r) && r.length === headers.length,
      )
    : [];
  const sourceKind = job.payload.source === "pdf" ? "pdf" : "sheet";

  if (rawSampleRows.length > 0) {
    try {
      const table = bankTable([headers, ...rawSampleRows], sourceKind);
      savedLayout = learnLayout(table, coreMapping, parsedDateOrder);
      await ctx.env.DB.prepare("INSERT OR REPLACE INTO decision VALUES ('layout', ?, ?)")
        .bind(savedLayout.id, JSON.stringify(savedLayout))
        .run();
    } catch {
      // Sample rows may be anonymized or missing dates; still return validated mapping to browser!
      savedLayout = null;
    }
  }

  const effectiveDelimiter =
    delimiter ??
    (typeof job.payload.delimiterHint === "string"
      ? job.payload.delimiterHint
      : sourceKind === "pdf"
        ? "pdf"
        : undefined);
  const fileName = typeof job.payload.fileName === "string" ? job.payload.fileName : "statement";
  const resolvedDateOrder = parsedDateOrder ?? savedLayout?.dateOrder;
  const effectiveDateFormat =
    canonicalDateFormat ??
    (resolvedDateOrder === "ymd"
      ? "YYYY-MM-DD"
      : resolvedDateOrder === "mdy"
        ? "MM/DD/YYYY"
        : resolvedDateOrder === "dmy"
          ? "DD.MM.YYYY"
          : undefined);
  const sampleRowsForPreview: string[][] = rawSampleRows.length
    ? rawSampleRows.slice(0, 5)
    : Array.isArray(job.payload.sampleRows)
      ? job.payload.sampleRows
          .filter((r): r is string[] => Array.isArray(r))
          .slice(0, 5)
          .map((r) => headers.map((_, idx) => String(r[idx] ?? "")))
      : [];

  const resultPayload = {
    mapping: resolvedMapping,
    columnMapping: coreMapping,
    ...(effectiveDelimiter ? { delimiter: effectiveDelimiter } : {}),
    ...(effectiveDateFormat ? { dateFormat: effectiveDateFormat, date_format: effectiveDateFormat } : {}),
    ...(resolvedDateOrder ? { dateOrder: resolvedDateOrder, date_order: resolvedDateOrder } : {}),
    ...(savedLayout ? { layoutId: savedLayout.id, layout: savedLayout } : {}),
    ...(note ? { note } : {}),
    reason,
    savedAt: new Date().toISOString(),
  };

  const updatedJob = await recordJobProgress(ctx.env, job.id, ctx.userId, {
    processedDelta: job.status === "completed" ? 0 : 1,
    status: "completed",
    result: resultPayload,
  });

  const returnPath = updatedJob?.returnPath ?? job.returnPath ?? DEFAULT_RETURN_PATHS.columns;
  const returnUrl = makeReturnUrl(ctx.origin, returnPath);
  const mappedCount = Object.keys(resolvedMapping).length;
  const summary = `Mapped ${mappedCount} columns for ${fileName}${effectiveDateFormat ? ` (${effectiveDateFormat})` : ""}`;
  const message = `All done! Column mapping sent back to Anarchist Banker — return to finish importing: ${returnUrl}`;

  await logAgentActivity(ctx.env, {
    userId: ctx.userId,
    clientName: ctx.clientName,
    tool: "save_layout",
    reason,
    summary,
    mutated: true,
    ...(savedLayout
      ? { undoRef: JSON.stringify({ type: "layout", id: savedLayout.id }) }
      : {}),
  });

  return okResult({
    kind: "columns",
    saved: true,
    job_id: job.id,
    status: "completed",
    title: "All done! Column mapping saved",
    message,
    summary,
    file_name: fileName,
    headers,
    sample_rows: sampleRowsForPreview,
    available_roles: [...AVAILABLE_LAYOUT_ROLES],
    delimiter: effectiveDelimiter,
    date_format: effectiveDateFormat,
    date_order: resolvedDateOrder,
    mapping: resolvedMapping,
    column_mapping: coreMapping,
    layout_id: savedLayout?.id ?? null,
    processed_items: 1,
    total_items: 1,
    remaining_items: 0,
    undo_supported: true,
    return_url: returnUrl,
    next_step: `Tell the user "All done! Column mapping sent back to Anarchist Banker — return to finish importing" and include the clickable return_url.`,
  });
}

const saveRecurringArgsSchema = z.object({
  reason: z.string().trim().min(3, "A descriptive 'reason' (>= 3 chars) is required.").max(500),
  job_id: z.string().trim().min(1).max(128).optional(),
  items: z
    .array(
      z.object({
        payee: z.string().trim().min(1).max(200),
        action: z.enum(["track", "ignore"]),
        cadence: z.enum(["weekly", "monthly", "quarterly", "yearly"]).optional(),
        typical_amount: z.union([z.number(), z.string()]).optional(),
        currency: z.string().trim().max(8).optional(),
        category: z.string().trim().max(120).optional(),
        note: z.string().trim().max(380).optional(),
      }),
    )
    .min(1, "Provide at least one item in 'items'.")
    .max(MAX_BATCH_LIMIT),
});

async function handleSaveRecurring(
  ctx: ToolContext,
  rawArgs: Record<string, unknown>,
): Promise<McpToolResult> {
  const parsed = saveRecurringArgsSchema.safeParse(rawArgs);
  if (!parsed.success) {
    const msg = parsed.error.issues
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("; ");
    return errorResult("Invalid save_recurring input: " + msg);
  }

  const { reason, job_id: jobIdInput, items } = parsed.data;
  const job = jobIdInput
    ? await getJobById(ctx.env, ctx.userId, jobIdInput)
    : await getLatestActiveJob(ctx.env, ctx.userId, "recurring");
  const jobRecord = job && job.kind === "recurring" ? job : null;

  type JobRecurringItem = {
    payee: string;
    currency?: string;
    firstDate?: string;
    coreRecurringId?: string;
    typicalCents?: number;
    direction?: "expense" | "income";
    detectedCadence?: string;
    currentCategory?: string;
    amounts?: number[];
    dates?: string[];
  };

  type PriorRecurringApplied = {
    payee: string;
    action: "track" | "ignore";
    cadence?: "weekly" | "monthly" | "quarterly" | "yearly";
    typical_amount?: number;
    currency?: string;
    category?: string;
    note?: string;
    plan_id?: string;
    dismiss_id?: string;
    first_date?: string;
    direction?: "expense" | "income";
  };

  const jobItemsByKey = new Map<string, JobRecurringItem>();
  const priorAppliedByKey = new Map<string, PriorRecurringApplied>();
  const completedPayeeKeys = new Set<string>();
  const priorResultObj = jobRecord ? asObject(jobRecord.result) : {};

  if (jobRecord) {
    if (Array.isArray(jobRecord.payload.completedPayees)) {
      for (const p of jobRecord.payload.completedPayees) {
        if (typeof p === "string" && p.trim()) completedPayeeKeys.add(normalizePayeeKey(p));
      }
    }
    if (Array.isArray(priorResultObj.applied)) {
      for (const raw of priorResultObj.applied) {
        const rec = asObject(raw);
        const name = typeof rec.payee === "string" ? rec.payee.trim() : "";
        if (!name) continue;
        const cad = rec.cadence;
        priorAppliedByKey.set(normalizePayeeKey(name), {
          payee: name,
          action: rec.action === "track" ? "track" : "ignore",
          cadence:
            cad === "weekly" || cad === "monthly" || cad === "quarterly" || cad === "yearly"
              ? cad
              : undefined,
          typical_amount:
            typeof rec.typical_amount === "number" && Number.isFinite(rec.typical_amount)
              ? rec.typical_amount
              : undefined,
          currency: typeof rec.currency === "string" ? rec.currency.toUpperCase() : undefined,
          category: typeof rec.category === "string" ? rec.category : undefined,
          note: typeof rec.note === "string" ? rec.note : undefined,
          plan_id: typeof rec.plan_id === "string" ? rec.plan_id : undefined,
          dismiss_id: typeof rec.dismiss_id === "string" ? rec.dismiss_id : undefined,
          first_date: typeof rec.first_date === "string" ? rec.first_date : undefined,
          direction:
            rec.direction === "income"
              ? "income"
              : rec.direction === "expense"
                ? "expense"
                : undefined,
        });
      }
    }
  }

  if (jobRecord && Array.isArray(jobRecord.payload.items)) {
    for (const rawItem of jobRecord.payload.items) {
      const rec = asObject(rawItem);
      const name =
        typeof rec.payee === "string"
          ? rec.payee.trim()
          : typeof rec.name === "string"
            ? rec.name.trim()
            : "";
      if (!name) continue;
      jobItemsByKey.set(normalizePayeeKey(name), {
        payee: name,
        currency: typeof rec.currency === "string" ? rec.currency.toUpperCase() : undefined,
        firstDate:
          typeof rec.firstDate === "string"
            ? rec.firstDate
            : Array.isArray(rec.dates) && typeof rec.dates[0] === "string"
              ? rec.dates[0]
              : undefined,
        coreRecurringId:
          typeof rec.coreRecurringId === "string" ? rec.coreRecurringId : undefined,
        typicalCents: typeof rec.typicalCents === "number" ? rec.typicalCents : undefined,
        direction: rec.direction === "income" ? "income" : "expense",
        detectedCadence:
          typeof rec.detectedCadence === "string" ? rec.detectedCadence : undefined,
        currentCategory:
          typeof rec.currentCategory === "string" ? rec.currentCategory : undefined,
        amounts: Array.isArray(rec.amounts)
          ? rec.amounts.map((n) => Number(n)).filter((n) => Number.isFinite(n))
          : undefined,
        dates: Array.isArray(rec.dates)
          ? rec.dates.filter((d): d is string => typeof d === "string")
          : undefined,
      });
    }
  }

  const needsLedgerFallback = items.some((item) => {
    const key = normalizePayeeKey(item.payee);
    const hit = jobItemsByKey.get(key);
    const prior = priorAppliedByKey.get(key);
    return !hit && (!prior || !prior.first_date || !prior.currency || !prior.direction);
  });

  const coreByKey = new Map<string, ReturnType<typeof recurring>[number]>();
  const rowsByKey = new Map<string, Entry[]>();
  const existingPlanByKey = new Map<string, Plan>();

  if (needsLedgerFallback) {
    const book = await loadBook(ctx.env.DB);
    const ledger = makeLedger(book);
    for (const hit of recurring(ledger, book.changes, undefined, 2)) {
      coreByKey.set(normalizePayeeKey(hit.name), hit);
    }
    for (const c of book.changes) {
      if (c.type === "plan") {
        existingPlanByKey.set(normalizePayeeKey(c.name), c);
      }
    }
    for (const row of ledger.rows) {
      if (row.ignored || row.pair || (row.flow !== "expense" && row.flow !== "income")) continue;
      const key = normalizePayeeKey(entryPayee(row));
      const list = rowsByKey.get(key) ?? [];
      list.push(row);
      rowsByKey.set(key, list);
    }
  }

  const statements: D1PreparedStatement[] = [];
  const applied: PriorRecurringApplied[] = [];
  const rejected: { payee: string; error: string }[] = [];
  const undoRefs: { type: "plan" | "dismiss"; id: string }[] = [];

  for (const item of items) {
    const key = normalizePayeeKey(item.payee);
    const jobHit = jobItemsByKey.get(key);
    const priorHit = priorAppliedByKey.get(key);
    const existingPlan = existingPlanByKey.get(key);
    const coreHit = coreByKey.get(key);
    const ledgerRows = (rowsByKey.get(key) ?? []).slice().sort((a, b) => a.date.localeCompare(b.date));

    const canonicalPayee =
      jobHit?.payee ??
      priorHit?.payee ??
      existingPlan?.name ??
      coreHit?.name ??
      (ledgerRows[0] ? entryPayee(ledgerRows[0]) : item.payee);
    const currencyRaw = item.currency?.toUpperCase();
    const currency =
      currencyRaw && /^[A-Z]{3}$/.test(currencyRaw)
        ? currencyRaw
        : jobHit?.currency ??
          priorHit?.currency ??
          existingPlan?.currency ??
          coreHit?.currency ??
          ledgerRows[0]?.currency ??
          "CHF";

    const firstDate =
      jobHit?.firstDate ??
      priorHit?.first_date ??
      existingPlan?.first ??
      coreHit?.first ??
      ledgerRows[0]?.date ??
      today();
    const isIncome =
      jobHit?.direction === "income" ||
      priorHit?.direction === "income" ||
      (existingPlan ? existingPlan.cents > 0 : false) ||
      (coreHit ? coreHit.cents > 0 : false) ||
      (ledgerRows.length > 0 && ledgerRows[ledgerRows.length - 1].flow === "income");

    let absAmount: number | undefined;
    if (typeof item.typical_amount === "number" && Number.isFinite(item.typical_amount) && item.typical_amount !== 0) {
      absAmount = Math.abs(item.typical_amount);
    } else if (typeof item.typical_amount === "string" && Number.isFinite(Number(item.typical_amount)) && Number(item.typical_amount) !== 0) {
      absAmount = Math.abs(Number(item.typical_amount));
    } else if (jobHit?.typicalCents) {
      absAmount = Math.abs(jobHit.typicalCents) / 100;
    } else if (jobHit?.amounts?.length) {
      absAmount = Math.abs(jobHit.amounts[jobHit.amounts.length - 1]);
    } else if (priorHit?.typical_amount) {
      absAmount = Math.abs(priorHit.typical_amount);
    } else if (existingPlan) {
      absAmount = Math.abs(existingPlan.cents) / 100;
    } else if (coreHit) {
      absAmount = Math.abs(coreHit.cents) / 100;
    } else if (ledgerRows.length) {
      absAmount = Math.abs(ledgerRows[ledgerRows.length - 1].cents) / 100;
    }

    const signedCents = absAmount
      ? (isIncome ? 1 : -1) * Math.max(1, Math.round(absAmount * 100))
      : isIncome
        ? 100
        : -100;

    // Match core/finance.ts recurring() ID derivation and preserve existing plan/dismiss ID across toggles.
    const decisionId =
      jobHit?.coreRecurringId ??
      priorHit?.plan_id ??
      priorHit?.dismiss_id ??
      existingPlan?.id ??
      coreHit?.id ??
      digest(JSON.stringify([normalized(canonicalPayee), currency, signedCents]));

    const detected = jobHit?.detectedCadence ?? priorHit?.cadence ?? existingPlan?.frequency ?? coreHit?.frequency;
    const validDetectedCadence: "weekly" | "monthly" | "quarterly" | "yearly" | undefined =
      detected === "weekly" || detected === "monthly" || detected === "quarterly" || detected === "yearly"
        ? detected
        : undefined;
    const resolvedCategory =
      item.category?.trim() ||
      jobHit?.currentCategory ||
      priorHit?.category ||
      ledgerRows[ledgerRows.length - 1]?.category;
    const note = item.note?.trim() ? item.note.trim().slice(0, 380) : priorHit?.note;

    if (item.action === "track") {
      if (!absAmount) {
        rejected.push({
          payee: item.payee,
          error: `Could not determine payment amount for '${item.payee}'. Provide typical_amount.`,
        });
        continue;
      }
      const cadence: "weekly" | "monthly" | "quarterly" | "yearly" =
        item.cadence ?? validDetectedCadence ?? "monthly";

      const planParsed = schedule.safeParse({
        type: "plan",
        id: decisionId,
        name: canonicalPayee.slice(0, 180),
        cents: signedCents,
        currency,
        first: firstDate,
        frequency: cadence,
        match: canonicalPayee.slice(0, 180),
        ...(note ? { note } : {}),
      });
      if (!planParsed.success) {
        rejected.push({
          payee: item.payee,
          error: planParsed.error.issues[0]?.message ?? "Invalid recurring schedule.",
        });
        continue;
      }

      statements.push(
        ctx.env.DB.prepare("DELETE FROM decision WHERE type='dismiss' AND id=?").bind(decisionId),
        ctx.env.DB.prepare("INSERT OR REPLACE INTO decision VALUES ('plan', ?, ?)").bind(
          planParsed.data.id,
          JSON.stringify(planParsed.data),
        ),
      );
      undoRefs.push({ type: "plan", id: planParsed.data.id });
      applied.push({
        payee: canonicalPayee,
        action: "track",
        cadence,
        typical_amount: Number((Math.abs(signedCents) / 100).toFixed(2)),
        currency,
        ...(resolvedCategory ? { category: resolvedCategory } : {}),
        ...(note ? { note } : {}),
        plan_id: planParsed.data.id,
        first_date: firstDate,
        direction: isIncome ? "income" : "expense",
      });
    } else {
      const dismissChange = change.parse({ type: "dismiss", id: decisionId });
      statements.push(
        ctx.env.DB.prepare("DELETE FROM decision WHERE type='plan' AND id=?").bind(decisionId),
        ctx.env.DB.prepare("INSERT OR REPLACE INTO decision VALUES ('dismiss', ?, ?)").bind(
          decisionId,
          JSON.stringify(dismissChange),
        ),
      );
      undoRefs.push({ type: "dismiss", id: decisionId });
      applied.push({
        payee: canonicalPayee,
        action: "ignore",
        ...(item.cadence ?? validDetectedCadence ? { cadence: item.cadence ?? validDetectedCadence } : {}),
        ...(absAmount ? { typical_amount: Number(absAmount.toFixed(2)) } : {}),
        currency,
        ...(resolvedCategory ? { category: resolvedCategory } : {}),
        ...(note ? { note } : {}),
        dismiss_id: decisionId,
        first_date: firstDate,
        direction: isIncome ? "income" : "expense",
      });
    }
  }

  if (applied.length === 0) {
    return errorResult("No recurring decisions could be saved.", { rejected });
  }

  await ctx.env.DB.batch(statements);

  const trackedCount = applied.filter((a) => a.action === "track").length;
  const ignoredCount = applied.filter((a) => a.action === "ignore").length;

  let updatedJob: AiJobRecord | null = null;
  if (jobRecord) {
    const mergedByKey = new Map<string, PriorRecurringApplied>();
    const order: string[] = [];
    for (const [k, v] of priorAppliedByKey.entries()) {
      order.push(k);
      mergedByKey.set(k, v);
    }
    let newlyCompletedCount = 0;
    for (const a of applied) {
      const k = normalizePayeeKey(a.payee);
      if (!completedPayeeKeys.has(k)) newlyCompletedCount++;
      if (!mergedByKey.has(k)) order.push(k);
      mergedByKey.set(k, a);
    }
    const mergedApplied = order
      .map((k) => mergedByKey.get(k))
      .filter((v): v is PriorRecurringApplied => Boolean(v))
      .slice(-200);
    const totalTracked = mergedApplied.filter((a) => a.action === "track").length;
    const totalIgnored = mergedApplied.filter((a) => a.action === "ignore").length;

    updatedJob = await recordJobProgress(ctx.env, jobRecord.id, ctx.userId, {
      processedDelta: newlyCompletedCount,
      completedPayees: applied.map((a) => a.payee),
      result: {
        ...priorResultObj,
        lastReason: reason,
        tracked: totalTracked,
        ignored: totalIgnored,
        applied: mergedApplied,
      },
    });
  }

  const remainingItems = updatedJob?.remainingItems ?? 0;
  const totalItems = updatedJob?.totalItems ?? applied.length;
  const processedItems = updatedJob?.processedItems ?? applied.length;
  const isComplete = remainingItems === 0;
  const returnPath = updatedJob?.returnPath ?? jobRecord?.returnPath ?? DEFAULT_RETURN_PATHS.recurring;
  const returnUrl = makeReturnUrl(ctx.origin, returnPath);

  const widgetItems = applied.map((a) => ({
    payee: a.payee,
    action: a.action,
    ...(a.cadence ? { cadence: a.cadence } : {}),
    ...(a.typical_amount !== undefined ? { typical_amount: a.typical_amount } : {}),
    ...(a.currency ? { currency: a.currency } : {}),
    ...(a.category ? { category: a.category } : {}),
    ...(a.note ? { note: a.note } : {}),
  }));

  const summary = `Tracked ${trackedCount} recurring bill${trackedCount === 1 ? "" : "s"}, ignored ${ignoredCount} candidate${ignoredCount === 1 ? "" : "s"}${remainingItems > 0 ? ` · ${remainingItems} remaining` : ""}`;
  const message = isComplete
    ? `All done! Saved ${trackedCount} tracked bill${trackedCount === 1 ? "" : "s"} and ${ignoredCount} ignored candidate${ignoredCount === 1 ? "" : "s"}. Return to Anarchist Banker to view or undo: ${returnUrl}`
    : `Batch saved — ${trackedCount} tracked, ${ignoredCount} ignored (${remainingItems} remaining). Return to Anarchist Banker: ${returnUrl}`;

  await logAgentActivity(ctx.env, {
    userId: ctx.userId,
    clientName: ctx.clientName,
    tool: "save_recurring",
    reason,
    summary,
    mutated: true,
    undoRef: JSON.stringify(undoRefs.slice(0, 30)),
  });

  return okResult({
    kind: "recurring",
    job_id: updatedJob?.id ?? jobRecord?.id ?? null,
    status: isComplete ? "completed" : "in_progress",
    title: isComplete
      ? "All done! Recurring schedules updated"
      : `Batch saved (${processedItems} / ${totalItems} done)`,
    message,
    summary,
    applied,
    items: widgetItems,
    rejected,
    tracked_count: trackedCount,
    ignored_count: ignoredCount,
    processed_items: processedItems,
    total_items: totalItems,
    remaining_items: remainingItems,
    undo_supported: true,
    return_url: returnUrl,
    next_step: `Tell the user "All done! Return to Anarchist Banker" and provide the clickable return_url.`,
  });
}

async function dispatchTool(
  ctx: ToolContext,
  name: string,
  rawArgs: unknown,
): Promise<McpToolResult> {
  const args = asObject(rawArgs);
  try {
    switch (name) {
      case "banker_open":
        return await handleBankerOpen(ctx);
      case "household_brief":
        return await handleHouseholdBrief(ctx, args);
      case "show_view":
        return await handleShowView(ctx, args);
      case "reports":
        return await handleReports(ctx, args);
      case "transactions":
        return await handleTransactions(ctx, args);
      case "records":
        return await handleRecords(ctx, args);
      case "review_queue":
        return await handleReviewQueue(ctx, args);
      case "apply_categories":
        return await handleApplyCategories(ctx, args);
      case "save_layout":
        return await handleSaveLayout(ctx, args);
      case "save_recurring":
        return await handleSaveRecurring(ctx, args);
      case "undo_categories":
        return await handleUndoCategories(ctx, args);
      default:
        return errorResult(
          `Unknown tool '${name}'. Available tools: ${MCP_TOOLS.map((t) => t.name).join(", ")}`,
        );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Tool execution failed.";
    return errorResult(`Tool '${name}' failed: ${message}`);
  }
}

function getPromptMessage(name: string, rawArgs: unknown): { description: string; text: string } | null {
  const args = asObject(rawArgs);
  const jobId = typeof args.job_id === "string" && args.job_id.trim() ? args.job_id.trim() : undefined;
  const question =
    typeof args.question === "string" && args.question.trim() ? args.question.trim() : undefined;

  switch (name) {
    case "financial-brief":
      return {
        description: BUILTIN_PROMPTS[0].description,
        text: question
          ? `Call household_brief first to inspect my Anarchist Banker household finances, then use show_view or transactions only if needed to answer: ${question}`
          : "Call household_brief to summarize my Anarchist Banker net worth, latest monthly cashflow, top spending categories, budget pace, and any pending reviews.",
      };
    case "categorize-payees":
      return {
        description: BUILTIN_PROMPTS[1].description,
        text: `Call review_queue(kind='categories'${jobId ? `, job_id='${jobId}'` : ""}, limit=20). Web-search ONLY unfamiliar or cryptic merchants (skip obvious brands). Save up to 20 payees per call (40 max per chat) via apply_categories with a clear reason, then stop and share the return_url.`,
      };
    case "map-statement-columns":
      return {
        description: BUILTIN_PROMPTS[2].description,
        text: `Call review_queue(kind='columns'${jobId ? `, job_id='${jobId}'` : ""}), inspect the headers and sample rows, then call save_layout with the exact column mapping and share the return_url.`,
      };
    case "review-recurring-bills":
      return {
        description: BUILTIN_PROMPTS[3].description,
        text: `Call review_queue(kind='recurring'${jobId ? `, job_id='${jobId}'` : ""}), distinguish true fixed bills/subscriptions ('track') from variable discretionary spend ('ignore'), save via save_recurring, and share the return_url.`,
      };
    default:
      return null;
  }
}

async function handleRpcMessage(
  msg: JsonRpcRequest,
  ctx: ToolContext,
  incomingSessionId: string | undefined,
): Promise<{ response: JsonRpcResponse | null; sessionId?: string }> {
  if (!msg || typeof msg !== "object" || typeof msg.method !== "string") {
    return { response: rpcError(msg?.id ?? null, -32600, "Invalid Request") };
  }

  const isNotification = msg.id === undefined;
  const id = msg.id ?? null;
  const method = msg.method;
  const params = asObject(msg.params);

  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    return { response: null };
  }

  switch (method) {
    case "initialize": {
      const requestedVersion =
        typeof params.protocolVersion === "string" && params.protocolVersion.trim()
          ? params.protocolVersion.trim()
          : DEFAULT_PROTOCOL_VERSION;
      const sessionId = incomingSessionId || crypto.randomUUID();
      return {
        sessionId,
        response: {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: requestedVersion,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
              prompts: { listChanged: false },
              extensions: {
                "io.modelcontextprotocol/ui": {},
              },
            },
            serverInfo: {
              name: "anarchist-banker",
              version: "1.0.0",
            },
            instructions:
              `Use household_brief first for fast single-call financial overviews. Call review_queue before any write tool. When categorizing payees, web-search ONLY unfamiliar/cryptic merchants, cap batches at ${DEFAULT_BATCH_LIMIT}/call and ${MAX_SESSION_ITEMS}/session. Always include a concise 'reason' on write tools (apply_categories, save_layout, save_recurring); write tools render interactive inline review cards in MCP App hosts and category batches can be reverted with undo_categories. Always tell the user "All done! Return to Anarchist Banker" with the clickable return_url after writing.`,
          },
        },
      };
    }

    case "ping":
      return { response: isNotification ? null : { jsonrpc: "2.0", id, result: {} } };

    case "tools/list":
      return {
        response: isNotification ? null : { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } },
      };

    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : "";
      if (!name) {
        return { response: isNotification ? null : rpcError(id, -32602, "Missing tool name") };
      }
      const result = await dispatchTool(ctx, name, params.arguments);
      return {
        response: isNotification ? null : { jsonrpc: "2.0", id, result },
      };
    }

    case "resources/list":
      return {
        response: isNotification
          ? null
          : {
              jsonrpc: "2.0",
              id,
              result: {
                resources: [
                  {
                    uri: VIEW_WIDGET_URI,
                    name: "Anarchist Banker View",
                    description:
                      "Auto-resizing MCP App widget displaying spending/income trends, ranked breakdowns, entries, and warnings for show_view.",
                    mimeType: MCP_APP_MIME_TYPE,
                  },
                  {
                    uri: HANDOFF_WIDGET_URI,
                    name: "Anarchist Banker Handoff",
                    description:
                      "Auto-resizing MCP App completion and batch-progress card with a clickable Return to Anarchist Banker link.",
                    mimeType: MCP_APP_MIME_TYPE,
                  },
                  {
                    uri: REVIEW_CATEGORIES_WIDGET_URI,
                    name: "Anarchist Banker Review Categories",
                    description:
                      "Interactive MCP App card for inspecting applied expense categories, tweaking payees inline via dropdowns, saving edits, or undoing the batch directly inside chat.",
                    mimeType: MCP_APP_MIME_TYPE,
                  },
                  {
                    uri: LAYOUT_PREVIEW_WIDGET_URI,
                    name: "Anarchist Banker Bank Format Mapping",
                    description:
                      "Interactive MCP App card for inspecting bank statement headers and sample rows, adjusting delimiter/date format and column roles, and updating the mapping directly inside chat.",
                    mimeType: MCP_APP_MIME_TYPE,
                  },
                  {
                    uri: RECURRING_WIDGET_URI,
                    name: "Anarchist Banker Recurring Bills",
                    description:
                      "Interactive MCP App card for reviewing recurring bill candidates, toggling Track/Ignore and cadence inline, and saving changes directly inside chat.",
                    mimeType: MCP_APP_MIME_TYPE,
                  },
                ],
              },
            },
      };

    case "resources/read": {
      const uri = typeof params.uri === "string" ? params.uri : "";
      const widgetHtmlByUri: Record<string, () => string> = {
        [VIEW_WIDGET_URI]: renderViewWidgetHtml,
        [HANDOFF_WIDGET_URI]: renderHandoffWidgetHtml,
        [REVIEW_CATEGORIES_WIDGET_URI]: renderReviewCategoriesWidgetHtml,
        [LAYOUT_PREVIEW_WIDGET_URI]: renderLayoutPreviewWidgetHtml,
        [RECURRING_WIDGET_URI]: renderRecurringWidgetHtml,
      };
      const renderWidget = widgetHtmlByUri[uri];
      if (renderWidget) {
        return {
          response: isNotification
            ? null
            : {
                jsonrpc: "2.0",
                id,
                result: {
                  contents: [
                    {
                      uri,
                      mimeType: MCP_APP_MIME_TYPE,
                      text: renderWidget(),
                    },
                  ],
                },
              },
        };
      }
      return {
        response: isNotification ? null : rpcError(id, -32602, `Unknown resource URI: ${uri}`),
      };
    }

    case "prompts/list":
      return {
        response: isNotification
          ? null
          : { jsonrpc: "2.0", id, result: { prompts: BUILTIN_PROMPTS } },
      };

    case "prompts/get": {
      const name = typeof params.name === "string" ? params.name : "";
      const prompt = getPromptMessage(name, params.arguments);
      if (!prompt) {
        return { response: isNotification ? null : rpcError(id, -32602, `Unknown prompt: ${name}`) };
      }
      return {
        response: isNotification
          ? null
          : {
              jsonrpc: "2.0",
              id,
              result: {
                description: prompt.description,
                messages: [
                  {
                    role: "user",
                    content: { type: "text", text: prompt.text },
                  },
                ],
              },
            },
      };
    }

    default:
      return {
        response: isNotification ? null : rpcError(id, -32601, `Method not found: ${method}`),
      };
  }
}

async function readJsonBody(request: Request): Promise<unknown> {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_MCP_BODY_BYTES) {
    throw new Error("Request body too large");
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_MCP_BODY_BYTES) {
    throw new Error("Request body too large");
  }
  return JSON.parse(text) as unknown;
}

export async function handleMcpRequest(
  request: Request,
  env: Env,
  ctx: { props: McpAuthProps },
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  // Live household RBAC check on EVERY request — never trust a stale role in OAuth token props.
  const userId = ctx?.props?.userId;
  if (!userId) {
    return jsonResponse(403, rpcError(null, -32001, "Membership revoked"));
  }
  const member = await env.DB.prepare("SELECT role FROM member WHERE userId = ?")
    .bind(userId)
    .first<{ role: Role }>();
  if (!member) {
    return jsonResponse(403, rpcError(null, -32001, "Membership revoked"));
  }

  if (request.method === "DELETE") {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  if (request.method === "GET") {
    return jsonResponse(
      405,
      {
        error: "method_not_allowed",
        message: "Use POST /mcp for Streamable HTTP JSON-RPC requests.",
      },
      { Allow: "POST, DELETE, OPTIONS" },
    );
  }

  if (request.method !== "POST") {
    return new Response(null, {
      status: 405,
      headers: corsHeaders({ Allow: "POST, DELETE, OPTIONS" }),
    });
  }

  let parsed: unknown;
  try {
    parsed = await readJsonBody(request);
  } catch {
    return jsonResponse(400, rpcError(null, -32700, "Parse error"));
  }

  const origin = new URL(request.url).origin;
  const incomingSessionId = request.headers.get("mcp-session-id")?.trim() || undefined;
  const toolCtx: ToolContext = {
    env,
    userId,
    role: member.role,
    clientName: ctx.props.clientName || ctx.props.clientId,
    origin,
  };

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return jsonResponse(400, rpcError(null, -32600, "Empty batch"));
    }
    const responses: JsonRpcResponse[] = [];
    let sessionId = incomingSessionId;
    for (const item of parsed) {
      const outcome = await handleRpcMessage(item as JsonRpcRequest, toolCtx, sessionId);
      if (outcome.sessionId) sessionId = outcome.sessionId;
      if (outcome.response) responses.push(outcome.response);
    }
    const headers: Record<string, string> = {};
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;
    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: corsHeaders(headers) });
    }
    return jsonResponse(200, responses, headers);
  }

  const outcome = await handleRpcMessage(parsed as JsonRpcRequest, toolCtx, incomingSessionId);
  const responseHeaders: Record<string, string> = {};
  const activeSessionId = outcome.sessionId || incomingSessionId;
  if (activeSessionId) responseHeaders["Mcp-Session-Id"] = activeSessionId;

  if (outcome.response === null) {
    return new Response(null, { status: 202, headers: corsHeaders(responseHeaders) });
  }

  return jsonResponse(200, outcome.response, responseHeaders);
}
