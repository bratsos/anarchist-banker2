import assert from "node:assert/strict";
import { test } from "node:test";
import { runTool } from "../core/assistant.ts";
import { makeLedger, receipts, report } from "../core/ledger.ts";
import { readCsv } from "../core/statements.ts";
import {
  isMerchantTotal,
  localView,
  lookupPlan,
  readView,
  viewSchema,
  latestRange,
  presentView,
  recentWindow,
  supermarket,
} from "../core/views.ts";
import type { Book } from "../core/model.ts";
import { bank, card, wallet } from "./samples.ts";

const purchases = [
  "Date,Description,Account,Amount,Currency,Type,Category",
  "2024-11-30,Migros,Cembra,-200,CHF,Expense,Groceries",
  "2024-12-01,Coop City,Cembra,-30,CHF,Expense,Groceries",
  "2025-01-10,Migros 123,Cembra,-10,CHF,Expense,Groceries",
  "2025-01-11,Migros refund,Cembra,2,CHF,Expense,Groceries",
  "2025-02-10,Coop Vitality,Cembra,-50,CHF,Expense,Groceries",
  "2025-02-10,Coop Mineraloel,Cembra,-51,CHF,Expense,Groceries",
  "2025-02-11,Migros Restaurant,Cembra,-9,CHF,Expense,Dining",
  "2025-03-01,Farmers market,Cembra,-11,CHF,Expense,Groceries",
  "2025-06-01,Coop,Cembra,-150,CHF,Expense,Groceries",
].join("\n");
const euros = [
  "Date,Description,Account,Amount,Currency,Type,Category",
  "2025-03-02,Lidl,Cembra,-10,EUR,Expense,Groceries",
  "2025-03-24,Aldi,Cembra,-8,EUR,Expense,Groceries",
].join("\n");
const book: Book = {
  changes: [],
  rates: { EUR: { "2025-03-01": 0.95 } },
  documents: [bank, card, wallet.replaceAll("Market", "Coop"), purchases, euros].map((csv, i) => ({
    filename: String(i),
    id: String(i),
    imported: i,
    statement: readCsv(csv),
  })),
};
const ledger = makeLedger(book);
const ask = (question: string, prior?: ReturnType<typeof localView>) =>
  localView(question, "2025", prior, "2025-06-12");

await test("merchant totals, transaction search and receipts agree when a card lists the product", () => {
  const prompt = "how much money have I spent in Anthropic";
  const cardRows = [
    "Date,Description,Account,Amount,Currency,Type,Category",
    "2024-12-31,Claude,Card,-30,CHF,Expense,Software",
    "2025-01-01,ANTHROPIC,Card,-20,CHF,Expense,Software",
    "2025-01-02,Claude.ai,Card,5,CHF,Expense,Software",
    "2025-01-03,Claude Monet Museum,Card,-12,CHF,Expense,Travel",
    "2025-01-04,Claude,Card,-100,CHF,Transfer,Transfers",
    "2025-01-05,Unrelated,Card,-15,CHF,Expense,Claude",
  ].join("\n");
  const source = {
    ...book,
    documents: [wallet.replaceAll("Market", "Claude"), cardRows].map((csv, i) => ({
      id: String(i),
      filename: "export.csv",
      imported: i,
      statement: readCsv(csv),
    })),
  };
  const entries = makeLedger(source);
  const view = ask(prompt);
  assert.ok(view);
  const data = readView(entries, view);
  assert.equal(data.total, 101500);
  assert.deepEqual(
    data.rows.map((r) => r.description),
    ["Claude", "Claude", "Claude.ai", "ANTHROPIC"],
  );
  const result = runTool(
    { tool: "spending", search: "Anthropic" },
    { book: source, ledger: entries, quotes: {} },
    "2025",
  );
  assert.match(result.answer, /CHF 1,015\.00/);
  assert.ok(result.filter);
  assert.deepEqual(receipts(entries, result.filter), data.rows);
  assert.deepEqual(receipts(entries, { q: "anthropic", period: "2025" }), data.rows);
  assert.equal(data.unpaired.length, 0);
  assert.equal(readView(entries, { ...view, subject: undefined }).unpaired.length, 2);
  const earlier = localView(prompt, "2024");
  assert.ok(earlier);
  assert.equal(readView(entries, earlier).total, 3000);
  for (const question of [
    prompt,
    "How much did I pay Anthropic?",
    'What did I spend on "Anthropic" in 2025?',
  ]) {
    const direct = ask(question);
    assert.ok(direct && isMerchantTotal(entries, question, direct), question);
    assert.equal(readView(entries, direct).total, data.total);
  }
  for (const question of [
    "Why did I spend on Anthropic?",
    "How much did I spend on Claude?", // Also matches a museum and an unrelated category.
    'What did I spend on "Anthropic" before 2025?',
    'What did I spend on "Anthropic" on weekdays?',
  ]) {
    const parsed = ask(question);
    assert.ok(!parsed || !isMerchantTotal(entries, question, parsed), question);
  }
});

