import { z } from "zod";
import { budgetProgress, dueDates, occurrences, plans, portfolio, recurring } from "./finance.ts";
import { normalized, receipts } from "./ledger.ts";
import type { Ledger, Filter } from "./ledger.ts";
import {
  addDays,
  money,
  months,
  monthShift,
  periodBounds,
  periodName,
  shortDate,
  today,
  rateOn,
} from "./money.ts";
import { accountName, currency, day } from "./model.ts";
import type { Book, Plan, Quotes } from "./model.ts";

const periodPattern = /^(?:19|20|21)\d\d(?:-(?:0[1-9]|1[0-2])(?:-\d\d)?)?$/;
export function validPeriod(value: string) {
  return periodPattern.test(value) && (value.length !== 10 || day.safeParse(value).success);
}
export const reportCall = z
  .object({
    tool: z.enum([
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
      "unknown",
    ]),
    period: z.string().regex(periodPattern).refine(validPeriod).optional(),
    search: z.string().trim().max(100).optional(),
    institution: z.string().trim().min(1).max(80).optional(),
    currency: currency.optional(),
    movement: z.enum(["top-up", "payment", "exchange", "funding"]).optional(),
    status: z.enum(["paired", "unmatched"]).optional(),
    direction: z.enum(["income", "expense"]).optional(),
    repeating: z.boolean().optional(),
  })
  .strict();
export const toolPlan = z.object({ calls: z.array(reportCall).min(1).max(4) }).strict();
export type ToolPlan = z.infer<typeof toolPlan>;
type Call = z.infer<typeof reportCall>;
type Context = { ledger: Ledger; book: Book; quotes: Quotes };
export type Result = {
  tool: Call["tool"];
  answer: string;
  count: number;
  filter?: Filter;
  path?: string;
  details?: string[];
  brokers?: ReturnType<typeof portfolio>["accounts"];
};
export const monthName = months.map((m) => m.slice(0, 3) + "(?:" + m.slice(3) + ")?").join("|");
const namedDate = new RegExp(
  "\\b(?:(\\d{1,2})\\s+)?(" + monthName + ")(?:\\s+(\\d{1,2})(?:st|nd|rd|th)?)?\\b,?",
  "i",
);
const relativeDate = /\b(?:(last|this|next) (month|year)|yesterday|today|tomorrow)\b/i;
const isoDate = /\b(?:19|20|21)\d\d(?:-\d\d(?:-\d\d)?)?\b/;
const units = /\b(CHF|EUR|USD|GBP|AUD|CAD|SEK|NOK|DKK|JPY|PLN|CZK)\b/i;

function previous(p: string) {
  if (p.length === 10) return addDays(p, -1);
  return p.length === 4 ? String(Number(p) - 1) : monthShift(p, -1);
}

export function requestedPeriod(query: string, defaultPeriod: string, now = today()) {
  const relative = query.match(relativeDate);
  if (relative) {
    const step = relative[1] || relative[0];
    const shift =
      step === "next" || step === "tomorrow" ? 1 : step === "last" || step === "yesterday" ? -1 : 0;
    if (relative[2] === "month") return monthShift(now, shift);
    if (relative[2] === "year") return String(Number(now.slice(0, 4)) + shift);
    return addDays(now, shift);
  }
  const explicit = query.match(isoDate)?.[0];
  const date = query.match(namedDate);
  if (!date) return explicit;
  const month = date[2].slice(0, 3).toLowerCase();
  const index = months.findIndex((m) => m.slice(0, 3).toLowerCase() === month);
  const day = date[1] || date[3];
  return (
    (explicit ?? defaultPeriod).slice(0, 4) +
    "-" +
    String(index + 1).padStart(2, "0") +
    (day ? "-" + day.padStart(2, "0") : "")
  );
}

export function withoutPeriod(text: string) {
  return text
    .replace(namedDate, " ")
    .replace(isoDate, " ")
    .replace(relativeDate, " ")
    .trim()
    .replace(/\b(?:in the|in|for|during|on)\s*$/, "")
    .trim();
}

export const institutionPattern = /\b(ibkr|degiro|neon|swisscard|cembra|revolut|nbg|abs|ubs)\b/i;

