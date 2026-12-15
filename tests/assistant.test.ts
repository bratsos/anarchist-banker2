import { test } from "node:test";
import assert from "node:assert/strict";
import { interpret, runTool, toolPlan } from "../core/assistant.ts";
import { addDays, monthShift, today } from "../core/money.ts";
import { budgetProgress } from "../core/finance.ts";
import { makeLedger, receipts } from "../core/ledger.ts";
import type { Book } from "../core/model.ts";
import { readCsv } from "../core/statements.ts";
import { bank, card, wallet } from "./samples.ts";

const book: Book = {
  documents: [bank, card, wallet].map((source, i) => ({
    id: String(i),
    imported: 0,
    filename: String(i),
    statement: readCsv(source),
  })),
  rates: {},
  changes: [],
};
const ledger = makeLedger(book);
const context = { book, ledger, quotes: {} };
const ask = (question: string) => interpret(question, "2025").calls.map((call) => runTool(call, context, "2025"));

await test("answers use actual receipts, and return no data for missing dates or unknown merchants", () => {
  const [all] = ask("How much did I spend in 2025?");
  assert.match(all.answer, /CHF 1,000\.00/);
  assert.equal(all.count, 4);
  assert.equal(all.filter?.scope, "expense");
  const [food] = ask("What did I spend on Market in May 2025?");
  assert.equal(food.count, 2);
  assert.match(food.answer, /CHF 1,000\.00/);
  assert.equal(food.filter?.q?.toLowerCase(), "market");
  for (const q of [
    "How much did I spend on UnknownCorp?",
    "How much did I spend in 2024?",
    "How much income in 2025?",
  ]) {
    assert.equal(ask(q)[0].count, 0);
    assert.doesNotMatch(ask(q)[0].answer, /CHF 0\.00/);
  }
});

await test("the first reporting month limits Assistant totals and the first year's budget", () => {
  const limited: Book = {
    ...book,
    changes: [
      { type: "reporting", id: "start", from: "2025-05-01" },
      { type: "budget", id: "Groceries", cents: 10000 },
    ],
  };
  const ctx = { book: limited, ledger: makeLedger(limited), quotes: {} };
  const earlier = runTool({ tool: "spending", period: "2025-04" }, ctx, "2025");
  assert.equal(earlier.count, 0);
  assert.match(earlier.answer, /Reports start in May 2025/);
  assert.equal(earlier.path, "/settings#data");
  const year = runTool({ tool: "spending", period: "2025" }, ctx, "2025");
  assert.match(year.answer, /May.*Dec.*2025/);
  assert.equal(year.count, runTool({ tool: "spending", period: "2025-05" }, ctx, "2025").count);
  assert.equal(budgetProgress(ctx.ledger, limited.changes, "2025").budgets[0].cap, 80000);
});

await test("top-ups, multi-tool plans, follow-ups and unsupported requests stay confined to read-only tools", () => {
  const [result] = ask("Did Revolut top ups count twice?");
  assert.equal(result.count, 1);
  assert.equal(result.filter?.movement, "top-up");
  const plan = toolPlan.parse({ calls: [{ tool: "spending", period: "2025-05" }, { tool: "income" }] });
  assert.equal(interpret("What about April?", "2025", plan.calls[0]).calls[0].period, "2025-04");
  assert.equal(ask("Delete the whole database")[0].tool, "unknown");
  assert.throws(() => toolPlan.parse({ calls: [{ tool: "delete" }] }));
  assert.throws(() => toolPlan.parse({ calls: [{ tool: "income", period: "2025-13" }] }));
});

await test("an expected EUR rent does not become a receipt, and a missing exchange rate is explicit", () => {
  const rental: Book = {
    documents: [],
    rates: {},
    changes: [
      {
        type: "plan",
        id: "rent",
        name: "Athens rent",
        first: "2025-01-01",
        currency: "EUR",
        cents: 100000,
        match: "Property management",
        frequency: "monthly",
      },
    ],
  };
  function rent() {
    return runTool(
      interpret("Did the Athens rent arrive in March 2025?", "2025").calls[0],
      { book: rental, ledger: makeLedger(rental), quotes: {} },
      "2025",
    );
  }
  assert.match(rent().answer, /no match|unconfirmed/i);
  rental.documents.push({
    id: "r",
    filename: "rent",
    imported: 0,
    statement: readCsv(
      "Date,Description,Account,Amount,Currency\n2025-03-01,Property management,Greek bank,1000,EUR",
    ),
  });
  assert.match(rent().answer, /received/i);
  const income = runTool({ tool: "income" }, { book: rental, ledger: makeLedger(rental), quotes: {} }, "2025");
  assert.match(income.answer, /rate/i);
});