await test("recent months end at the selected past period, never in an unfinished month", () => {
  const prompt = "How much did I spend at supermarkets in the last 6 months?";
  for (const [period, from, to] of [
    ["2025", "2025-07-01", "2025-12-31"],
    ["2025-02", "2024-09-01", "2025-02-28"],
    ["2024-02", "2023-09-01", "2024-02-29"],
    ["2026", "2026-06-01", "2026-11-30"],
    ["2026-12", "2026-06-01", "2026-11-30"],
  ]) {
    const view = localView(prompt, period, undefined, "2026-12-12");
    assert.equal(view?.from, from);
    assert.equal(view?.to, to);
  }
  const explicit = localView("Supermarkets from June to November 2026", "2025", undefined, "2026-12-12");
  assert.equal(explicit?.from, "2026-06-01");
  assert.equal(explicit?.to, "2026-11-30");
});

await test("six complete calendar months span a year, net store refunds and ignore both sides of funding", () => {
  const view = ask("how much money do I spent in supermarkets in the last 6 motnhs");
  assert.ok(view);
  assert.equal(view.from, "2024-12-01");
  assert.equal(view.to, "2025-05-31");
  assert.deepEqual(view.blocks, ["Trend", "Merchants"]);
  const data = readView(ledger, view);
  const limited = makeLedger({ ...book, changes: [{ type: "reporting", id: "start", from: "2025-01-01" }] });
  const partial = readView(limited, view);
  assert.equal(partial.total, data.total - 3000);
  assert.equal(partial.reportingStart, "2025-01-01");
  assert.equal(data.reportingStart, undefined);
  assert.equal(ledger.pairs.length, 2);
  assert.equal(data.total, 104750);
  assert.equal(data.rows.length, 6);
  assert.equal(data.missing.length, 1);
  assert.deepEqual(data.otherGroceries.map((r) => r.description).sort(), [
    "Coop Mineraloel",
    "Coop Vitality",
    "Farmers market",
  ]);
  const example = { ...data.rows[0], merchant: undefined, description: "SKLAVENITIS_STORE_25" };
  assert.equal(supermarket(example), "Sklavenitis");
  assert.equal(supermarket({ ...example, description: "COOP_PRONTO_25" }), undefined);
  assert.deepEqual(
    data.months.map((m) => m.total),
    [3000, 800, 0, 950, 0, 100000],
  );
  assert.equal(data.rows.filter((r) => r.pair || r.flow !== "expense").length, 0);
  assert.equal(ask("Supermarket spending over the last six months")?.from, view.from);
  assert.equal(ask("How much did I spend in the past 3 months?")?.from, "2025-03-01");
  const all = ask("Where did my money go in 2025?");
  assert.ok(all);
  assert.equal(readView(ledger, all).total, report(ledger, "2025").spent);
});

