import { z } from "zod";
import {
  institutionPattern,
  interpret,
  monthName,
  requestedPeriod,
  validPeriod,
  withoutPeriod,
} from "./assistant.ts";
import type { ToolPlan } from "./assistant.ts";
import { matchesPayee, normalized, receipts } from "./ledger.ts";
import type { Entry, Ledger } from "./ledger.ts";
import { currency, day } from "./model.ts";
import { lastDay, money, monthShift, periodBounds, periodName, shortDate, today } from "./money.ts";

// A view describes a question. Amounts, labels, links and actions are never model output.
export const block = z.enum(["Trend", "Merchants", "Categories", "Accounts", "Table", "Entries"]);
const term = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((s) => !!normalized(s));
export const viewSchema = z
  .strictObject({
    measure: z.enum(["spending", "income", "refunds"]),
    from: day,
    to: day,
    subject: term.optional(),
    institution: term.optional(),
    currency: currency.optional(),
    only: term.optional(),
    omit: term.optional(),
    excludeInstitution: term.optional(),
    versus: term.optional(),
    blocks: z.array(block).min(1).max(4),
  })
  .refine(
    (v) =>
      v.from <= v.to &&
      v.to.slice(0, 7) < monthShift(v.from, 60) &&
      new Set(v.blocks).size === v.blocks.length,
  );
export type View = z.infer<typeof viewSchema>;
export type Block = z.infer<typeof block>;
export type Breakdown = "Merchants" | "Categories" | "Accounts";

const chains = [
  "Coop",
  "Migros",
  "Aldi",
  "Lidl",
  "Denner",
  "Alnatura",
  "Spar",
  "Volg",
  "Sklavenitis",
  "Coles",
  "Woolworths",
  "Carrefour",
  "Conad",
  "Esselunga",
  "Tesco",
  "REWE",
  "Edeka",
];
const markets = new RegExp("^(" + chains.join("|") + ")\\b", "i");
const otherBusinesses =
  /\b(pronto|mineraloel|mineralöl|vitality|apotheke|tankstelle|petrol|fuel|bank|restaurant|fitness|café|cafe|bau\+hobby|do it|sportx|hotels?)\b/i;
export function supermarket(r: Entry) {
  const description = r.description.replaceAll("_", " ");
  const name = r.merchant?.replaceAll("_", " ") || description;
  if (otherBusinesses.test(name + " " + description)) return;
  const chain = markets.exec(name)?.[0];
  if (chain) return chains.find((c) => c.toLowerCase() === chain.toLowerCase());
  if (/\bsuper\s?markets?\b|supermarkt/i.test(name + " " + r.category)) return name;
  return undefined;
}
export const isMarkets = (subject?: string) => /^(?:the )?super\s?markets?$/i.test(subject || "");

function matches(r: Entry, value: string) {
  if (isMarkets(value)) return !!supermarket(r);
  const key = normalized(value);
  return (
    [r.merchant, r.description, r.category, r.group].some((s) => s && normalized(s).includes(key)) ||
    matchesPayee(r, key)
  );
}

function questionText(question: string) {
  return question
    .toLowerCase()
    .trim()
    .replace(/[?.!]+$/, "")
    .replace(/\s+/g, " ")
    .replace(/^(?:(?:can|could|would) you (?:please )?|please )/, "")
    .replace(
      /^(?:how much(?: money)?|what) (?:have|did|do) (?:i|we) (?:pay|paid) (?:(?:to|for) )?/,
      "spending on ",
    )
    .replace(/^(?:how much(?: money)?|what) (?:have|did|do) (?:i|we) (?:spent|spend) /, "spending ");
}

// A search can also find partial names or categories. Only bypass the model
// when the question asks for a total and every match is the same payee.
export function isMerchantTotal(ledger: Ledger, question: string, view: View) {
  if (view.measure !== "spending" || !view.subject || view.versus) return false;
  if (
    !/^(?:how much(?: money)?|(?:total |my )?spending) (?:in|on|at|for|with|to) /.test(questionText(question))
  )
    return false;
  const key = normalized(view.subject);
  let found = false;
  for (const row of ledger.rows) {
    if (row.ignored || row.flow !== "expense") continue;
    if (matchesPayee(row, key)) found = true;
    else if (matches(row, view.subject)) return false;
  }
  return found;
}