// Both modes can select only the same read-only operations. An unknown request
// must not silently turn into a household total.
export function interpret(question: string, selected: string, last?: Call): ToolPlan {
  const q = question
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, "");
  const unknown: ToolPlan = { calls: [{ tool: "unknown" }] };
  if (/\b(delete|edit|write|remove|invest in|send|buy|sell|change my)\b/.test(q)) return unknown;
  const compare = /compar|what changed|versus|\bvs\b/.test(q);
  // Only whole calendar periods are supported. Never broaden a range to the default year.
  if (
    /\b(?:weeks?|quarter[s]?|ytd|year.to.date|since|between|past|last \d+|months|years)\b/.test(q) ||
    (!compare && (q.match(new RegExp(isoDate, "g"))?.length ?? 0) > 1)
  )
    return unknown;
  const followUp = /^(and |what about |how about )/.test(q);
  const fallback = (followUp && last?.period) || selected;
  const parts = compare ? q.split(/\s+(?:versus|vs|and|to|with)\s+/) : [];
  const explicitYear = q.match(/\b(?:19|20)\d\d\b/)?.[0];
  const periods = parts
    .map((part) => requestedPeriod(part, explicitYear || fallback))
    .filter((p) => p !== undefined);
  const period = periods[0] || requestedPeriod(q, fallback);
  if ((period && !validPeriod(period)) || periods.some((p) => !validPeriod(p))) return unknown;
  const unit = q.match(units)?.[1]?.toUpperCase();
  const topic = withoutPeriod((periods.length >= 2 ? parts[0] : q).replace(units, " "));
  const quoted = question.match(/["“]([^"”]{1,100})["”]/)?.[1];
  const bank = q.match(institutionPattern)?.[1];
  const income = /income|earn|salary|paycheck|paid me/.test(q);
  const spending = /spend|spent|purchases?|expenses?|cost|pay for|paid for/.test(q);
  const first: Call = { tool: "unknown", period };
  if (/top[\s-]?up|load.+wallet/.test(q)) first.movement = "top-up";
  else if (/card (?:bill|payment)|pay(?:ing|ments? to) (?:my )?card/.test(q)) first.movement = "payment";
  else if (/broker transfer|ibkr (?:withdrawal|deposit)|(?:transfer|funding).*ibkr|ibkr.*transfer/.test(q))
    first.movement = "funding";
  if (first.movement || /transfer|counted? twice|double[\s-]?count|unmatched|unpaired/.test(q)) {
    first.tool = "transfers";
    first.status = /\b(?:unmatched|unpaired|missing)\b/.test(q)
      ? "unmatched"
      : /\b(?:matched|paired)\b/.test(q)
        ? "paired"
        : undefined;
    first.search = quoted || bank;
    first.currency = unit;
  } else if (/exchange rates?|\bfx\b|eur.chf|chf.eur|eur to chf|usd to chf/.test(q)) {
    first.tool = "rates";
    first.currency = unit === "CHF" ? undefined : unit;
  } else if (/net worth|balance|\bassets?\b|\bdebt\b/.test(q)) {
    first.tool = "balances";
    first.search = quoted || bank;
  } else if (/\b(stocks?|shares?|portfolio|holdings?|ibkr|degiro|investments?|funds?)\b/.test(q)) {
    first.tool = "portfolio";
    first.search = quoted || bank;
  } else if (/budget|limit/.test(q)) {
    first.tool = "budgets";
    first.search = quoted || topic.match(/(?:budget|limit) (?:on|for) (.+)$/)?.[1];
  } else if (
    /recur/.test(q) ||
    (/bills?|scheduled|due|arrive|upcoming|mortgage|athens rent/.test(q) && !spending)
  ) {
    first.tool = "bills";
    const subject = q.match(/\b(rent|insurance|mortgage|salary)\b/)?.[1];
    first.search =
      quoted || [/athens/.test(q) ? "Athens" : "", subject].filter(Boolean).join(" ") || undefined;
    first.direction = /arrive|received|income|salary|paid me/.test(q)
      ? "income"
      : /bills?|expenses?|paid|mortgage/.test(q)
        ? "expense"
        : undefined;
    first.repeating = /recur|regular/.test(q);
    first.currency = unit;
  } else {
    if (/\brefunds?\b/.test(q)) first.tool = "refunds";
    else if (/categor|breakdown|where (?:did|does)|what changed/.test(q)) first.tool = "categories";
    else if (spending) first.tool = "spending";
    else if (income) first.tool = "income";
    else if (/find|transactions?|search|payments?/.test(q)) first.tool = "transactions";
    else if (last && followUp) {
      const next = topic.replace(/^(and|what about|how about)\b\s*(?:(?:on|at|from|for)\s+)?/, "").trim();
      if (next.length > 100 || (next && !normalized(next))) return unknown;
      return {
        calls: [
          {
            ...last,
            search: quoted || next || last.search,
            period: period || last.period,
            currency: unit || last.currency,
          },
        ],
      };
    } else return unknown;
    if (first.tool === "categories" && income && !spending) first.direction = "income";
    first.institution = bank;
    const subject = bank
      ? topic
          .replace(
            new RegExp("\\b(?:(?:through|on|via|using|with|from|at|in) (?:my )?)?" + bank + "\\b", "i"),
            " ",
          )
          .replace(/\s+/g, " ")
          .trim()
      : topic;
    first.search =
      quoted ||
      subject
        .match(
          /\b(?:spent|spend|spending|pay|paid|expenses?|income|earn(?:ed)?|payments?|refunds?) (?:for|on|at|from|with|to|in) (.+)$/,
        )?.[1]
        ?.trim();
    if (first.tool === "transactions")
      first.search ||=
        subject
          .replace(
            /^(?:find|show|search|list|transactions?)(?: me)?(?: all)?(?: my)?(?: transactions?)?(?: for)?\s*/,
            "",
          )
          .trim() || undefined;
    first.currency = unit;
  }
  if (first.search && (first.search.length > 100 || !normalized(first.search))) return unknown;
  if (spending && income && first.tool === "spending")
    return { calls: [first, { ...first, tool: "income" }] };
  if (compare && ["income", "spending", "categories"].includes(first.tool)) {
    const a = period || selected;
    return {
      calls: [
        { ...first, period: a },
        { ...first, period: periods[1] || previous(a) },
      ],
    };
  }
  return { calls: [first] };
}

