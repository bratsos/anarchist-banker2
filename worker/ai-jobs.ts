import { z } from "zod";
import { recurring } from "../core/finance.ts";
import { makeLedger, normalized } from "../core/ledger.ts";
import type { Entry, Ledger } from "../core/ledger.ts";
import { columnFields, totalFields } from "../core/model.ts";
import type { Book, Plan } from "../core/model.ts";
import { money } from "../core/money.ts";
import { categoryChoices, categoryGroups } from "../core/review.ts";
import { expenseCategories } from "../core/statements.ts";
import { fail, InputError, readBody } from "./env.ts";
import type { Env } from "./env.ts";
import { loadBook } from "./store.ts";

export type AiJobKind = "columns" | "categories" | "recurring";
export type AiJobStatus = "pending" | "in_progress" | "completed";

export type CategoryEntryRef = {
  id: string;
  cashSource?: string;
};

export type CategoryQueueItem = {
  payee: string;
  count: number;
  totalAmount: string;
  totalChf?: string;
  totalCents?: number;
  currency: string;
  sampleDescription?: string;
  sampleDescriptions?: string[];
  sampleAmounts?: string[];
  dates?: string[];
  accounts?: string[];
  previousCategories?: string[];
  entries?: CategoryEntryRef[];
};

export type ColumnsJobPayload = {
  fileName: string;
  headers: string[];
  sampleRows: string[][];
  shapes?: string[];
  totals?: { label: string; value: string }[];
  delimiterHint?: string;
  tableId?: string;
  source?: "sheet" | "pdf";
  availableFields: string[];
};

export type RecurringQueueItem = {
  payee: string;
  count: number;
  currency: string;
  amounts: number[];
  formattedAmounts?: string[];
  minAmount?: number;
  maxAmount?: number;
  isFixedAmount?: boolean;
  dates: string[];
  intervalsDays?: number[];
  detectedCadence?: string;
  direction?: "expense" | "income";
  currentCategory?: string;
  accounts?: string[];
  sampleDescriptions?: string[];
  firstDate?: string;
  coreRecurringId?: string;
  typicalCents?: number;
};

export type ExistingRuleSummary = {
  contains: string;
  category: string;
  flow: string;
};

export type AiJobRecord = {
  id: string;
  kind: AiJobKind;
  status: AiJobStatus;
  payload: Record<string, unknown>;
  result: unknown;
  totalItems: number;
  processedItems: number;
  remainingItems: number;
  returnPath?: string;
  createdAt: number;
  updatedAt: number;
};

export type AgentActivityItem = {
  id: string;
  clientName?: string;
  tool: string;
  reason: string;
  summary: string;
  mutated: boolean;
  undoRef?: string;
  createdAt: number;
};

export type BatchBudgetHint = {
  maxPerBatch: number;
  maxPerSession: number;
  guidance: string;
};

export type PendingQueueResult = {
  jobId: string | null;
  kind: AiJobKind;
  status: AiJobStatus;
  batch: unknown[];
  totalRemaining: number;
  totalItems: number;
  processedItems: number;
  categories?: string[];
  existingRulesSummary?: ExistingRuleSummary[];
  batchBudgetHint: BatchBudgetHint;
  returnPath: string;
  source: "job" | "ledger";
};

export const DEFAULT_BATCH_LIMIT = 20;
export const MAX_BATCH_LIMIT = 30;
export const MAX_SESSION_ITEMS = 40;

export const DEFAULT_RETURN_PATHS: Record<AiJobKind, string> = {
  columns: "/#/files",
  categories: "/#/activity?category=Uncategorised",
  recurring: "/#/plan",
};

const DEFAULT_AVAILABLE_FIELDS: string[] = [...columnFields, ...totalFields];

type AiJobRow = {
  id: string;
  userId: string;
  kind: string;
  status: string;
  payload: string;
  result: string | null;
  totalItems: number;
  processedItems: number;
  returnPath: string | null;
  createdAt: number;
  updatedAt: number;
};

type AgentActivityRow = {
  id: string;
  userId: string;
  clientName: string | null;
  tool: string;
  reason: string;
  summary: string;
  mutated: number;
  undoRef: string | null;
  createdAt: number;
};

const createJobSchema = z.object({
  kind: z.enum(["columns", "categories", "recurring"]),
  payload: z.record(z.string(), z.unknown()).optional(),
  returnPath: z.string().trim().max(200).optional(),
});

export function normalizePayeeKey(value: string): string {
  const norm = normalized(value);
  return norm || value.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}

export function entryPayee(row: Entry): string {
  return (row.merchant || row.description).normalize("NFC").trim().replace(/\s+/g, " ");
}

function anonymizeCell(text: string, maxLen = 140): string {
  return text
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,}\b/gi, "[IBAN]")
    .replace(/\S+@\S+\.\S+/g, "[EMAIL]")
    .replace(/\b\d{10,}\b/g, "[ID]")
    .trim()
    .slice(0, maxLen);
}