await test("two explicit periods override the default previous period and keep the merchant filter", () => {
  for (const [q, expected] of [
    ["Compare spending on Market in February and May 2025", ["2025-02", "2025-05"]],
    ["Compare spending in 2023 vs 2025", ["2023", "2025"]],
    ["Compare spending in December 2024 to March 2025", ["2024-12", "2025-03"]],
  ] as const)
    assert.deepEqual(
      interpret(q, "2026").calls.map((call) => call.period),
      expected,
    );
  const [feb, may] = ask("Compare spending on Market in February and May 2025");
  assert.equal(feb.count, 0);
  assert.equal(may.count, 2);
  assert.equal(
    interpret("What about April?", "2026", { tool: "spending", period: "2024-09" }).calls[0].period,
    "2024-04",
  );
});

await test("unconfirmed lease drafts are visible and cannot be counted as received", () => {
  const draft: Book = {
    documents: [],
    rates: {},
    changes: [
      {
        type: "plan",
        id: "r",
        name: "Athens rent",
        first: "2026-11-01",
        currency: "EUR",
        cents: 75000,
        frequency: "monthly",
        proposed: true,
      },
    ],
  };
  draft.changes.push({
    type: "plan",
    id: "debt",
    name: "Athens mortgage",
    first: "2026-11-19",
    currency: "EUR",
    cents: -100000,
    frequency: "monthly",
  });
  const check = runTool(
    interpret("Did Athens rent arrive in November 2026?", "2025").calls[0],
    { ...context, book: draft },
    "2025",
  );
  assert.equal(check.count, 0);
  assert.match(check.answer, /draft/i);
  assert.doesNotMatch(check.answer, /received/i);
});

await test("merchant, exact date, refund, currency and follow-up constraints match the drilldown", () => {
  const period = "2025-02";
  const input = [
    "Date,Description,Account,Amount,Currency,Category",
    "2025-02-07,Coop,Main,-51,CHF,Groceries",
    "2025-02-08,Coop,Main,-8,CHF,Groceries",
    "2025-02-09,Bus,Main,-48,CHF,Transit",
    "2025-02-12,Refund,Main,9,CHF,Transit",
  ];
  const files = [input.join("\n"), "Date,Description,Account,Amount,Currency\n2025-02-01,Food,Greek,-10,EUR"];
  const book: Book = {
    ...context.book,
    documents: files.map((x, i) => ({ statement: readCsv(x), filename: "test", id: String(i), imported: i })),
    rates: { EUR: { "2025-01-31": 0.9 } },
  };
  const data = { book, ledger: makeLedger(book), quotes: {} };
  const run = (q: string) => runTool(interpret(q, period).calls[0], data, period);
  const day = run("How much did I spend at Coop on 2025-02-07?");
  assert.equal(day.count, 1);
  assert.match(day.answer, /51\.00/);
  const back = run("Show me my refunds in February 2025");
  assert.equal(back.count, 1);
  assert.match(back.answer, /9\.00/);
  const eur = run("How much did I spend in EUR?");
  assert.equal(eur.count, 1);
  assert.match(eur.answer, /EUR 10\.00/);
  assert.equal(eur.filter?.currency, "EUR");
  const first = interpret("How much did I spend on groceries in January 2025?", period).calls[0];
  const next = interpret("And on transit in February?", period, first).calls[0];
  assert.equal(next.search?.toLowerCase(), "transit");
  assert.equal(next.period, period);
  assert.match(runTool(next, data, period).answer, /39\.00/);
});