await test("follow-ups keep the previous filters, changing a layout changes no amounts", () => {
  const view = ask("How much did I spend at supermarkets in the last 6 months?");
  assert.ok(view);
  assert.deepEqual(ask("What did I spend at the supermarket in the past six months?"), view);
  assert.deepEqual(ask("How much in supermarkets over the last six months?"), view);
  assert.equal(ask("What about Migros?", view)?.only, "migros");
  assert.equal(ask("Compare with last month", view), undefined);
  const rev = ask("Only Revolut", view);
  assert.ok(rev);
  const table = ask("Show that as a table", rev);
  assert.ok(table);
  assert.deepEqual(table, { ...rev, blocks: ["Table"] });
  assert.deepEqual(readView(ledger, rev).rows, readView(ledger, table).rows);
  assert.equal(readView(ledger, table).total, 100000);
  const compare = ask("Compare with dining", view);
  assert.ok(compare);
  const dining = readView(ledger, compare).other;
  assert.equal(dining?.total, 1700);
  assert.deepEqual(
    dining.rows.map((r) => r.description),
    ["Coffee", "Migros Restaurant"],
  );
  for (const format of ["Show as a table", "Receipts", "By account", "As a chart"]) {
    const next = ask(format, compare);
    assert.ok(next, format);
    const pair = readView(ledger, next);
    assert.equal(pair.total, 104750);
    assert.deepEqual(pair.other?.rows, dining.rows);
  }
  const omitted = ask("Exclude Migros", view);
  assert.ok(omitted);
  assert.equal(readView(ledger, omitted).total, 103950);
  const again = ask("Only Coop", view);
  assert.ok(again);
  assert.equal(readView(ledger, again).total, 103000);
});

await test("gaps, unavailable conversions and unsupported questions cannot become confident totals", () => {
  const view = localView("Supermarkets in the last six months", "2025", undefined, "2026-03-01");
  assert.ok(view);
  assert.equal(readView(ledger, view).rows.length, 0);
  assert.ok(readView(ledger, view).months.every((month) => !month.recorded));
  assert.deepEqual(latestRange(ledger, view), { from: "2025-01-01", to: "2025-06-30" });
  for (const question of [
    "Send 10 to Lidl",
    "Delete supermarket spending",
    "Spending in the past 88 months",
    "Spending between April and July",
    "Tell me a joke",
  ]) {
    assert.equal(ask(question), undefined, question);
  }
  for (const override of [
    { from: "2026-03-01" },
    { to: "2026-02-31" },
    { blocks: ["Script"] },
    { blocks: ["Trend", "Trend"] },
    { total: 1 },
    { html: "<p>Injected</p>" },
    { actions: ["send"] },
    { subject: "" },
  ])
    assert.equal(viewSchema.safeParse({ ...view, ...override }).success, false);
});
await test("a card posting cannot hide a missing month of bank and wallet activity", () => {
  const cardOnly = makeLedger({
    ...book,
    documents: [
      ...book.documents.slice(0, 3),
      {
        filename: "card.csv",
        id: "june",
        imported: 5,
        statement: readCsv(
          card.split("\n")[0] + "\n15.06.2025,Migros,Migros,**** 1212,CHF,12.00,Debit,Posted",
        ),
      },
    ],
  });
  const query = ask("Supermarkets from April to June 2025");
  assert.ok(query);
  const data = readView(cardOnly, query);
  assert.ok(data.months.every((m) => m.recorded));
  assert.ok(data.sourceGaps.includes("No bank or wallet entries in June 2025"));
  assert.equal(data.total, 101200);
  assert.equal(latestRange(cardOnly, query, data), undefined);
  const prior = ["02", "03", "04"].flatMap((month) =>
    (["bank", "wallet", "card"] as const).map((kind) => ({
      ...data.rows[0],
      id: month + kind,
      date: "2025-" + month + "-01",
      kind,
      pair: undefined,
    })),
  );
  const history = { ...cardOnly, rows: [...cardOnly.rows, ...prior] };
  assert.deepEqual(latestRange(history, query), { from: "2025-02-01", to: "2025-04-30" });
  const blank = { ...query, from: "2025-07-01", to: "2025-09-30" };
  const requested = { from: blank.from, to: blank.to };
  const earlier = { ...query, from: "2025-02-01", to: "2025-04-30" };
  assert.deepEqual(latestRange(history, blank), { from: earlier.from, to: earlier.to });
  assert.deepEqual(presentView(history, blank), { view: blank });
  assert.deepEqual(presentView(history, query, requested), { view: earlier, requested });
  assert.deepEqual(presentView(history, blank, { from: query.from, to: query.to }), { view: query });
  const noHits = { ...earlier, subject: "No such store" };
  assert.deepEqual(presentView(history, noHits, { from: earlier.from, to: earlier.to }), { view: noHits });
  for (const text of [
    "Last 3 months of 2025",
    "Last 3 months vs previous 3 months",
    "From May to July 2025",
  ]) {
    assert.equal(recentWindow(text, "2026"), undefined);
  }
  const skipped = { ...history, rows: history.rows.filter((r) => r.id !== "03wallet") };
  assert.equal(latestRange(skipped, query), undefined);
  assert.deepEqual(readView(cardOnly, { ...query, institution: "revolut" }).sourceGaps, []);
  assert.deepEqual(readView(cardOnly, { ...query, from: "2025-05-02", to: "2025-06-27" }).sourceGaps, []);
});

