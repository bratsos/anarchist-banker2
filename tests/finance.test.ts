import assert from "node:assert/strict";
import { test } from "node:test";
import type { Book, Plan, Statement } from "../core/model.ts";
import { makeLedger, report } from "../core/ledger.ts";
import { readCsv } from "../core/statements.ts";
import { occurrences, portfolio, recurring } from "../core/finance.ts";

function household(...statements: Statement[]): Book {
  return {
    rates: {},
    changes: [],
    documents: statements.map((statement, i) => ({ statement, id: "s" + i, filename: String(i), imported: 0 })),
  };
}

const rental: Plan = {
  type: "plan",
  id: "flat",
  name: "Athens rent",
  currency: "EUR",
  cents: 90000,
  first: "2024-01-31",
  frequency: "monthly",
  match: "Rent Athens",
};
const header = "Date,Description,Account,Amount,Currency";
const rent = readCsv(
  [header, ...["01-31", "02-28", "03-31"].map((date) => "2024-" + date + ",Rent Athens,Checking,900,EUR")].join(
    "\n",
  ),
);

await test("month ends stay anchored, a receipt can settle only one item, forecasts never become income", () => {
  const book = household(rent);
  book.changes.push(rental);
  book.rates.EUR = { "2024-01-31": 0.94, "2024-02-27": 0.95, "2024-03-28": 0.97 };
  const ledger = makeLedger(book);
  const due = occurrences([rental], ledger, "2024-01-01", "2024-04-30");
  assert.deepEqual(
    due.map((r) => r.date),
    ["2024-01-31", "2024-02-29", "2024-03-31", "2024-04-30"],
  );
  assert.equal(due.filter((r) => r.entry).length, 3);
  assert.equal(report(ledger, "2024").income, 257400);
  assert.equal(report(ledger, "2024-04").available, false);
  assert.equal(recurring(ledger, []).length, 1);
  assert.equal(recurring(ledger, book.changes).length, 0);
  for (const other of [
    { ...rental, id: "flat2" },
    { ...rental, id: "flat2", first: "2024-02-02" },
  ]) {
    const both = occurrences([rental, other], ledger, "2024-01-01", "2024-03-31");
    const linked = both.filter((r) => r.entry).map((r) => r.entry?.id);
    assert.equal(new Set(linked).size, linked.length);
  }
  for (const different of [
    { currency: "CHF" },
    { cents: -90000 },
    { cents: 89999 },
    { match: "Another address" },
  ]) {
    const all = occurrences([{ ...rental, ...different }], ledger, "2024-01-01", "2024-03-31");
    assert.ok(all.every((r) => !r.entry));
  }
});

await test("a weekly plan skips past its end date, annual plans recover leap day", () => {
  const ledger = makeLedger(household());
  const renew = { ...rental, frequency: "yearly" as const, first: "2024-02-29" };
  assert.deepEqual(
    occurrences([renew], ledger, "2027-01-01", "2028-03-01").map((r) => r.date),
    ["2027-02-28", "2028-02-29"],
  );
  const weekly = { ...rental, frequency: "weekly" as const, end: "2024-02-07" };
  assert.deepEqual(
    occurrences([weekly], ledger, "2024-02-01", "2024-03-01").map((r) => r.date),
    ["2024-02-07"],
  );
});

await test("cash and stock values are already in the broker balance, and old snapshots cannot double it", () => {
  const broker: Statement = {
    kind: "broker",
    account: "Broker",
    currency: "CHF",
    entries: [],
    skipped: 0,
    balance: { date: "2025-12-31", cents: 90000, stocks: 110000, cash: -20000 },
  };
  const loan: Statement = {
    kind: "debt",
    account: "Loan",
    currency: "EUR",
    entries: [],
    skipped: 0,
    balance: { date: "2025-12-30", cents: -30000 },
  };
  const book = household(broker, loan, broker, { ...broker, balance: { date: "2025-11-30", cents: 50000 } }, rent);
  const quotes = { EUR: { value: 0.95, source: "Kraken" as const, asOf: "2025-12-31" } };
  const current = portfolio(book, quotes);
  assert.equal(current.accounts.length, 3);
  assert.equal(current.total, 61500);
  assert.equal(current.missing, 1);
  assert.equal(portfolio(book, {}).total, 90000);
  assert.equal(portfolio(book, {}).missing, 2);
  const conflict = portfolio(household(broker, { ...broker, balance: { date: "2025-12-31", cents: 90001 } }), {});
  assert.equal(conflict.total, null);
  assert.equal(conflict.accounts[0].conflict, true);
});

await test("the last settled wallet entry wins for each product, even across overlapping files", () => {
  const csv = (...rows: string[]) =>
    readCsv(
      ["Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance", ...rows].join(
        "\n",
      ),
    );
  const saving = "Transfer,Savings,2025-01-15 12:00:00,,To pocket,40,0,CHF,COMPLETED,40";
  const early = "Deposit,Current,2025-02-03 09:00:00,,Top up,100,0,CHF,COMPLETED,100";
  const late = "Card Payment,Current,2025-02-02 11:00:00,2025-02-03 10:00:00,Coffee,-4,0,CHF,COMPLETED,96";
  const before = csv(saving, early),
    after = csv(late);
  const variants = [
    [before, after],
    [after, before],
    [before, csv(early, late)],
    [csv(saving, early, late), after],
  ];
  for (const statements of variants) {
    const book = household(...statements);
    assert.equal(portfolio(book, {}).total, 13600);
    assert.equal(report(makeLedger(book), "2025").spent, 400);
  }
  const conflicting = csv(late.replace("COMPLETED,96", "COMPLETED,90"));
  assert.equal(portfolio(household(before, after, conflicting), {}).accounts[0].conflict, true);
  assert.throws(() => csv(early.replace("COMPLETED,100", "COMPLETED,")), /balance/i);
});

await test("bill suggestions must reproduce their own receipts and fade when later statements stop showing them", () => {
  const entries = (dates: string[]) =>
    readCsv([header, ...dates.map((d) => d + ",Insurance,Bank,-80,CHF")].join("\n"));
  const input = entries([
    "2025-02-10",
    "2025-02-28",
    "2025-04-02",
    "2025-05-06",
    "2025-06-02",
    "2025-07-04",
    "2025-08-06",
    "2025-09-05",
    "2025-10-03",
    "2025-11-05",
  ]);
  const data = makeLedger(household(input));
  const [bill] = recurring(data, []);
  assert.equal(bill.count, 10);
  const due = occurrences([bill], data, "2025-02-01", "2025-11-30");
  assert.equal(due.length, 10);
  assert.equal(new Set(due.map((o) => o.entry?.id).filter(Boolean)).size, 10);
  const old = entries(["2023-01-05", "2023-02-05", "2023-03-05"]);
  const unrelated = readCsv(header + "\n2025-03-10,Local shop,Bank,-5,CHF");
  const history = makeLedger(household(old, unrelated));
  assert.equal(recurring(history, []).length, 0);
  assert.equal(recurring(history, [], "2023-03-31").length, 1);
  for (const days of [
    ["2024-04-02", "2025-04-02"],
    ["2025-01-01", "2025-02-01", "2025-02-01", "2025-03-01"],
  ])
    assert.equal(recurring(makeLedger(household(entries(days))), []).length, 0);
});