await test("broker and historical balance answers respect account, reporting day and dated FX", () => {
  const statements: Book["documents"] = [
    {
      account: "IBKR",
      currency: "CHF",
      balance: {
        date: "2025-02-28",
        cents: 70000,
        positions: [{ symbol: "MOON", quantity: 1, currency: "CHF", value: 70000, cost: 60000, price: 700 }],
      },
    },
    {
      account: "DEGIRO",
      currency: "EUR",
      balance: {
        date: "2025-02-28",
        cents: 100000,
        positions: [{ symbol: "SUN", quantity: 1, currency: "EUR", value: 100000, cost: 90000, price: 1000 }],
      },
    },
  ].map((s) => ({
    id: s.account,
    filename: "export",
    imported: 1,
    statement: { ...s, kind: "broker", entries: [], skipped: 0 },
  }));
  const data: Book = { documents: statements, rates: { EUR: { "2025-02-28": 0.9 } }, changes: [] };
  const run = (q: string) =>
    runTool(
      interpret(q, "2025").calls[0],
      { book: data, ledger: makeLedger(data), quotes: { EUR: { value: 1.1, asOf: "2026-02-01", source: "ECB" } } },
      "2025",
    );
  assert.match(run("What was my IBKR balance in February 2025?").answer, /CHF 700\.00/);
  assert.match(run("What was my net worth in February 2025?").answer, /CHF 1,600\.00/);
  assert.equal(run("What was my net worth on February 1, 2025?").count, 0);
  assert.equal(run("Which stocks do I own at IBKR?").count, 1);
  assert.equal(run("Which stocks do I own?").brokers?.length, 2);
  const matched = run('Show me the stock "SUN"').brokers;
  assert.deepEqual(
    matched?.map((a) => [a.name, a.balance?.positions?.map((p) => p.symbol)]),
    [["DEGIRO", ["SUN"]]],
  );
  assert.equal(run('Show me the stock "SUN" in 2024').count, 0);
  assert.doesNotMatch(run("Which stocks do I own at IBKR?").details?.join(" ") ?? "", /SUN/);
});

await test("explicit matched, unmatched and IBKR transfer questions open the intended set", () => {
  const [result] = ask("Only show me matched Revolut top-ups");
  assert.equal(result.filter?.scope, "paired");
  assert.equal(result.count, 1);
  const [unpaired] = ask("Which wallet top-ups are unmatched?");
  assert.equal(unpaired.count, 0);
  const [fund] = ask("Did I transfer anything to IBKR?");
  assert.equal(fund.count, 0);
});

await test("recurring bill questions exclude one-offs and incoming money, rent arrivals exclude expenses", () => {
  const bill = {
    type: "plan" as const,
    frequency: "monthly" as const,
    first: "2025-01-01",
    cents: -90000,
    currency: "CHF",
    name: "Swiss rent",
    id: "out",
  };
  const data: Book = {
    ...book,
    changes: [
      bill,
      { ...bill, id: "in", name: "Salary", cents: 500000 },
      { ...bill, id: "once", name: "Piano", frequency: "once" },
    ],
  };
  const run = (q: string) => runTool(interpret(q, "2025-01").calls[0], { ...context, book: data }, "2025-01");
  const result = run("Which bills recur?");
  assert.equal(result.details?.length, 1);
  assert.doesNotMatch((result.details ?? []).join(" "), /Piano|Salary/);
  assert.match(run("Did rent arrive?").answer, /No matching/);
});

await test("a wallet qualifier restricts purchases to that account and survives the receipt link", () => {
  const other = readCsv(
    "Date,Description,Account,Amount,Currency\n2025-05-02,Revolut fee,Main,-6,CHF\n2025-05-02,Market,Main,-12,CHF",
  );
  const b = {
    ...book,
    documents: [...book.documents, { filename: "main", statement: other, id: "main", imported: 0 }],
  };
  const l = makeLedger(b);
  for (const question of [
    "How much did I spend through Revolut?",
    "Spending via Revolut in May 2025",
    "Where did my money go on Revolut?",
    "What did I spend at Market using Revolut?",
    "How much was spent on Revolut in 2025?",
  ]) {
    const result = runTool(interpret(question, "2025").calls[0], { book: b, ledger: l, quotes: {} }, "2025");
    assert.match(result.answer, /CHF 1,000\.00/, question);
    assert.equal(result.count, 2);
    assert.ok(result.filter);
    const rows = receipts(l, result.filter);
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.kind === "wallet"));
  }
});

await test("renamed and grouped categories stay in their budgets even when the budget came first", () => {
  const b: Book = {
    ...book,
    changes: [
      { type: "budget", id: "groceries", cents: 22000 },
      { type: "rule", id: "store", contains: "Market", category: "Groceries", flow: "expense" },
      { type: "category", id: "Groceries", parent: "Food", rename: "Shopping" },
      { type: "budget", id: "Food", cents: 50000 },
    ],
  };
  const l = makeLedger(b);
  const result = runTool({ tool: "budgets", period: "2025-05" }, { book: b, ledger: l, quotes: {} }, "2025");
  assert.deepEqual(result.details, ["Shopping · CHF 1,000.00 of CHF 220.00", "Food · CHF 1,000.00 of CHF 500.00"]);
  const summary = budgetProgress(l, b.changes, "2025-05");
  for (const item of summary.budgets) {
    assert.equal(item.spent, 100000);
    assert.equal(receipts(l, item.filter).length, 2);
  }
});