export const displayName = (value: string) =>
  /^(ubs|abs|ibkr|nbg)$/i.test(value) ? value.toUpperCase() : value.charAt(0).toUpperCase() + value.slice(1);
export function viewName(view: View) {
  const name =
    view.only && view.subject ? view.subject + " · " + displayName(view.only) : view.only || view.subject;
  const title = !name
    ? displayName(view.measure)
    : displayName(name) + (view.measure === "spending" ? "" : " " + view.measure);
  return [
    title + (view.versus ? " vs " + displayName(view.versus) : ""),
    view.institution && displayName(view.institution),
    view.omit && "Excluding " + displayName(view.omit),
    view.excludeInstitution && "Excluding " + displayName(view.excludeInstitution),
  ]
    .filter(Boolean)
    .join(" · ");
}
export type DateRange = Pick<View, "from" | "to">;
export type PresentedView = { view: View; requested?: DateRange };
export function rangeName({ from, to }: DateRange) {
  const start = from.slice(0, 7),
    end = to.slice(0, 7);
  if (from.endsWith("-01") && lastDay(end) === to) {
    if (start === end) return periodName(start);
    const sameYear = start.slice(0, 4) === end.slice(0, 4);
    if (sameYear && start.endsWith("-01") && end.endsWith("-12")) return start.slice(0, 4);
    const label = (s: string) => periodName(s).slice(0, 3);
    return (
      label(start) + (sameYear ? "" : " " + start.slice(0, 4)) + " – " + label(end) + " " + end.slice(0, 4)
    );
  }
  return from === to
    ? shortDate(from, true)
    : shortDate(from, from.slice(0, 4) !== to.slice(0, 4)) + " – " + shortDate(to, true);
}

function value(r: Entry, view: View) {
  const cents = view.currency ? r.cents : r.chf;
  if (cents === null) throw new Error("Missing exchange rate.");
  return view.measure === "spending" ? -cents : cents;
}
function bucket(rows: Entry[], view: View) {
  return { rows, total: rows.reduce((n, r) => n + value(r, view), 0) };
}
export type Bucket = ReturnType<typeof bucket>;
export function breakdown(rows: Entry[], view: View, by: Breakdown) {
  const groups = new Map<string, Entry[]>();
  for (const row of rows) {
    const name =
      by === "Accounts"
        ? row.account
        : by === "Categories"
          ? row.group
          : supermarket(row) || row.merchant || row.description;
    const hits = groups.get(name) ?? [];
    hits.push(row);
    groups.set(name, hits);
  }
  return Array.from(groups, ([name, entries]) => ({ name, ...bucket(entries, view) })).sort(
    (a, b) => b.total - a.total || a.name.localeCompare(b.name),
  );
}

function accountRows(ledger: Ledger, { from, to, currency, institution, excludeInstitution }: Partial<View>) {
  const rows = receipts(ledger, { from, to, currency, institution });
  if (!excludeInstitution) return rows;
  const excluded = normalized(excludeInstitution);
  return rows.filter((r) => !normalized(r.account).includes(excluded));
}

function sourceMonths(rows: Entry[]) {
  const months = new Map<string, Set<string>>();
  for (const { date, kind } of rows) {
    const month = date.slice(0, 7);
    const seen = months.get(month) ?? new Set<string>();
    months.set(month, seen.add(kind));
  }
  return months;
}