function sanitizeReturnPath(raw: string | undefined, kind: AiJobKind): string {
  if (!raw) return DEFAULT_RETURN_PATHS[kind];
  if (!raw.startsWith("/") || raw.startsWith("//") || /[\r\n]/.test(raw)) {
    throw new InputError("Invalid returnPath. Must be a relative path starting with '/'.");
  }
  return raw;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asStringArray(value: unknown, maxLen: number, maxItemLen = 160): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim()) {
      out.push(item.trim().slice(0, maxItemLen));
      if (out.length >= maxLen) break;
    }
  }
  return out;
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseAiJobRow(row: AiJobRow): AiJobRecord {
  const kind: AiJobKind =
    row.kind === "columns" || row.kind === "categories" || row.kind === "recurring"
      ? row.kind
      : "categories";
  const status: AiJobStatus =
    row.status === "pending" || row.status === "in_progress" || row.status === "completed"
      ? row.status
      : "pending";
  const payload = safeParseJson<Record<string, unknown>>(row.payload, {});
  const result = row.result ? safeParseJson<unknown>(row.result, null) : null;
  const totalItems = Math.max(0, Number(row.totalItems) || 0);
  const processedItems = Math.max(0, Number(row.processedItems) || 0);

  let remainingItems = Math.max(0, totalItems - processedItems);
  if (status === "completed") {
    remainingItems = 0;
  } else if ((kind === "categories" || kind === "recurring") && Array.isArray(payload.items)) {
    const completed = new Set(
      asStringArray(payload.completedPayees, 5000).map((p) => normalizePayeeKey(p)),
    );
    remainingItems = payload.items.filter((item) => {
      const rec = asRecord(item);
      const name = asString(rec.payee) ?? asString(rec.name) ?? "";
      return name ? !completed.has(normalizePayeeKey(name)) : false;
    }).length;
  }

  return {
    id: row.id,
    kind,
    status,
    payload,
    result,
    totalItems,
    processedItems,
    remainingItems,
    returnPath: row.returnPath ?? DEFAULT_RETURN_PATHS[kind],
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

function normalizeColumnsPayload(raw: Record<string, unknown>): ColumnsJobPayload {
  const headersRaw = Array.isArray(raw.headers) ? raw.headers : [];
  const headers = headersRaw
    .filter((h): h is string => typeof h === "string" && h.trim().length > 0)
    .map((h) => h.normalize("NFC").trim().replace(/\s+/g, " ").slice(0, 80))
    .slice(0, 40);
  if (headers.length < 2) {
    throw new InputError("Columns job requires at least 2 column headers.");
  }

  const rowsInput = Array.isArray(raw.sampleRows)
    ? raw.sampleRows
    : Array.isArray(raw.sample_rows)
      ? raw.sample_rows
      : [];
  const sampleRows: string[][] = [];
  for (const row of rowsInput.slice(0, 5)) {
    if (!Array.isArray(row)) continue;
    sampleRows.push(
      row.slice(0, headers.length).map((cell) => anonymizeCell(String(cell ?? ""), 120)),
    );
  }

  const shapes = asStringArray(raw.shapes, headers.length, 32);
  const rawTotals = Array.isArray(raw.totals) ? raw.totals : [];
  const totals: { label: string; value: string }[] = [];
  for (const t of rawTotals.slice(0, totalFields.length)) {
    if (typeof t === "string" && t.trim()) {
      totals.push({ label: t.trim().slice(0, 80), value: "" });
    } else if (t && typeof t === "object") {
      const rec = asRecord(t);
      const label = asString(rec.label);
      if (label) {
        const rawVal =
          typeof rec.value === "string" || typeof rec.value === "number" ? String(rec.value) : "";
        totals.push({
          label: label.slice(0, 80),
          value: anonymizeCell(rawVal, 60),
        });
      }
    }
  }

  const availableFields = asStringArray(
    raw.availableFields ?? raw.available_fields,
    30,
    40,
  );
  const sourceRaw = asString(raw.source);
  const tableId = asString(raw.tableId ?? raw.table_id);

  return {
    fileName: (asString(raw.fileName ?? raw.filename) ?? "statement.csv").slice(0, 200),
    headers,
    sampleRows,
    ...(shapes.length === headers.length ? { shapes } : {}),
    ...(totals.length ? { totals } : {}),
    ...(asString(raw.delimiterHint ?? raw.delimiter_hint)
      ? { delimiterHint: asString(raw.delimiterHint ?? raw.delimiter_hint)!.slice(0, 8) }
      : {}),
    ...(tableId && /^[a-f0-9]{64}$/i.test(tableId) ? { tableId: tableId.toLowerCase() } : {}),
    ...(sourceRaw === "sheet" || sourceRaw === "pdf" ? { source: sourceRaw } : {}),
    availableFields: availableFields.length ? availableFields : DEFAULT_AVAILABLE_FIELDS,
  };
}

function normalizeIncomingCategoryItems(rawItems: unknown[]): CategoryQueueItem[] {
  const seen = new Set<string>();
  const items: CategoryQueueItem[] = [];
  let totalEntryRefs = 0;

  for (const rawItem of rawItems) {
    if (items.length >= 2000) break;
    const rec = asRecord(rawItem);
    const payee = asString(rec.payee ?? rec.name);
    if (!payee) continue;
    const key = normalizePayeeKey(payee);
    if (seen.has(key)) continue;
    seen.add(key);

    const count = Math.max(
      1,
      Math.floor(Number(rec.count ?? rec.transaction_count ?? rec.transactionCount ?? 1) || 1),
    );
    const currencyRaw = asString(rec.currency)?.toUpperCase();
    const currency = currencyRaw && /^[A-Z]{3}$/.test(currencyRaw) ? currencyRaw : "CHF";

    let totalAmount: string;
    let totalCents: number | undefined;
    const rawTotal = rec.totalAmount ?? rec.total_amount;
    if (typeof rawTotal === "string" && rawTotal.trim()) {
      totalAmount = rawTotal.trim().slice(0, 40);
    } else if (typeof rawTotal === "number" && Number.isFinite(rawTotal)) {
      totalCents = Math.round(Math.abs(rawTotal) * 100);
      totalAmount = money(totalCents, currency);
    } else if (typeof rec.totalCents === "number" && Number.isFinite(rec.totalCents)) {
      totalCents = Math.round(Math.abs(rec.totalCents));
      totalAmount = money(totalCents, currency);
    } else {
      totalAmount = money(0, currency);
    }

    const totalChf = asString(rec.totalChf ?? rec.total_chf);
    const sampleDesc = asString(rec.sampleDescription ?? rec.sample_description);
    const sampleDescriptions = asStringArray(
      rec.sampleDescriptions ?? rec.sample_descriptions,
      3,
      160,
    ).map((s) => anonymizeCell(s, 160));
    const sampleAmounts = asStringArray(rec.sampleAmounts ?? rec.sample_amounts, 4, 40);
    const dates = asStringArray(rec.dates, 6, 16);
    const accounts = asStringArray(rec.accounts, 4, 80);
    const previousCategories = asStringArray(
      rec.previousCategories ?? rec.previous_categories ?? rec.previous,
      4,
      80,
    );

    const entries: CategoryEntryRef[] = [];
    if (totalEntryRefs < 5000) {
      if (Array.isArray(rec.entries)) {
        for (const e of rec.entries) {
          const erec = asRecord(e);
          const id = asString(erec.id);
          if (id && id.length === 64) {
            const cashSource = asString(erec.cashSource);
            entries.push(
              cashSource && cashSource.length === 64 ? { id, cashSource } : { id },
            );
            totalEntryRefs++;
            if (totalEntryRefs >= 5000) break;
          }
        }
      } else if (Array.isArray(rec.entryIds)) {
        for (const id of rec.entryIds) {
          if (typeof id === "string" && id.length === 64) {
            entries.push({ id });
            totalEntryRefs++;
            if (totalEntryRefs >= 5000) break;
          }
        }
      }
    }

    items.push({
      payee: payee.slice(0, 180),
      count,
      totalAmount,
      ...(totalChf ? { totalChf } : {}),
      ...(totalCents !== undefined ? { totalCents } : {}),
      currency,
      ...(sampleDesc ? { sampleDescription: anonymizeCell(sampleDesc, 160) } : {}),
      ...(sampleDescriptions.length ? { sampleDescriptions } : {}),
      ...(sampleAmounts.length ? { sampleAmounts } : {}),
      ...(dates.length ? { dates } : {}),
      ...(accounts.length ? { accounts } : {}),
      ...(previousCategories.length ? { previousCategories } : {}),
      ...(entries.length ? { entries } : {}),
    });
  }

  return items;
}

function normalizeExistingRules(raw: unknown): ExistingRuleSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: ExistingRuleSummary[] = [];
  for (const item of raw.slice(0, 60)) {
    const rec = asRecord(item);
    const contains = asString(rec.contains);
    const category = asString(rec.category);
    if (contains && category) {
      out.push({
        contains: contains.slice(0, 100),
        category: category.slice(0, 80),
        flow: asString(rec.flow) ?? "expense",
      });
    }
  }
  return out;
}

function extractExistingRulesSummary(book: Book): ExistingRuleSummary[] {
  return book.changes
    .filter((c) => c.type === "rule")
    .slice(0, 50)
    .map((r) => ({ contains: r.contains, category: r.category, flow: r.flow }));
}

export function buildCategoriesFromLedger(book: Book, ledger: Ledger): {
  items: CategoryQueueItem[];
  categories: string[];
  existingRulesSummary: ExistingRuleSummary[];
} {
  const groups = categoryGroups(ledger, ledger.rows);
  const scored = groups.map((g) => {
    const currency = g.rows[0].currency;
    const totalCents = g.rows.reduce((sum, r) => sum + Math.abs(r.cents), 0);
    const totalChfCents = g.rows.reduce((sum, r) => sum + Math.abs(r.chf ?? r.cents), 0);
    return { g, currency, totalCents, totalChfCents };
  });

  // Prioritize highest-spend and highest-frequency payees first so every 20-payee batch
  // resolves the largest share of household expenses immediately.
  scored.sort(
    (a, b) =>
      b.totalChfCents - a.totalChfCents ||
      b.g.rows.length - a.g.rows.length ||
      a.g.name.localeCompare(b.g.name),
  );

  const totalRows = scored.reduce((n, s) => n + s.g.rows.length, 0);
  const includeEntryRefs = totalRows <= 5000;

  const items: CategoryQueueItem[] = scored.slice(0, 2000).map(({ g, currency, totalCents, totalChfCents }) => {
    const descs = [...new Set(g.rows.map((r) => anonymizeCell(r.description, 160)))].slice(0, 3);
    return {
      payee: g.name,
      count: g.rows.length,
      totalAmount: money(totalCents, currency),
      totalChf: money(totalChfCents, "CHF"),
      totalCents,
      currency,
      ...(descs[0] ? { sampleDescription: descs[0] } : {}),
      ...(descs.length ? { sampleDescriptions: descs } : {}),
      sampleAmounts: g.rows.slice(0, 4).map((r) => money(Math.abs(r.cents), r.currency)),
      dates: g.rows.map((r) => r.date).sort().slice(-6),
      accounts: [...new Set(g.rows.map((r) => r.account))].slice(0, 4),
      previousCategories: g.previous,
      ...(includeEntryRefs
        ? {
            entries: g.rows.map((r) =>
              r.cashSource ? { id: r.id, cashSource: r.cashSource } : { id: r.id },
            ),
          }
        : {}),
    };
  });

  return {
    items,
    categories: categoryChoices(ledger).sort(),
    existingRulesSummary: extractExistingRulesSummary(book),
  };
}

function normalizeIncomingRecurringItems(rawItems: unknown[]): RecurringQueueItem[] {
  const seen = new Set<string>();
  const items: RecurringQueueItem[] = [];

  for (const rawItem of rawItems) {
    if (items.length >= 200) break;
    const rec = asRecord(rawItem);
    const payee = asString(rec.payee ?? rec.name);
    if (!payee) continue;
    const key = normalizePayeeKey(payee);
    if (seen.has(key)) continue;
    seen.add(key);

    const currencyRaw = asString(rec.currency)?.toUpperCase();
    const currency = currencyRaw && /^[A-Z]{3}$/.test(currencyRaw) ? currencyRaw : "CHF";
    const amountsRaw = Array.isArray(rec.amounts) ? rec.amounts : [];
    const amounts = amountsRaw
      .map((a) => Number(a))
      .filter((n) => Number.isFinite(n))
      .slice(0, 24);
    const dates = asStringArray(rec.dates, 24, 16);
    const count = Math.max(
      1,
      Math.floor(Number(rec.count ?? rec.transaction_count ?? (dates.length || amounts.length || 1)) || 1),
    );
    const intervalsRaw = Array.isArray(rec.intervalsDays ?? rec.intervals_days)
      ? (rec.intervalsDays ?? rec.intervals_days) as unknown[]
      : [];
    const intervalsDays = intervalsRaw
      .map((n) => Math.round(Number(n)))
      .filter((n) => Number.isFinite(n))
      .slice(0, 24);

    const minAmount =
      typeof rec.minAmount === "number"
        ? rec.minAmount
        : typeof rec.min_amount === "number"
          ? rec.min_amount
          : amounts.length
            ? Math.min(...amounts)
            : undefined;
    const maxAmount =
      typeof rec.maxAmount === "number"
        ? rec.maxAmount
        : typeof rec.max_amount === "number"
          ? rec.max_amount
          : amounts.length
            ? Math.max(...amounts)
            : undefined;
    const isFixedAmount =
      typeof rec.isFixedAmount === "boolean"
        ? rec.isFixedAmount
        : typeof rec.is_fixed_amount === "boolean"
          ? rec.is_fixed_amount
          : minAmount !== undefined && maxAmount !== undefined
            ? minAmount === maxAmount
            : undefined;

    const dirRaw = asString(rec.direction);
    const typicalCents =
      typeof rec.typicalCents === "number" && Number.isFinite(rec.typicalCents)
        ? Math.round(rec.typicalCents)
        : typeof rec.cents === "number" && Number.isFinite(rec.cents)
          ? Math.round(rec.cents)
          : undefined;
    const direction: "expense" | "income" =
      dirRaw === "income" || (typicalCents !== undefined && typicalCents > 0) ? "income" : "expense";

    const formattedAmounts = asStringArray(rec.formattedAmounts ?? rec.formatted_amounts, 12, 40);
    const detectedCadence = asString(rec.detectedCadence ?? rec.detected_cadence ?? rec.frequency);
    const currentCategory = asString(rec.currentCategory ?? rec.current_category ?? rec.category);
    const accounts = asStringArray(rec.accounts, 4, 80);
    const sampleDescriptions = asStringArray(
      rec.sampleDescriptions ?? rec.sample_descriptions,
      3,
      160,
    ).map((s) => anonymizeCell(s, 160));
    const firstDate = asString(rec.firstDate ?? rec.first_date ?? rec.first) ?? dates[0];
    const coreRecurringId = asString(rec.coreRecurringId ?? rec.core_recurring_id ?? rec.id);

    items.push({
      payee: payee.slice(0, 180),
      count,
      currency,
      amounts,
      ...(formattedAmounts.length ? { formattedAmounts } : {}),
      ...(minAmount !== undefined ? { minAmount } : {}),
      ...(maxAmount !== undefined ? { maxAmount } : {}),
      ...(isFixedAmount !== undefined ? { isFixedAmount } : {}),
      dates,
      ...(intervalsDays.length ? { intervalsDays } : {}),
      ...(detectedCadence ? { detectedCadence } : {}),
      direction,
      ...(currentCategory ? { currentCategory } : {}),
      ...(accounts.length ? { accounts } : {}),
      ...(sampleDescriptions.length ? { sampleDescriptions } : {}),
      ...(firstDate ? { firstDate } : {}),
      ...(coreRecurringId ? { coreRecurringId } : {}),
      ...(typicalCents !== undefined ? { typicalCents } : {}),
    });
  }

  return items;
}

export function buildRecurringFromLedger(book: Book, ledger: Ledger): RecurringQueueItem[] {
  const coreDetected = recurring(ledger, book.changes, undefined, 2);
  const dismissedIds = new Set(
    book.changes.filter((c) => c.type === "dismiss").map((c) => c.id),
  );
  const plannedPayees = new Set(
    book.changes
      .filter((c): c is Plan => c.type === "plan" && !c.proposed)
      .flatMap((c) => [normalizePayeeKey(c.name), ...(c.match ? [normalizePayeeKey(c.match)] : [])]),
  );

  const byKey = new Map<string, Entry[]>();
  for (const row of ledger.rows) {
    if (
      row.ignored ||
      row.pair ||
      (row.flow !== "expense" && row.flow !== "income") ||
      !row.cents ||
      row.cents < 0 !== (row.flow === "expense")
    ) {
      continue;
    }
    const name = entryPayee(row);
    if (!name || name.length > 180) continue;
    const key = normalizePayeeKey(name);
    const bucket = byKey.get(key) ?? [];
    bucket.push(row);
    byKey.set(key, bucket);
  }

  const results: RecurringQueueItem[] = [];
  const addedKeys = new Set<string>();

  function buildItem(
    payeeName: string,
    rows: Entry[],
    coreHit?: (typeof coreDetected)[number],
  ): RecurringQueueItem {
    const sorted = rows.slice().sort((a, b) => a.date.localeCompare(b.date));
    const currency = coreHit?.currency ?? sorted[0].currency;
    const amounts = sorted.map((r) => Number((Math.abs(r.cents) / 100).toFixed(2)));
    const formattedAmounts = sorted.map((r) => money(Math.abs(r.cents), r.currency));
    const minAmount = Math.min(...amounts);
    const maxAmount = Math.max(...amounts);
    const dates = sorted.map((r) => r.date);
    const intervalsDays: number[] = [];
    for (let i = 1; i < dates.length; i++) {
      intervalsDays.push(Math.round((Date.parse(dates[i]) - Date.parse(dates[i - 1])) / 86400000));
    }
    const latest = sorted[sorted.length - 1];
    return {
      payee: payeeName,
      count: coreHit?.count ?? sorted.length,
      currency,
      amounts: amounts.slice(-12),
      formattedAmounts: formattedAmounts.slice(-12),
      minAmount,
      maxAmount,
      isFixedAmount: minAmount === maxAmount,
      dates: dates.slice(-12),
      intervalsDays: intervalsDays.slice(-11),
      detectedCadence: coreHit && coreHit.frequency !== "once" ? coreHit.frequency : "irregular",
      direction: (coreHit ? coreHit.cents : latest.cents) > 0 ? "income" : "expense",
      currentCategory: latest.category,
      accounts: [...new Set(sorted.map((r) => r.account))].slice(0, 4),
      sampleDescriptions: [...new Set(sorted.map((r) => anonymizeCell(r.description, 160)))].slice(0, 3),
      firstDate: coreHit?.first ?? dates[0],
      ...(coreHit ? { coreRecurringId: coreHit.id, typicalCents: coreHit.cents } : { typicalCents: latest.cents }),
    };
  }

  // 1. All core fixed-amount recurring candidates (2+ occurrences)
  for (const hit of coreDetected) {
    if (dismissedIds.has(hit.id)) continue;
    const key = normalizePayeeKey(hit.name);
    if (addedKeys.has(key) || plannedPayees.has(key)) continue;
    const rows = (byKey.get(key) ?? []).filter(
      (r) => r.currency === hit.currency && r.cents === hit.cents,
    );
    if (!rows.length) continue;
    addedKeys.add(key);
    results.push(buildItem(hit.name, rows, hit));
    if (results.length >= 60) return results;
  }

  // 2. Frequent repeating expense payees (3+ entries across 2+ months) for variable-bill vs decoy classification
  const extraPayees = [...byKey.entries()]
    .filter(([key, rows]) => {
      if (addedKeys.has(key) || plannedPayees.has(key)) return false;
      const expenses = rows.filter((r) => r.flow === "expense");
      if (expenses.length < 3) return false;
      const distinctMonths = new Set(expenses.map((r) => r.date.slice(0, 7)));
      return distinctMonths.size >= 2;
    })
    .sort((a, b) => b[1].length - a[1].length);

  for (const [key, rows] of extraPayees) {
    if (results.length >= 60) break;
    addedKeys.add(key);
    const expenses = rows.filter((r) => r.flow === "expense");
    results.push(buildItem(entryPayee(expenses[0]), expenses));
  }

  return results;
}

export async function handleCreateAiJob(
  request: Request,
  env: Env,
  userId: string,
): Promise<Response> {
  const body = createJobSchema.parse(await readBody(request, 2_000_000));
  const kind = body.kind;
  const rawPayload = body.payload ?? {};
  const returnPath = sanitizeReturnPath(body.returnPath, kind);

  let storedPayload: Record<string, unknown>;
  let totalItems: number;

  if (kind === "columns") {
    const normalizedCols = normalizeColumnsPayload(rawPayload);
    storedPayload = { ...normalizedCols };
    totalItems = 1;
  } else if (kind === "categories") {
    const incomingItems = Array.isArray(rawPayload.items) ? rawPayload.items : null;
    if (incomingItems) {
      // Zero-ledger-rebuild fast path: browser sent pre-grouped payees from loaded ledger.
      const items = normalizeIncomingCategoryItems(incomingItems);
      const categories = asStringArray(rawPayload.categories, 100, 80);
      const existingRulesSummary = normalizeExistingRules(rawPayload.existingRulesSummary);
      storedPayload = {
        items,
        categories: categories.length ? categories : [...expenseCategories].sort(),
        existingRulesSummary,
        completedPayees: [] as string[],
      };
      totalItems = items.length;
    } else {
      const book = await loadBook(env.DB);
      const ledger = makeLedger(book);
      const computed = buildCategoriesFromLedger(book, ledger);
      storedPayload = {
        items: computed.items,
        categories: computed.categories,
        existingRulesSummary: computed.existingRulesSummary,
        completedPayees: [] as string[],
      };
      totalItems = computed.items.length;
    }
  } else {
    const incomingRaw = Array.isArray(rawPayload.items)
      ? rawPayload.items
      : Array.isArray(rawPayload.candidates)
        ? rawPayload.candidates
        : null;
    if (incomingRaw) {
      const items = normalizeIncomingRecurringItems(incomingRaw);
      storedPayload = {
        items,
        completedPayees: [] as string[],
      };
      totalItems = items.length;
    } else {
      const book = await loadBook(env.DB);
      const ledger = makeLedger(book);
      const items = buildRecurringFromLedger(book, ledger);
      storedPayload = {
        items,
        completedPayees: [] as string[],
      };
      totalItems = items.length;
    }
  }

  const now = Date.now();
  const id = crypto.randomUUID();
  const status: AiJobStatus = totalItems === 0 ? "completed" : "pending";
  const payloadJson = JSON.stringify(storedPayload);

  if (new TextEncoder().encode(payloadJson).length > 1_850_000) {
    // Strip optional per-entry IDs if the serialized payload nears D1's 2 MB row limit.
    if (Array.isArray(storedPayload.items)) {
      storedPayload.items = storedPayload.items.map((item) => {
        const rec = { ...asRecord(item) };
        delete rec.entries;
        return rec;
      });
    }
  }

  await env.DB.prepare(
    `INSERT INTO ai_job
      (id, userId, kind, status, payload, result, totalItems, processedItems, returnPath, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, NULL, ?, 0, ?, ?, ?)`,
  )
    .bind(id, userId, kind, status, JSON.stringify(storedPayload), totalItems, returnPath, now, now)
    .run();

  const record: AiJobRecord = {
    id,
    kind,
    status,
    payload: storedPayload,
    result: null,
    totalItems,
    processedItems: 0,
    remainingItems: totalItems,
    returnPath,
    createdAt: now,
    updatedAt: now,
  };

  return Response.json(record, { status: 201 });
}

export async function getJobById(
  env: Env,
  userId: string,
  jobId: string,
): Promise<AiJobRecord | null> {
  const row = await env.DB.prepare(
    `SELECT id, userId, kind, status, payload, result, totalItems, processedItems, returnPath, createdAt, updatedAt
     FROM ai_job WHERE id = ? AND userId = ?`,
  )
    .bind(jobId, userId)
    .first<AiJobRow>();
  return row ? parseAiJobRow(row) : null;
}

export async function getLatestActiveJob(
  env: Env,
  userId: string,
  kind: AiJobKind,
): Promise<AiJobRecord | null> {
  const row = await env.DB.prepare(
    `SELECT id, userId, kind, status, payload, result, totalItems, processedItems, returnPath, createdAt, updatedAt
     FROM ai_job
     WHERE userId = ? AND kind = ? AND status IN ('pending', 'in_progress')
     ORDER BY updatedAt DESC
     LIMIT 1`,
  )
    .bind(userId, kind)
    .first<AiJobRow>();
  return row ? parseAiJobRow(row) : null;
}

export async function handleGetAiJob(
  env: Env,
  userId: string,
  jobId: string,
): Promise<Response> {
  const job = await getJobById(env, userId, jobId);
  if (!job) return fail("AI job not found.", 404);
  return Response.json(job);
}

export async function handleListAiJobs(env: Env, userId: string): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT id, userId, kind, status, payload, result, totalItems, processedItems, returnPath, createdAt, updatedAt
     FROM ai_job
     WHERE userId = ?
     ORDER BY updatedAt DESC
     LIMIT 30`,
  )
    .bind(userId)
    .all<AiJobRow>();
  return Response.json(results.map(parseAiJobRow));
}

export async function getPendingJobCounts(env: Env, userId: string): Promise<{
  columns: number;
  categories: number;
  recurring: number;
  jobs: {
    id: string;
    kind: AiJobKind;
    status: AiJobStatus;
    totalItems: number;
    processedItems: number;
    remainingItems: number;
  }[];
}> {
  const { results } = await env.DB.prepare(
    `SELECT id, userId, kind, status, payload, result, totalItems, processedItems, returnPath, createdAt, updatedAt
     FROM ai_job
     WHERE userId = ? AND status IN ('pending', 'in_progress')
     ORDER BY updatedAt DESC
     LIMIT 20`,
  )
    .bind(userId)
    .all<AiJobRow>();

  const parsed = results.map(parseAiJobRow);
  const latestByKind = new Map<AiJobKind, AiJobRecord>();
  for (const job of parsed) {
    if (!latestByKind.has(job.kind)) latestByKind.set(job.kind, job);
  }

  return {
    columns: latestByKind.get("columns")?.remainingItems ?? 0,
    categories: latestByKind.get("categories")?.remainingItems ?? 0,
    recurring: latestByKind.get("recurring")?.remainingItems ?? 0,
    jobs: parsed.map((j) => ({
      id: j.id,
      kind: j.kind,
      status: j.status,
      totalItems: j.totalItems,
      processedItems: j.processedItems,
      remainingItems: j.remainingItems,
    })),
  };
}

export async function loadPendingQueue(
  env: Env,
  userId: string,
  kind: AiJobKind,
  jobId?: string,
  limit?: number,
): Promise<PendingQueueResult> {
  const effectiveLimit = Math.min(
    MAX_BATCH_LIMIT,
    Math.max(1, Math.floor(limit ?? DEFAULT_BATCH_LIMIT)),
  );
  const budgetHint: BatchBudgetHint =
    kind === "columns"
      ? {
          maxPerBatch: 1,
          maxPerSession: 1,
          guidance: "Inspect the headers and sample rows, then call save_layout once to return the mapping.",
        }
      : {
          maxPerBatch: DEFAULT_BATCH_LIMIT,
          maxPerSession: MAX_SESSION_ITEMS,
          guidance: `Process at most ${DEFAULT_BATCH_LIMIT} items per write call and at most ${MAX_SESSION_ITEMS} items per chat session (2 batches) so context stays accurate. If more remain, stop and direct the user back to Anarchist Banker to launch the next fresh batch.`,
        };

  let job: AiJobRecord | null = null;
  if (jobId) {
    const candidate = await getJobById(env, userId, jobId);
    if (candidate && candidate.kind === kind) job = candidate;
  } else {
    job = await getLatestActiveJob(env, userId, kind);
  }

  // Fast path (~1-2 ms CPU): read directly from the D1 ai_job snapshot without rebuilding the ledger.
  if (job) {
    const returnPath = job.returnPath ?? DEFAULT_RETURN_PATHS[kind];
    if (kind === "columns") {
      const done = job.status === "completed";
      return {
        jobId: job.id,
        kind: "columns",
        status: job.status,
        batch: done ? [] : [{ job_id: job.id, ...job.payload }],
        totalRemaining: done ? 0 : 1,
        totalItems: 1,
        processedItems: job.processedItems,
        batchBudgetHint: budgetHint,
        returnPath,
        source: "job",
      };
    }

    const rawItems = Array.isArray(job.payload.items) ? job.payload.items : [];
    const completed = new Set(
      asStringArray(job.payload.completedPayees, 5000).map((p) => normalizePayeeKey(p)),
    );
    const remaining = rawItems.filter((item) => {
      const rec = asRecord(item);
      const name = asString(rec.payee ?? rec.name) ?? "";
      return name ? !completed.has(normalizePayeeKey(name)) : false;
    });

    // Omit internal entry ID arrays from the model-facing batch payload to keep tokens lean.
    const batch = remaining.slice(0, effectiveLimit).map((item) => {
      const rec = { ...asRecord(item) };
      delete rec.entries;
      return rec;
    });

    const categories =
      kind === "categories"
        ? asStringArray(job.payload.categories, 100, 80)
        : undefined;
    const existingRulesSummary =
      kind === "categories"
        ? normalizeExistingRules(job.payload.existingRulesSummary)
        : undefined;

    return {
      jobId: job.id,
      kind,
      status: job.status,
      batch,
      totalRemaining: remaining.length,
      totalItems: job.totalItems,
      processedItems: job.processedItems,
      ...(categories?.length ? { categories } : {}),
      ...(existingRulesSummary ? { existingRulesSummary } : {}),
      batchBudgetHint: budgetHint,
      returnPath,
      source: "job",
    };
  }

  // Fallback path when no ai_job exists (e.g. user opened AI directly without clicking from Banker UI).
  if (kind === "columns") {
    return {
      jobId: null,
      kind: "columns",
      status: "completed",
      batch: [],
      totalRemaining: 0,
      totalItems: 0,
      processedItems: 0,
      batchBudgetHint: budgetHint,
      returnPath: DEFAULT_RETURN_PATHS.columns,
      source: "ledger",
    };
  }

  const book = await loadBook(env.DB);
  const ledger = makeLedger(book);

  if (kind === "categories") {
    const computed = buildCategoriesFromLedger(book, ledger);
    const batch = computed.items.slice(0, effectiveLimit).map((item) => {
      const visible = { ...item };
      delete visible.entries;
      return visible;
    });
    return {
      jobId: null,
      kind: "categories",
      status: computed.items.length ? "pending" : "completed",
      batch,
      totalRemaining: computed.items.length,
      totalItems: computed.items.length,
      processedItems: 0,
      categories: computed.categories,
      existingRulesSummary: computed.existingRulesSummary,
      batchBudgetHint: budgetHint,
      returnPath: DEFAULT_RETURN_PATHS.categories,
      source: "ledger",
    };
  }

  const candidates = buildRecurringFromLedger(book, ledger);
  const batch = candidates.slice(0, effectiveLimit).map((item) => {
    const visible = { ...item };
    delete visible.coreRecurringId;
    delete visible.typicalCents;
    return visible;
  });
  return {
    jobId: null,
    kind: "recurring",
    status: candidates.length ? "pending" : "completed",
    batch,
    totalRemaining: candidates.length,
    totalItems: candidates.length,
    processedItems: 0,
    batchBudgetHint: budgetHint,
    returnPath: DEFAULT_RETURN_PATHS.recurring,
    source: "ledger",
  };
}

export async function recordJobProgress(
  env: Env,
  jobId: string,
  userId: string,
  update: {
    processedDelta?: number;
    status?: AiJobStatus;
    result?: unknown;
    remainingPayees?: string[];
    completedPayees?: string[];
  },
): Promise<AiJobRecord | null> {
  const existing = await getJobById(env, userId, jobId);
  if (!existing) return null;

  const nextPayload: Record<string, unknown> = { ...existing.payload };
  let remainingCount = existing.remainingItems;

  if (Array.isArray(nextPayload.items)) {
    const completedSet = new Set(
      asStringArray(nextPayload.completedPayees, 5000).map((p) => normalizePayeeKey(p)),
    );

    if (update.completedPayees?.length) {
      for (const p of update.completedPayees) completedSet.add(normalizePayeeKey(p));
    }

    if (update.remainingPayees) {
      const keepKeys = new Set(update.remainingPayees.map((p) => normalizePayeeKey(p)));
      for (const item of nextPayload.items) {
        const rec = asRecord(item);
        const name = asString(rec.payee ?? rec.name);
        if (name && !keepKeys.has(normalizePayeeKey(name))) {
          completedSet.add(normalizePayeeKey(name));
        }
      }
    }

    const filteredItems = nextPayload.items.filter((item) => {
      const rec = asRecord(item);
      const name = asString(rec.payee ?? rec.name);
      return name ? !completedSet.has(normalizePayeeKey(name)) : false;
    });

    nextPayload.items = filteredItems;
    nextPayload.completedPayees = [...completedSet];
    remainingCount = filteredItems.length;
  } else if (update.status === "completed") {
    remainingCount = 0;
  }

  const delta = Math.max(0, Math.floor(update.processedDelta ?? 0));
  let nextProcessed = existing.processedItems + delta;
  if (existing.totalItems > 0 && Array.isArray(existing.payload.items)) {
    nextProcessed = Math.max(nextProcessed, existing.totalItems - remainingCount);
  }
  if (existing.totalItems > 0) {
    nextProcessed = Math.min(existing.totalItems, nextProcessed);
  }
  if (update.status === "completed" && existing.totalItems > 0) {
    nextProcessed = existing.totalItems;
    remainingCount = 0;
  }

  const nextStatus: AiJobStatus =
    update.status ??
    (remainingCount === 0
      ? "completed"
      : nextProcessed > 0
        ? "in_progress"
        : existing.status);

  const nextResult = update.result !== undefined ? update.result : existing.result;
  const now = Date.now();

  await env.DB.prepare(
    `UPDATE ai_job
     SET status = ?, payload = ?, result = ?, processedItems = ?, updatedAt = ?
     WHERE id = ? AND userId = ?`,
  )
    .bind(
      nextStatus,
      JSON.stringify(nextPayload),
      nextResult === null || nextResult === undefined ? null : JSON.stringify(nextResult),
      nextProcessed,
      now,
      jobId,
      userId,
    )
    .run();

  return {
    ...existing,
    status: nextStatus,
    payload: nextPayload,
    result: nextResult,
    processedItems: nextProcessed,
    remainingItems: nextStatus === "completed" ? 0 : remainingCount,
    updatedAt: now,
  };
}

export async function logAgentActivity(
  env: Env,
  input: {
    userId: string;
    clientName?: string;
    tool: string;
    reason: string;
    summary: string;
    mutated: boolean;
    undoRef?: string;
  },
): Promise<void> {
  try {
    const id = crypto.randomUUID();
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO agent_activity
        (id, userId, clientName, tool, reason, summary, mutated, undoRef, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        input.userId,
        input.clientName?.slice(0, 120) ?? null,
        input.tool.slice(0, 80),
        input.reason.slice(0, 500),
        input.summary.slice(0, 500),
        input.mutated ? 1 : 0,
        input.undoRef?.slice(0, 1000) ?? null,
        now,
      )
      .run();
  } catch {
    // Activity logging is best-effort and must never fail a tool call.
  }
}

export async function handleAgentActivity(env: Env, userId: string): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT id, userId, clientName, tool, reason, summary, mutated, undoRef, createdAt
     FROM agent_activity
     WHERE userId = ?
     ORDER BY createdAt DESC
     LIMIT 50`,
  )
    .bind(userId)
    .all<AgentActivityRow>();

  const items: AgentActivityItem[] = results.map((row) => ({
    id: row.id,
    ...(row.clientName ? { clientName: row.clientName } : {}),
    tool: row.tool,
    reason: row.reason,
    summary: row.summary,
    mutated: Boolean(row.mutated),
    ...(row.undoRef ? { undoRef: row.undoRef } : {}),
    createdAt: Number(row.createdAt),
  }));

  return Response.json(items);
}