await test("typed refinements retain the window and distinguish including from excluding", () => {
  const original = ask("How much did I spend at supermarkets in the last six months?");
  assert.ok(original);
  for (const prompt of [
    "The same through Revolut",
    "Through Revolut",
    "And how much of that was through Revolut?",
    "What about Revolut?",
    "Show only Revolut",
    "Same for Revolut",
  ]) {
    const next = ask(prompt, original);
    assert.ok(next, prompt);
    assert.equal(readView(ledger, next).total, 100000, prompt);
    assert.equal(next.from, original.from);
    for (const text of [
      "By month",
      "Show monthly totals",
      "Break it down by month",
      "Can you break that down by month?",
      "Please show that as a table",
    ]) {
      assert.deepEqual(ask(text, next), { ...next, blocks: ["Table"] }, text);
    }
  }
  for (const prompt of [
    "Excluding Revolut",
    "How much did I spend at supermarkets in the last 6 months, excluding Revolut?",
    "Supermarket spending without Revolut in the last six months",
  ]) {
    const next = ask(prompt, original);
    assert.ok(next, prompt);
    assert.equal(readView(ledger, next).total, 4750, prompt);
  }
  assert.deepEqual(ask("What about January 2025?", original), {
    ...original,
    from: "2025-01-01",
    to: "2025-01-31",
  });
  assert.deepEqual(ask("And last month?", original), { ...original, from: "2025-05-01", to: "2025-05-31" });
  assert.equal(ask("Only at Coop", original)?.only, "coop");
  assert.equal(ask("What about UBS?", original)?.institution, "ubs");
  assert.equal(ask("Excluding Revolut", ask("Only Revolut", original))?.institution, undefined);
  const lastMonth = ask("How much did I spend at Coop excluding Vitality last month?");
  assert.equal(lastMonth?.omit, "vitality");
  assert.equal(lastMonth?.from, "2025-05-01");
  const without = ask("How much did I spend at supermarkets excluding Coop in the last six months?");
  assert.ok(without);
  assert.equal(readView(ledger, without).total, 1750);
  const named = ask("What did I spend at supermarkets from December 2024 to May 2025?");
  assert.deepEqual(named, original);
  const months = ask("Supermarkets from June to November 2025");
  assert.equal(months?.from, "2025-06-01");
  assert.equal(months?.to, "2025-11-30");
  for (const prompt of [
    "What was my biggest supermarket purchase in the last six months?",
    "Find the Coop purchase of CHF 33.55 on 1 June 2025",
    "What did I spend at supermarkets excluding Coop and Migros?",
    "What did I spend at supermarkets in Basel?",
    "Spending from 2025-01 to 2025-06",
    "How much did I spend over 100 CHF?",
    "Spending from June through July",
    "Supermarkets from November to March 2025",
    "Spending on groceries and dining last month",
    "Spending in 2025-13",
    "Supermarkets last month in the last 6 months",
  ]) {
    assert.equal(ask(prompt), undefined, prompt);
    assert.equal(lookupPlan(prompt, "2025").calls[0].tool, "unknown", prompt);
  }
});
