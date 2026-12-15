import { accountName, reportingStart } from "./model.ts";
import { productTime } from "./revolut.ts";
import type { Book, Change, Plan, Quotes, Snapshot, Statement } from "./model.ts";
import { addDays, convert, lastDay, monthShift, rateOn } from "./money.ts";
import { digest, normalized, categoryRule, receipts, sources } from "./ledger.ts";
import type { Entry, Ledger, Filter } from "./ledger.ts";

// A monthly export can omit a savings pocket that had no activity that month.
// Its last reported balance still belongs to the household.
function walletBalances(statements: Statement[]) {
  const parts = statements.flatMap((s) => s.balance?.products ?? []);
  const dates = new Set(statements.flatMap((s) => (s.balance?.products ? [s.balance.date] : [])));
  parts.sort((a, b) => productTime(a).localeCompare(productTime(b)));
  const last = new Map<string, (typeof parts)[number]>();
  const conflicts = new Set<string>();
  let next = 0;
  return [...dates].sort().map((date) => {
    while (next < parts.length && parts[next].date <= date) {
      const product = parts[next++];
      const previous = last.get(product.name);
      if (!previous || productTime(product) !== productTime(previous)) conflicts.delete(product.name);
      else if (product.cents !== previous.cents) conflicts.add(product.name);
      last.set(product.name, product);
    }
    const products = [...last.values()].sort((a, b) => a.name.localeCompare(b.name));
    return {
      balance: { date, products, cents: products.reduce((n, p) => n + p.cents, 0) },
      conflict: !!conflicts.size,
    };
  });
}

export function portfolio(book: Book, quotes: Quotes, period?: string) {
  const start = reportingStart(book);
  const groups = new Map<string, Statement[]>();
  for (const { statement } of sources(book.documents)) {
    const key = JSON.stringify([statement.kind, accountName(statement), statement.currency]);
    const group = groups.get(key) ?? [];
    group.push(statement);
    groups.set(key, group);
  }
  const accounts = Array.from(groups, ([key, statements]) => {
    const first = statements[0];
    const { currency, kind } = first;
    const dates = new Map<string, Snapshot>();
    const conflicts = new Set<string>();
    let latest = "";
    function record(b: Snapshot) {
      const other = dates.get(b.date);
      if (other && b.cents !== other.cents) conflicts.add(b.date);
      const detail = (s: Snapshot) =>
        (!s.positions?.length ? 0 : s.positions[0].inferredRate ? 2 : 4) + Number(s.netTransfers !== undefined);
      if (!other || detail(b) > detail(other)) dates.set(b.date, b);
    }
    for (const s of statements) {
      for (const row of s.entries) if (row.date > latest) latest = row.date;
      if (s.balance && !s.balance.products) record(s.balance);
      for (const point of s.flex?.history ?? []) record(point);
    }
    for (const wallet of walletBalances(statements)) {
      record(wallet.balance);
      if (wallet.conflict) conflicts.add(wallet.balance.date);
    }
    // Carry pockets forward before applying the reporting date.
    const reporting = [...dates.values()].filter(
      (b) => !period || (b.date.startsWith(period) && (!start || b.date >= start)),
    );
    const history = reporting
      .filter((b) => !conflicts.has(b.date))
      .sort((a, b) => a.date.localeCompare(b.date));
    const events = new Map(
      statements
        .slice()
        .reverse()
        .flatMap((s) => (s.flex?.activity ?? []).map((e) => [e.id, e] as const)),
    );
    const last = reporting
      .map((b) => b.date)
      .sort()
      .at(-1);
    const conflict = !!last && conflicts.has(last);
    const balance = conflict ? undefined : history.at(-1);
    const quote = !period && currency !== "CHF" ? quotes[currency] : undefined;
    const historic = balance && rateOn(book.rates, currency, balance.date);
    const chf = balance ? convert(balance.cents, quote?.value ?? historic?.rate) : null;
    return {
      key,
      name: accountName(first),
      currency,
      kind,
      balance,
      history: start ? history.filter((b) => b.date >= start) : history,
      events: [...events.values()]
        .filter((e) => !start || e.date >= start)
        .sort((a, b) => b.date.localeCompare(a.date)),
      conflict,
      latest,
      chf,
      rate: quote?.value ?? historic?.rate,
      asOf: quote?.asOf ?? historic?.date,
    };
  }).sort((a, b) => (b.chf ?? -Infinity) - (a.chf ?? -Infinity) || a.name.localeCompare(b.name));
  const known = accounts.flatMap((a) => (a.chf === null ? [] : [a.chf]));
  const total = known.length ? known.reduce((n, v) => n + v, 0) : null;
  return { accounts, total, missing: accounts.length - known.length };
}

export function budgetProgress(ledger: Ledger, changes: Change[], period: string) {
  const available = ledger.rows.some((row) => !row.ignored && row.date.startsWith(period));
  const expenses = ledger.rows.filter((row) => row.flow === "expense");
  const firstMonth = ledger.start?.startsWith(period) ? Number(ledger.start.slice(5, 7)) : 1;
  const budgets = changes
    .filter((c) => c.type === "budget")
    .map((b) => {
      const rule = categoryRule(changes, b.id);
      const label = rule?.rename || rule?.id || b.id;
      const key = label.toLowerCase();
      const group = expenses.find((r) => r.group.toLowerCase() === key)?.group;
      const category = expenses.find((r) => r.category.toLowerCase() === key)?.category;
      const name = group || category || label;
      const filter: Filter = { period, scope: "expense", ...(group ? { group } : { category: name }) };
      const spent = receipts(ledger, filter).reduce((n, r) => n - (r.chf ?? 0), 0);
      const missing = receipts(ledger, { ...filter, scope: "missing" }).filter(
        (row) => row.flow === "expense",
      ).length;
      const cap = b.cents * (period.length === 4 ? 13 - firstMonth : 1);
      return { ...b, name, filter, spent, missing, cap };
    });
  return { available, budgets };
}