await test("date and merchant qualifiers cannot fall back to the entire selected year", () => {
  assert.equal(ask("How much did I spend in Athens?")[0].count, 0);
  assert.equal(ask("How much did I spend in the past 3 months?")[0].tool, "unknown");
  assert.equal(ask("What did I pay for Coffee?")[0].count, 1);
  assert.equal(ask("Which recurring expenses do I have?")[0].tool, "bills");
  assert.equal(interpret("How many top-ups are missing?", "2025").calls[0].status, "unmatched");
  assert.equal(interpret("Which bills are due next month?", "2025").calls[0].period, monthShift(today(), 1));
  assert.equal(interpret("How much did I spend yesterday?", "2025").calls[0].period, addDays(today(), -1));
  const historical = runTool(
    interpret("EUR exchange rate on 2025-01-02", "2025").calls[0],
    {
      ...context,
      book: { ...book, rates: { EUR: { "2024-12-31": 0.941 } } },
      quotes: { EUR: { value: 1.2, asOf: "2026-01-01", source: "Kraken" } },
    },
    "2025",
  );
  assert.match(historical.details?.join(" ") ?? "", /0\.94100.+2024-12-31/);
  assert.doesNotMatch(historical.details?.join(" ") ?? "", /1\.20000/);
});

await test("historical tools carry forward wallet pockets and flag unpriced budget entries", () => {
  const account: Book = { rates: {}, changes: [{ type: "budget", id: "Groceries", cents: 35000 }], documents: [] };
  for (const [i, product, amount] of [
    [1, "Savings", 700],
    [2, "Current", 45],
    [3, "Current", 25],
  ] as const) {
    const date = "2025-0" + i + "-01";
    account.documents.push({
      id: String(i),
      filename: "wallet",
      imported: i,
      statement: {
        kind: "wallet",
        currency: "CHF",
        account: "Revolut CHF",
        skipped: 0,
        entries: [],
        balance: { date, cents: amount * 100, products: [{ name: product, date, cents: amount * 100 }] },
      },
    });
  }
  const food = readCsv(
    "Date,Account,Amount,Currency,Description,Category\n2025-02-01,Current,-120,EUR,Market,Groceries",
  );
  account.documents.push({ id: "4", filename: "food", statement: food, imported: 4 });
  const lookup = { book: account, ledger: makeLedger(account), quotes: {} };
  const balance = runTool({ tool: "balances", institution: "Revolut", period: "2025-02" }, lookup, "2025");
  assert.match(balance.answer, /CHF 745\.00/);
  const budget = runTool({ tool: "budgets", period: "2025-02" }, lookup, "2025");
  assert.match(budget.answer, /missing|rate/i);
  assert.doesNotMatch(budget.details?.[0] ?? "", /CHF 0\.00 of/);
  const scoped = runTool({ tool: "budgets", institution: "Other", currency: "EUR" }, lookup, "2025");
  assert.equal(scoped.count, 0);
});

await test("income breakdown and mixed transfer answers keep their direction, count and drilldown aligned", () => {
  const extra = readCsv(
    "Date,Description,Account,Amount,Currency,Type,Category\n2025-05-03,Employer,Second,200,CHF,Income,Wages\n2025-05-04,Grocer,Second,-17,CHF,Expense,Food\n2025-05-05,Revolut top-up,Second,-77,CHF,,",
  );
  const added = {
    ...book,
    documents: [...book.documents, { statement: extra, id: "more", filename: "more", imported: 0 }],
  };
  const local = { ...context, book: added, ledger: makeLedger(added) };
  const [call] = interpret("Income by category in 2025", "2025").calls;
  const result = runTool(call, local, "2025");
  assert.equal(result.filter?.scope, "income");
  assert.equal(result.count, 1);
  assert.match(result.answer, /CHF 200.00 income/);
  assert.match(result.details?.join(" ") ?? "", /Wages/);
  const mixed = runTool({ tool: "transfers", movement: "top-up" }, local, "2025");
  assert.equal(mixed.count, 1);
  assert.equal(mixed.filter?.scope, "paired");
  assert.match(mixed.answer, /1 matched.*1 unpaired/);
  const unsupported = runTool({ tool: "bills", institution: "Second" }, local, "2025");
  assert.match(unsupported.answer, /account/);
});