export function readView(ledger: Ledger, view: View) {
  const { from, to, currency } = view;
  const all = accountRows(ledger, view);
  const included = (r: Entry) =>
    (!view.omit || !matches(r, view.omit)) && (!view.only || matches(r, view.only));
  const candidates = all.filter(
    (r) =>
      r.flow === (view.measure === "income" ? "income" : "expense") &&
      (view.measure !== "refunds" || r.cents > 0) &&
      included(r),
  );
  // One statement can keep the overall chart populated while a different source stops.
  const sources = ["bank", "card", "wallet"].filter((kind) => all.some((r) => r.kind === kind));
  const activity = sourceMonths(all);
  const calendar: { date: string; recorded: boolean }[] = [];
  const sourceGaps: string[] = [];
  for (let date = from.slice(0, 7); date <= to.slice(0, 7); date = monthShift(date, 1)) {
    const seen = activity.get(date);
    calendar.push({ date, recorded: !!seen });
    if (!seen || from > date + "-01" || to < lastDay(date)) continue;
    const absent = sources.filter((kind) => !seen.has(kind));
    if (absent.length) {
      const label = new Intl.ListFormat("en", { type: "disjunction" }).format(absent);
      sourceGaps.push("No " + (currency ? currency + " " : "") + label + " entries in " + periodName(date));
    }
  }
  function series(subject?: string) {
    const found = candidates.filter((r) => !subject || matches(r, subject));
    const missing = found.filter((r) => !currency && r.chf === null);
    const rows = found.filter((r) => currency || r.chf !== null);
    const months = calendar.map((month) => ({
      ...month,
      ...bucket(
        rows.filter((r) => r.date.startsWith(month.date)),
        view,
      ),
    }));
    return { ...bucket(rows, view), months, missing };
  }
  return {
    ...series(view.subject),
    reportingStart: ledger.start && from < ledger.start ? ledger.start : undefined,
    sources,
    sourceGaps,
    other: view.versus ? series(view.versus) : undefined,
    unpaired: all.filter(
      (r) =>
        r.flow === "transfer" &&
        !r.pair &&
        included(r) &&
        (!view.subject || matches(r, view.subject) || (view.versus && matches(r, view.versus))),
    ),
    otherGroceries: isMarkets(view.subject)
      ? candidates.filter((r) => (r.group === "Groceries" || r.category === "Groceries") && !supermarket(r))
      : [],
  };
}
export type ViewData = ReturnType<typeof readView>;

export function sourceNotice({ sourceGaps }: ViewData) {
  return sourceGaps.length > 1 ? sourceGaps.length + " months with gaps by source" : sourceGaps[0];
}

export function viewSummary(data: ViewData, view: View, requested?: DateRange) {
  const amount = (s: Bucket) => (s.rows.length ? money(s.total, view.currency) : "No matching entries");
  const skipped = data.missing.length + (data.other?.missing.length || 0);
  const absent = data.months.filter((m) => !m.recorded).length;
  return [
    requested && "No records for " + rangeName(requested) + " when first asked. Showing earlier dates",
    viewName(view),
    view.from + " – " + view.to,
    amount(data) + (data.other ? " vs " + amount(data.other) : ""),
    data.reportingStart && "Reports start in " + periodName(data.reportingStart.slice(0, 7)),
    absent && absent + " months without records",
    sourceNotice(data),
    skipped && "Missing exchange rates",
    data.unpaired.length && data.unpaired.length + " unpaired transfer entries excluded",
  ]
    .filter(Boolean)
    .join(" · ");
}

// Look for a consecutive window across the sources active near the end of the records.
// One later card statement shouldn't hide an earlier window with bank and wallet activity too.
export function latestRange(
  ledger: Ledger,
  view: View,
  data = readView(ledger, view),
): DateRange | undefined {
  const { institution, excludeInstitution, currency, from, to } = view;
  const empty = data.months.every((month) => !month.recorded);
  if (!empty && !data.sourceGaps.length && data.months.every((month) => month.recorded)) return;
  if (!from.endsWith("-01") || to !== lastDay(to.slice(0, 7))) return;
  const rows = accountRows(ledger, { institution, excludeInstitution, currency, to });
  if (!rows.length) return;
  const activity = sourceMonths(rows);
  const dates = [...activity.keys()].sort().reverse();
  const span = data.months.length - 1;
  const start = monthShift(dates[0], -span);
  const sources = empty
    ? ["bank", "card", "wallet"].filter((kind) => rows.some((r) => r.date >= start && r.kind === kind))
    : data.sources;
  const shared = dates.filter((date) => sources.every((kind) => activity.get(date)?.has(kind)));
  const end =
    shared.find((date, i) => shared[i + span] === monthShift(date, -span)) ?? (empty ? dates[0] : undefined);
  return end ? { from: monthShift(end, -span) + "-01", to: lastDay(end) } : undefined;
}

// Only a relative request with no records at all can move automatically. Keep the requested
// dates for disclosure. Never move a zero-match result just to find a purchase.
export function presentView(ledger: Ledger, planned: View, relative?: DateRange): PresentedView {
  if (!relative) return { view: planned };
  const view = { ...planned, ...relative };
  const data = readView(ledger, view);
  if (data.months.some((m) => m.recorded)) return { view };
  const earlier = latestRange(ledger, view, data);
  return earlier ? { view: { ...view, ...earlier }, requested: relative } : { view };
}