export function plans(changes: Change[]) {
  return changes.filter((c) => c.type === "plan").filter((p) => !p.proposed);
}

function shiftDue(first: string, frequency: Plan["frequency"], steps: number) {
  if (frequency === "once") return first;
  if (frequency === "weekly") return addDays(first, 7 * steps);
  const months = { monthly: 1, quarterly: 3, yearly: 12 };
  const month = monthShift(first, steps * months[frequency]);
  const target = month + first.slice(7);
  const last = lastDay(month);
  return target > last ? last : target;
}

const near = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= 5 * 86400000;

export function dueDates(plan: Plan, from: string, to: string) {
  const result: string[] = [];
  const end = plan.end && plan.end < to ? plan.end : to;
  for (let i = 0; ; i++) {
    const date = shiftDue(plan.first, plan.frequency, i);
    if (date > end) break;
    if (date >= from) result.push(date);
    if (plan.frequency === "once") break;
  }
  return result;
}

export type Due = { plan: Plan; date: string; entry?: Entry; uncertain?: boolean };
const payee = (row: Entry) => row.merchant || row.description;
function applies(p: Plan, row: Entry) {
  const needle = normalized(p.match || p.name);
  return (
    !!needle &&
    row.currency === p.currency &&
    row.cents === p.cents &&
    row.flow === (p.cents < 0 ? "expense" : "income") &&
    (normalized(row.description).includes(needle) || normalized(payee(row)).includes(needle))
  );
}

// Include neighbours outside the selected period. A month boundary must never let two
// scheduled payments claim the same receipt. Ambiguous receipts stay unconfirmed.
export function occurrences(schedules: Plan[], ledger: Ledger, from: string, to: string): Due[] {
  const windowStart = addDays(from, -10),
    windowEnd = addDays(to, 10);
  const rows = ledger.rows.filter(
    (r) => !r.ignored && r.flow !== "transfer" && r.date >= windowStart && r.date <= windowEnd,
  );
  const claims = new Map<Entry, number>();
  const due: Due[] = [];
  for (const plan of schedules) {
    const matching = rows.filter((r) => applies(plan, r));
    for (const date of dueDates(plan, windowStart, windowEnd)) {
      const matches = matching.filter((r) => near(date, r.date));
      for (const entry of matches) claims.set(entry, (claims.get(entry) ?? 0) + 1);
      if (date >= from && date <= to)
        due.push({
          plan,
          date,
          entry: matches.length === 1 ? matches[0] : undefined,
          uncertain: matches.length > 1,
        });
    }
  }
  for (const item of due)
    if (item.entry && claims.get(item.entry) !== 1) {
      item.entry = undefined;
      item.uncertain = true;
    }
  return due.sort((a, b) => a.date.localeCompare(b.date) || a.plan.name.localeCompare(b.plan.name));
}

export function recurring(ledger: Ledger, changes: Change[], through?: string, minimum: 2 | 3 = 3) {
  const skip = new Set(changes.filter((c) => c.type === "dismiss" || c.type === "plan").map((c) => c.id));
  const schedules = plans(changes);
  const groups = new Map<string, Entry[]>();
  const latest = new Map<string, string>();
  for (const r of ledger.rows) {
    if (r.ignored || (through && r.date > through)) continue;
    if (!latest.has(r.account)) latest.set(r.account, r.date);
    if (
      r.pair ||
      (r.flow !== "expense" && r.flow !== "income") ||
      !r.cents ||
      r.cents < 0 !== (r.flow === "expense")
    )
      continue;
    const name = normalized(payee(r));
    if (!name || payee(r).length > 180) continue;
    const key = JSON.stringify([name, r.currency, r.cents]);
    const series = groups.get(key) ?? [];
    series.push(r);
    groups.set(key, series);
  }
  const suggestions: (Plan & { last: string; count: number })[] = [];
  for (const [key, series] of groups) {
    const r = series[0];
    if (series.length < minimum || schedules.some((p) => applies(p, r))) continue;
    const id = digest(key);
    if (skip.has(id)) continue;
    for (const frequency of ["monthly", "quarterly", "yearly", "weekly"] as const) {
      const expected = (n: number) => shiftDue(r.date, frequency, n);
      // Two missed cycles in this account suggest a past bill. A gap in statement
      // coverage alone is no reason to expire a payment.
      if (addDays(expected(2), 5) < (latest.get(r.account) ?? r.date)) continue;
      let count = 1;
      while (count < series.length && near(expected(-count), series[count].date)) count++;
      if (count < minimum || (count < 3 && frequency === "weekly")) continue;
      const first = expected(1 - count);
      const plan: Plan = {
        type: "plan",
        id,
        name: payee(r),
        currency: r.currency,
        cents: r.cents,
        first,
        frequency,
      };
      const proof = occurrences([plan], ledger, first, shiftDue(first, frequency, count - 1));
      if (!proof.every((d, i) => d.entry === series[count - 1 - i])) continue;
      suggestions.push({ ...plan, last: r.date, count });
      break;
    }
  }
  return suggestions.sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));
}