export function runTool(input: Call, context: Context, selected: string): Result {
  const { book, ledger, quotes } = context;
  const { tool, search, movement, institution, currency: unit } = input;
  const period = input.period || selected;
  const subject =
    search && ["spending", "income", "refunds", "categories", "transactions"].includes(tool)
      ? "Matching “" + search + "”"
      : search;
  const name = periodName(period, ledger.start);
  const label = [name, institution, subject, unit && unit + " entries"].filter(Boolean).join(" · ");
  const query = normalized(search ?? "");
  const result = (answer: string, count: number, extra: Partial<Result> = {}): Result => ({
    tool,
    answer,
    count,
    ...extra,
  });
  const empty = () => result("No matching records for " + label + ".", 0);
  if (ledger.start && tool !== "rates" && tool !== "unknown" && periodBounds(period).to < ledger.start)
    return result(
      "Reports start in " +
        periodName(ledger.start.slice(0, 7)) +
        ". Earlier entries are saved in Statements.",
      0,
      { path: "/settings#data" },
    );
  if (
    (tool !== "transfers" && (movement || input.status)) ||
    (tool !== "bills" && input.repeating) ||
    (input.direction &&
      !["bills", "categories", "transactions"].includes(tool) &&
      input.direction !==
        (tool === "income" ? "income" : tool === "spending" || tool === "refunds" ? "expense" : undefined))
  )
    return result("These filters do not apply to this report. Narrow the transaction search instead.", 0);
  if (tool === "bills" && institution)
    return result("Schedules cover the household. Search transactions to filter by account.", 0, {
      path: "/plan",
    });
  if (tool === "rates" && (institution || search))
    return result("Choose a currency and optional date for exchange rates.", 0, { path: "/settings#data" });
  switch (tool) {
    case "income":
    case "spending":
    case "transactions":
    case "categories":
    case "refunds": {
      const scope =
        tool === "transactions"
          ? input.direction
          : tool === "income" || (tool === "categories" && input.direction === "income")
            ? "income"
            : tool === "refunds"
              ? "refunds"
              : "expense";
      const filter: Filter = { period, scope, institution, q: search, currency: unit };
      const rows = receipts(ledger, filter);
      const missing =
        scope && !unit
          ? receipts(ledger, { period, scope: "missing", institution, q: search }).filter((r) =>
              scope === "refunds" ? r.flow === "expense" && r.cents > 0 : r.flow === scope,
            ).length
          : 0;
      const unpaired =
        scope && !query
          ? receipts(ledger, { period, scope: "unmatched", institution, currency: unit }).length
          : 0;
      const caveat =
        (missing ? " " + missing + " excluded for missing exchange rates." : "") +
        (unpaired ? " Partial totals. " + unpaired + " unpaired transfer entries excluded." : "");
      if (!rows.length)
        return missing
          ? result(label + " · No converted entries." + caveat, 0, {
              filter: { period, scope: "missing", institution, q: search },
            })
          : empty();
      if (!scope)
        return result(label + " · " + rows.length + " entries.", rows.length, {
          filter,
          details: rows
            .slice(0, 4)
            .map(
              (r) =>
                shortDate(r.date) +
                " · " +
                (r.merchant || r.description) +
                " · " +
                money(r.cents, r.currency),
            ),
        });
      const totals = new Map<string, number>();
      for (const r of rows) {
        const value = unit ? r.cents : (r.chf ?? 0);
        totals.set(r.group, (totals.get(r.group) ?? 0) + (scope === "expense" ? -value : value));
      }
      const net = Array.from(totals.values()).reduce((a, b) => a + b, 0);
      const details = [...totals]
        .sort((a, b) => b[1] - a[1])
        .slice(0, tool === "categories" ? 6 : 3)
        .map(([k, v]) => k + " · " + money(v, unit));
      const meaning = scope === "expense" ? " spent." : scope === "refunds" ? " refunded." : " income.";
      return result(label + " · " + money(net, unit) + meaning + caveat, rows.length, {
        filter,
        details: totals.size > 1 || tool === "categories" ? details : undefined,
      });
    }
    case "transfers": {
      const filters: Filter = { period, movement, institution, currency: unit, q: search };
      const pairs = receipts(ledger, { ...filters, scope: "paired" });
      const paired = new Set(pairs.map((r) => (r.pair && r.pair < r.id ? r.pair : r.id))).size;
      const pending = receipts(ledger, { ...filters, scope: "unmatched" });
      const scope = input.status || (paired ? "paired" : "unmatched");
      if (!paired && !pending.length) return empty();
      const title =
        movement === "top-up"
          ? "wallet top-ups"
          : movement === "payment"
            ? "card payments"
            : movement === "funding"
              ? "broker transfers"
              : "transfers";
      const credits = pending.filter((r) => r.cents > 0).length;
      const summary =
        scope === "unmatched"
          ? pending.length + " unpaired " + title
          : paired +
            " matched " +
            title +
            (!input.status && pending.length ? " and " + pending.length + " unpaired entries" : "");
      return result(
        name + " · " + summary + ". Neither side counts as spending.",
        scope === "unmatched" ? pending.length : paired,
        {
          filter: { ...filters, scope },
          details: [
            pending.length
              ? movement === "top-up"
                ? credits +
                  " deposits and " +
                  (pending.length - credits) +
                  " outgoing charges still lack a counterpart."
                : credits +
                  " incoming and " +
                  (pending.length - credits) +
                  " outgoing entries still lack a counterpart. They are also excluded."
              : "Every marked entry has a counterpart.",
            "Fees and purchases are counted separately.",
          ],
        },
      );
    }
    case "portfolio":
    case "balances": {
      const eligible = book.documents.filter(
        ({ statement: s }) =>
          (tool === "balances" || s.kind === "broker") &&
          (!unit || s.currency === unit) &&
          (!institution || normalized(accountName(s)).includes(normalized(institution))),
      );
      const subset =
        tool === "portfolio"
          ? eligible
          : eligible.filter((d) => normalized(accountName(d.statement)).includes(query));
      if (!subset.length) return empty();
      const { accounts, missing, total } = portfolio({ ...book, documents: subset }, quotes, input.period);
      if (input.period && !accounts.some((a) => a.balance || a.conflict)) return empty();
      const path = "/wealth";
      if (tool === "balances") {
        const title = input.period
          ? label + " · balances reported in this period, at statement-date rates"
          : "Latest reported balances" + (search ? " · " + search : "");
        const absent = missing;
        return result(
          title +
            " · " +
            (total === null ? "No valuations" : money(total)) +
            (absent ? " · Partial. " + absent + " without a value." : "."),
          accounts.length,
          {
            path,
            details: accounts.map(
              (a) =>
                a.name +
                " · " +
                (a.balance ? money(a.balance.cents, a.currency) + " · " + a.balance.date : "No balance"),
            ),
          },
        );
      }
      // Match tickers exactly before considering an account name (e.g. VT in "Private").
      const symbols = query
        ? accounts.flatMap((account) => {
            const { balance } = account;
            const positions = balance?.positions?.filter((p) => normalized(p.symbol) === query);
            return balance && positions?.length ? [{ ...account, balance: { ...balance, positions } }] : [];
          })
        : [];
      const brokers = (
        symbols.length ? symbols : accounts.filter((a) => normalized(a.name).includes(query))
      ).sort(
        (a, b) =>
          (b.balance?.date ?? "").localeCompare(a.balance?.date ?? "") || a.name.localeCompare(b.name),
      );
      if (!brokers.length) return empty();
      const positions = brokers.flatMap((a) => a.balance?.positions ?? []);
      const details = positions.map(
        (p) =>
          p.symbol +
          " · " +
          p.quantity +
          " shares · " +
          money(p.value, p.currency) +
          (p.inferredRate ? " · currency inferred" : ""),
      );
      if (!positions.length) {
        const incomplete = brokers.some((a) => a.conflict || a.balance?.stocks);
        return result(
          incomplete ? "The statements don’t confirm individual holdings." : "No matching positions.",
          0,
          { path },
        );
      }
      return result(
        positions.length +
          (positions.length === 1 ? " position" : " positions") +
          " · " +
          brokers
            .flatMap((a) => (a.balance?.positions?.length ? [a.name + " on " + a.balance.date] : []))
            .join(", "),
        positions.length,
        { path, details, brokers },
      );
    }
    case "bills": {
      const { from: first, to } = periodBounds(period);
      const from = ledger.start && first < ledger.start ? ledger.start : first;
      const matches = (p: Plan) =>
        (!query || normalized(p.name + " " + (p.match || "")).includes(query)) &&
        (!input.repeating || p.frequency !== "once") &&
        (!unit || p.currency === unit) &&
        (!input.direction || (p.cents > 0 ? "income" : "expense") === input.direction);
      const due = occurrences(plans(book.changes), ledger, from, to).filter((d) => matches(d.plan));
      const drafts = book.changes
        .filter((c) => c.type === "plan")
        .filter((p) => p.proposed && dueDates(p, from, to).length && matches(p));
      const proposed = drafts.map(
        (p) => p.name + " · " + money(p.cents, p.currency) + " · draft, excluded from totals",
      );
      const path = "/plan?period=" + period.slice(0, 7);
      if (!due.length) {
        if (drafts.length)
          return result(label + " · Draft only. No confirmed schedule.", 0, { path, details: proposed });
        const suggestions = recurring(ledger, book.changes, to).filter((p) => p.last >= from && matches(p));
        return result(
          label +
            " · No matching scheduled payments." +
            (suggestions.length ? " " + suggestions.length + " possible patterns to review." : ""),
          0,
          {
            path,
            details: suggestions
              .slice(0, 5)
              .map((p) => p.name + " · " + money(p.cents, p.currency) + " · " + p.frequency),
          },
        );
      }
      const matched = due.filter((item) => item.entry);
      const status =
        due.length === 1
          ? matched.length
            ? due[0].plan.cents > 0
              ? "Received"
              : "Paid"
            : "Unconfirmed"
          : matched.length + " of " + due.length + " matched";
      return result(label + " · " + status + ".", matched.length, {
        path,
        details: [
          ...proposed,
          ...due
            .slice(0, 8)
            .map(
              (d) =>
                d.date +
                " · " +
                d.plan.name +
                " · " +
                money(d.plan.cents, d.plan.currency) +
                (d.entry ? " · matched" : d.uncertain ? " · ambiguous" : " · expected"),
            ),
        ],
      });
    }
    case "budgets": {
      if (institution || unit || period.length === 10)
        return result(
          "Budgets cover a whole household month or year in CHF. Choose a month or year without account or currency filters.",
          0,
          { path: "/plan" },
        );
      const summary = budgetProgress(ledger, book.changes, period);
      const budgets = summary.budgets.filter((b) => normalized(b.name).includes(query));
      if (!budgets.length || !summary.available) return empty();
      const details = budgets.map(
        (b) =>
          b.name +
          " · " +
          (b.missing
            ? b.missing + " missing exchange rates. Budget " + money(b.cap)
            : money(b.spent) + " of " + money(b.cap)),
      );
      const caveat = budgets.some((b) => b.missing) ? " Some entries are missing exchange rates." : "";
      return result(label + " · Spending against budget." + caveat, budgets.length, {
        path: "/plan?period=" + period.slice(0, 7),
        details,
      });
    }
    case "rates": {
      const units = unit ? [unit] : ["EUR", "USD"];
      if (input.period) {
        const { to: date } = periodBounds(period);
        const details = units.flatMap((k) => {
          const rate = rateOn(book.rates, k, date);
          return rate ? [k + " · " + rate.rate.toFixed(5) + " CHF · " + rate.date] : [];
        });
        return result(
          label + (details.length ? " · Closing rates per unit." : " · No closing rates available."),
          details.length,
          { details, path: "/settings#data" },
        );
      }
      const details = units.flatMap((k) =>
        quotes[k]
          ? [k + " · " + quotes[k].value.toFixed(5) + " CHF · " + quotes[k].source + " · " + quotes[k].asOf]
          : [],
      );
      return result(
        details.length ? "Current estimates per unit." : "No current quotes available.",
        details.length,
        { details, path: "/wealth" },
      );
    }
    case "unknown":
      return result("I couldn’t match all the filters locally. Try a store or category and a date range.", 0);
  }
}