const words = [
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
];
const recent =
  /\b(?:(?:in|over|for|during) )?(?:the )?(?:last|past|previous) (\d+|[a-z]+) (?:full |complete )?(?:months?|motnhs?)\b/;
const monthSpec = "(" + monthName + ")(?: ((?:19|20|21)\\d\\d))?";
const interval = new RegExp(
  "\\b(?:from|between) " + monthSpec + " (?:and|to|through|until) " + monthSpec + "\\b",
  "i",
);
const unsupported =
  /\b(?:delete|edit|write|remove|invest in|send|buy|sell|change my|since|quarters?|weeks?|biggest|largest|smallest|highest|lowest|cheapest|most expensive|median|at least|more than|less than|under|above|over \d+(?!\d| (?:full |complete )?m(?:onth|otnh)s?\b)|ytd)\b|\d[.,]\d|[%<>]/;
const omit = /\b(?:excluding|exclude|without|except|but not) (?:my )?([^,]+)$/;
const isBank = (s: string) => s.match(institutionPattern)?.[0] === s;
const layouts: [RegExp, Block[]][] = [
  [/\b(?:(?:by|per|each) month|monthly (?:totals?|amounts?|breakdown)|month by month|monthly)\b/, ["Table"]],
  [/\b(?:as a |as |in a )?table\b/, ["Table"]],
  [/\b(?:by |per )accounts?\b/, ["Trend", "Accounts"]],
  [/\b(?:by |per )(?:store|merchant|shop)s?\b/, ["Trend", "Merchants"]],
  [/\b(?:by |per )categor(?:y|ies)\b/, ["Trend", "Categories"]],
  [/\b(?:receipts|matching entries|purchases behind it)\b/, ["Entries"]],
  [/\b(?:as a )?(?:bar chart|chart|graph)\b/, ["Trend"]],
];

export function recentWindow(question: string, selected: string, now = today()): DateRange | undefined {
  const q = question.toLowerCase().replace(/\s+/g, " ");
  const range = q.match(recent);
  if (!range) return;
  const rest = q.replace(recent, "");
  // A second period, a comparison to earlier dates or a specific anchor needs its own interpretation.
  if (
    recent.test(rest) ||
    requestedPeriod(rest, selected, now) ||
    /\b(?:since|before|ending|previous|prior|ago|so far)\b/.test(rest)
  )
    return;
  const n = Number(range[1]) || words.indexOf(range[1]) + 1;
  if (!n || n > 60) return;
  const selectedEnd = periodBounds(selected).to.slice(0, 7);
  const end = selectedEnd < now.slice(0, 7) ? selectedEnd : monthShift(now, -1);
  return { from: monthShift(end, 1 - n) + "-01", to: lastDay(end) };
}

function parseWindow(q: string, selected: string, now: string) {
  const named = q.match(interval);
  if (named && named[4]) {
    const from = requestedPeriod(named[1], named[2] || named[4]);
    const to = requestedPeriod(named[3], named[4]);
    if (from && to) return { from: from + "-01", to: lastDay(to) };
  }
  return recentWindow(q, selected, now);
}

function followUp(q: string, view: View, modified: boolean) {
  if (modified && /^(?:and|then|what about|how about|the same|same|show me|for)$/.test(q)) return view;
  const short = q
    .replace(/^(?:and |then )?/, "")
    .replace(/^(?:(?:the )?same |(?:what|how) about |how much (?:of (?:that|this|it) )?(?:was |is )?)/, "");
  if (
    modified &&
    /^(?:show|display|break|split|group|list)?(?: ?(?:me|it|that|this|down|the same|please))*$/.test(short)
  )
    return view;
  if (short === "all accounts") return { ...view, institution: undefined, excludeInstitution: undefined };
  const bank = short
    .replace(/^(?:show )?(?:only |just |filter to )?(?:(?:on|with|from|through|via|using|for) )?(?:my )?/, "")
    .replace(/ (?:card|account|only)$/, "");
  if (isBank(bank)) return { ...view, institution: bank, excludeInstitution: undefined };
  if (chains.some((c) => c.toLowerCase() === short)) return { ...view, only: short };
  const only = short.match(/^(?:only|just|filter to|show only) (?:at |from )?(.+)$/)?.[1];
  if (only) return { ...view, only };
  const versus = short.match(/^(?:compare(?: (?:this|it|that))? (?:with|to)|vs|versus) (.+)$/)?.[1];
  if (versus) return { ...view, versus, blocks: ["Trend"] as Block[] };
  return undefined;
}

// Extract modifiers before routing to the ordinary report parser. If a requested
// constraint is left over, decline the lookup rather than showing a wider total.
export function localView(question: string, selected: string, last?: View, now = today()): View | undefined {
  let q = questionText(question);
  if (unsupported.test(q)) return;
  let dates = parseWindow(q, selected, now);
  if (dates) q = q.replace(interval, "").replace(recent, "").trim();
  if (recent.test(q) || interval.test(q) || /\b(months|years|motnhs|past|last \d+|between)\b/.test(q)) return;
  const single = requestedPeriod(q, last?.to ?? selected, now);
  if (single) {
    if (dates || !validPeriod(single)) return;
    q = withoutPeriod(q);
    if (requestedPeriod(q, selected, now)) return;
    dates = periodBounds(single);
  }
  const layout = layouts.find(([pattern]) => pattern.test(q));
  if (layout) q = q.replace(layout[0], "").trim();
  const blocks = layout?.[1];
  const exclude = q.match(omit)?.[1]?.trim();
  if (exclude && /\b(and|or|but|except|without|excluding|via|through)\b/.test(exclude)) return;
  if (exclude) q = q.replace(omit, "");
  q = q.replace(/[, ]+/g, " ").trim();
  if (/\b(except|exclude|excluding|without|not|besides|outside|minus)\b/.test(q)) return;
  const filters = exclude
    ? isBank(exclude)
      ? { excludeInstitution: exclude, institution: undefined }
      : { omit: exclude }
    : {};
  if (last) {
    const plan = followUp(
      q,
      { ...last, ...dates, ...filters, blocks: blocks ?? last.blocks },
      !!(dates || blocks || exclude),
    );
    if (plan) return viewSchema.safeParse(plan).data;
  }
  q = q
    .replace(/^how much (?:money )?(?:at|on|in|for) /, "spending on ")
    .replace(/^super\s?markets? spending\b/, "spending on supermarkets");
  if (/^(?:show (?:me )?)?super\s?markets?\b/.test(q)) q = "spending on " + q.replace(/^show (?:me )?/, "");
  if (/^(?:groceries|dining|shopping|travel|transport|rent|insurance|subscriptions)\b/.test(q))
    q = "spending on " + q;
  // Quoting a name must not discard extra constraints such as "on weekdays".
  const quoted = q.match(/["“]([^"”]+)["”]/)?.[1];
  const { calls } = interpret(q.replace(/["“”]/g, ""), selected);
  if (quoted && calls[0]?.search !== quoted) return;
  const call = calls[0];
  if (calls.length !== 1 || call.period || (call.search && /\b(?:and|or)\b/.test(call.search))) return;
  const measure =
    call.tool === "categories" ? (call.direction === "income" ? "income" : "spending") : call.tool;
  if (measure !== "income" && measure !== "spending" && measure !== "refunds") return;
  const market = /\bsuper\s?markets?\b/.test(q);
  if (market && call.search && !isMarkets(call.search)) return;
  if (
    market &&
    /\b(super\s?markets?) (in|near|outside|except|excluding|from|on|at|through|via|with) /.test(q) &&
    !call.institution &&
    !call.currency
  )
    return;
  const subject = market ? "Supermarkets" : call.search;
  const bounds = dates || periodBounds(selected);
  const group = subject ? "Merchants" : "Categories";
  return viewSchema.safeParse({
    measure,
    subject,
    ...bounds,
    ...filters,
    institution: call.institution,
    currency: call.currency,
    blocks:
      blocks || (bounds.from.slice(0, 7) === bounds.to.slice(0, 7) ? [group, "Entries"] : ["Trend", group]),
  }).data;
}

export function lookupPlan(question: string, selected: string, prior?: ToolPlan["calls"][number]): ToolPlan {
  const plan = interpret(question, selected, prior);
  const single = plan.calls.length === 1 && plan.calls[0];
  if (
    unsupported.test(question.toLowerCase()) ||
    (single && ["spending", "income", "refunds", "categories"].includes(single.tool))
  )
    return { calls: [{ tool: "unknown" }] };
  return plan;
}
