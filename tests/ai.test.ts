import { test } from "node:test";
import assert from "node:assert/strict";
import { preferences, defaults } from "../core/ai.ts";
import { recurring } from "../core/finance.ts";
import { documentId, makeLedger } from "../core/ledger.ts";
import { readCsv } from "../core/statements.ts";
import { canClassify, categoryGroups } from "../core/review.ts";
import { mappedStatement, headersForModel } from "../core/layout.ts";
import { seal, openSecret } from "../worker/secrets.ts";
import { corroborated, merchantQuery, merchantResults } from "../core/merchants.ts";

await test("only chat models answer questions, decisions stay separate and every feature can be disabled", () => {
  assert.equal(defaults.ask, "z-ai/glm-5.3-flash");
  assert.ok(preferences.safeParse(defaults).success);
  assert.ok(preferences.safeParse({ ...defaults, ask: "new/provider-model-1.2" }).success);
  for (const ask of ["maker/../name", "model", "https://example.com", " ", "maker/model?key=1"])
    assert.ok(!preferences.safeParse({ ...defaults, ask }).success);
  assert.ok(preferences.safeParse({ ...defaults, ask: null, recurring: null }).success);
  assert.ok(!preferences.safeParse({ ...defaults, ask: defaults.recurring }).success);
  assert.ok(!preferences.safeParse({ ...defaults, categories: defaults.ask }).success);
});

await test("saved keys cannot be moved between members, interchanged with IBKR or changed silently", async () => {
  const secret = crypto.randomUUID();
  const a = await seal(secret, "openrouter/user1", "private");
  const b = await seal(secret, "openrouter/user1", "private");
  assert.notEqual(a, b);
  assert.equal(await openSecret(secret, "openrouter/user1", a), "private");
  await assert.rejects(openSecret(secret, "openrouter/user2", a));
  await assert.rejects(openSecret(secret, "ibkr", a));
  await assert.rejects(openSecret(secret, "openrouter/user1", "ABCD" + a.slice(4)));
});

await test("column assistance shares just headers and cannot bypass amount, status or balance validation", () => {
  const table = [
    ["Buchungstag", "Verwendungszweck", "Betrag", "Währung", "Konto", "Status", "Saldo"],
    ["2025-05-01", "Private shop", "-40.20", "CHF", "House", "COMPLETED", "59.80"],
    ["2025-05-02", "Deposit", "20", "CHF", "House", "COMPLETED", "79.80"],
    ["2025-05-03", "Other", "-12", "CHF", "House", "PENDING", "67.80"],
  ];
  const mapping = {
    Date: 0,
    Description: 1,
    Amount: 2,
    Currency: 3,
    Account: 4,
    Status: 5,
    Balance: 6,
    Reference: null,
  };
  assert.deepEqual(headersForModel(table), table[0]);
  const s = mappedStatement(table, mapping);
  assert.equal(s.entries.length, 2);
  assert.equal(s.balance?.cents, 7980);
  assert.equal(s.skipped, 1);
  assert.throws(() => mappedStatement(table, { ...mapping, Amount: 6 }));
  assert.throws(() => mappedStatement(table, { ...mapping, Amount: null }));
  assert.throws(() => mappedStatement(table, { ...mapping, Amount: 1 }));
  const broken = structuredClone(table);
  broken[2][2] = "90";
  assert.throws(() => mappedStatement(broken, mapping));
});

await test("earlier recurring candidates stay out of totals and AI categories exclude transfers and reviewed entries", () => {
  const statement = readCsv(
    "Date,Account,Amount,Currency,Description\n2025-01-01,Main,-37,CHF,Example Ltd\n2025-02-01,Main,-37,CHF,Example Ltd\n2025-02-02,Main,-37,CHF,Interactive Brokers",
  );
  const ledger = makeLedger({
    documents: [{ statement, filename: "sample", id: documentId(statement), imported: 0 }],
    rates: {},
    changes: [],
  });
  assert.equal(recurring(ledger, []).length, 0);
  const candidates = recurring(ledger, [], undefined, 2);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].frequency, "monthly");
  assert.equal(recurring(ledger, [{ type: "dismiss", id: candidates[0].id }], undefined, 2).length, 0);
  assert.equal(ledger.rows.filter(canClassify).length, 2);
  assert.ok(!canClassify({ ...ledger.rows[1], reviewed: true }));
  assert.equal(ledger.rows.length, 3);
});

await test("enrichment groups the filtered expenses and separates repeat payees from conflicting labels", () => {
  const statement = readCsv(
    [
      "Date,Description,Account,Amount,Currency,Type,Category",
      "2024-01-01,Pixel,Card,-15,CHF,Expense,Travel",
      "2025-01-01,Pixel,Card,-10,CHF,Expense,Software",
      "2025-01-02,Pixel,Card,5,CHF,Income,Salary",
      "2025-01-03,Shop,Card,-2,CHF,Expense,Dining",
      "2025-02-03,Shop,Card,-3,CHF,Expense,Groceries",
      "2026-01-01,PIXEL,Card,-12,CHF,Expense,",
      "2026-01-02,Pixel,Card,-13,CHF,Expense,",
      "2026-01-03,Shop,Card,-8,CHF,Expense,",
      "2026-01-04,Pixel 2,Card,-18,CHF,Expense,",
      "2026-01-05,Pixel,Card,-20,CHF,Transfer,",
      "2026-02-01,Pixel,Card,-25,CHF,Expense,",
    ].join("\n"),
  );
  const ledger = makeLedger({
    documents: [{ statement, id: documentId(statement), filename: "book.csv", imported: 0 }],
    changes: [{ type: "reporting", id: "start", from: "2025-01-01" }],
    rates: {},
  });
  const january = ledger.rows.filter((r) => r.date.startsWith("2026-01"));
  const groups = categoryGroups(ledger, january);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].rows.length, 2);
  assert.deepEqual(groups[0].previous, ["Software"]);
  assert.deepEqual(groups.find((g) => g.name === "Shop")?.previous.sort(), ["Dining", "Groceries"]);
  assert.deepEqual(groups.find((g) => g.name === "Pixel 2")?.previous, []);
  assert.equal(categoryGroups(ledger, ledger.rows)[0].rows.length, 3);
  const unnamed = { ...january[1], reference: "NBG abc", merchant: undefined, description: "ΕΞΟΔΑ" };
  assert.deepEqual(categoryGroups(ledger, [unnamed]), []);
});

await test("merchant searches use business clues, never account or payment fields", () => {
  const statement = readCsv(
    "Date,Description,Account,Amount,Currency\n2026-01-02,Example,Private,-17.82,CHF",
  );
  const ledger = makeLedger({
    documents: [{ statement, id: documentId(statement), filename: "bank.csv", imported: 0 }],
    changes: [],
    rates: {},
  });
  const row = {
    ...ledger.rows[0],
    kind: "card" as const,
    product: "Card …1234",
    note: "medical",
    description: "SumUp *Berg Bakery Zürich CHE",
    merchant: "Berg Bakery",
    reference: "XY99123",
  };
  assert.deepEqual(merchantQuery([row]), { query: "Berg Bakery Zürich CHE", suggested: true });
  assert.equal(
    merchantQuery([{ ...row, kind: "bank", description: "To: Alice CHF 500" }])?.query,
    "Berg Bakery",
  );
  const query = (description: string) => merchantQuery([{ ...row, merchant: undefined, description }]);
  assert.deepEqual(query("Polar"), { query: "Polar", suggested: false });
  assert.equal(query("Alex Example Zürich CHE")?.suggested, false);
  assert.equal(query("Neugasse Zürich CHE")?.suggested, false);
  assert.equal(query("Meta Pay"), undefined);
  assert.equal(query("86.20 Shop Zürich CHE")?.query, "Shop Zürich CHE");
  assert.equal(query("SP Garden.example/checkout?order=123")?.query, "garden.example");
  assert.equal(merchantQuery([{ ...row, description: "Berg Bakery personal note" }])?.query, "Berg Bakery");
  assert.equal(merchantQuery([{ ...row, description: "Berg BakeryPlus Zürich CHE" }])?.query, "Berg Bakery");
  assert.equal(merchantQuery([]), undefined);
  assert.deepEqual(query("Brücke GmbH Zürich CHE"), { query: "Brücke GmbH Zürich CHE", suggested: true });
  assert.equal(query("Shop.ch/order?user=alice")?.query, "shop.ch");
  for (const name of [
    "Top-up by *8113",
    "TWINT Belastung Alice",
    "Transfer to Chris",
    "user@shop.ch",
    "Shop DE02120300000000202051",
    "John +41 72 555 4242",
    "Reference A6BE1Z011",
    "XY1ac55b",
    "Weixin",
    "Order 2026-01-02",
    "CHF 42.50",
    "Shop 99 Main Street",
    "PayPal",
    "from Jane Doe",
    "Bank fee",
  ]) {
    assert.equal(query(name), undefined, name);
  }
  assert.ok(!merchantQuery([row, { ...row, description: "Berg Bakery Paris FRA" }]));
  assert.ok(!merchantQuery([{ ...row, movement: "payment" }]));
  assert.ok(!merchantQuery([{ ...row, reviewed: true }]));
  assert.ok(!merchantQuery([{ ...row, kind: "bank", merchant: undefined, reference: "NBG 001" }]));
  const results = merchantResults("Berg Bakery Zürich CHE", [
    { title: "Weather in Zürich", url: "https://weather.example/" },
    { title: "Other Bakery Zürich", url: "https://otherbakery.example/" },
    { title: "Bergen Travel", url: "https://bergen.example/" },
    ...[
      "",
      "/home",
      "http://",
      "javascript:alert(1)",
      "https://127.0.0.1/",
      "https://user@private.example/",
      "https://link.local/",
    ].map((url) => ({ title: "Berg Bakery", url })),
    {
      title: "Berg Bakery",
      description: "<b>Local bread</b>",
      url: "https://berg.example/about?utm_source=ads",
    },
    { title: "Berg Bakery", url: "https://berg.example/about" },
  ]);
  assert.deepEqual(results, [
    { title: "Berg Bakery", description: "Local bread", url: "https://berg.example/about" },
  ]);
  assert.ok(corroborated("Berg Bakery Zürich CHE", results[0]));
  assert.ok(!corroborated("Berg", results[0]));
  assert.ok(!corroborated("berg.example.org", results[0]));
  assert.ok(corroborated("berg.example", results[0]));
  assert.ok(!corroborated("Berg GmbH Berlin DEU", results[0]));
  assert.equal(
    merchantResults("shop.ch", [
      { title: "Shop", url: "https://shop.ch.impostor.example/" },
      { title: "Homepage", url: "https://www.shop.ch/" },
    ])[0]?.url,
    "https://www.shop.ch/",
  );
  assert.equal(
    merchantResults("Berg Bakery Zürich CHE", [
      { title: "Berg", url: "https://generic.example/" },
      results[0],
    ])[0].url,
    results[0].url,
  );
  assert.deepEqual(
    merchantResults("Hotel Zürich CHE", [{ title: "Zürich Tourism", url: "https://city.example" }]),
    [],
  );
  assert.deepEqual(
    merchantResults("Berg Zürich CHE", [{ title: "Zürich Tourism", url: "https://city.example" }]),
    [],
  );
  assert.deepEqual(
    merchantResults("Hotel Aurora Lugano CHE", [{ title: "Hotel Lugano", url: "https://hotel.example" }]),
    [],
  );
});

await test("suggestions cannot hide bank safety columns or make a plan reappear after editing the amount", () => {
  const table = [
    ["Booking", "Description", "Account", "Currency", "Amount", "Status", "Balance"],
    ["2025-01-01", "Shop", "Spending", "CHF", "-12", "COMPLETED", "88"],
    ["2025-02-01", "Shop", "Spending", "CHF", "-47", "PENDING", "41"],
    ["2025-03-01", "Shop", "Spending", "CHF", "-11", "DECLINED", "30"],
  ];
  const bad = {
    Date: 0,
    Description: 1,
    Account: 2,
    Currency: 3,
    Amount: 4,
    Reference: null,
    Status: null,
    Balance: null,
  };
  assert.throws(() => mappedStatement(table, bad));
  const valid = mappedStatement(table, { ...bad, Status: 5, Balance: 6 });
  assert.equal(valid.entries.length, 1);
  assert.equal(valid.skipped, 2);

  const statement = readCsv(
    "Date,Account,Amount,Currency,Description\n2025-01-01,Main,-37,CHF,Power bill\n2025-02-01,Main,-37,CHF,Power bill\n2025-03-01,Main,-37,CHF,Power bill",
  );
  const ledger = makeLedger({
    documents: [{ statement, filename: "sample", id: documentId(statement), imported: 0 }],
    rates: {},
    changes: [],
  });
  const [suggestion] = recurring(ledger, []);
  const edited = { ...suggestion, cents: -3900, note: "Rate changed" };
  assert.equal(recurring(ledger, [edited]).length, 0);
  assert.equal(recurring(ledger, [{ ...edited, proposed: true }], undefined, 2).length, 0);
});

await test("a headerless payment row is never treated as a list of headings", () => {
  for (const line of [
    ["2025-02-01", "Personal visit", "Household", "-45.90", "CHF"],
    ["02/01/2025", "Household", "Private spend", "EUR", "100.00"],
    ["20250201", "Secret seller", "Household", "CHF", "15,95"],
    ["1 Feb 2025", "Private shop", "Spending", "CHF", "(1'225.50)"],
  ])
    assert.throws(() => headersForModel([line, line]));
});

await test("ordinary bank imports honour status and balance aliases even without the column assistant", () => {
  for (const heading of ["status", "State", "Status"]) {
    const csv = `Date,Description,Account,Amount,Currency,${heading},Running Balance
2025-04-01,Grocer,Main,-22,CHF,POSTED,78
2025-04-02,Grocer,Main,-25,CHF,DECLINED,53
2025-04-03,Coffee,Main,-3,CHF,COMPLETED,75`;
    const file = readCsv(csv);
    assert.equal(file.skipped, 1);
    assert.equal(file.balance?.cents, 7500);
    assert.throws(() => readCsv(csv.replace("COMPLETED,75", "COMPLETED,63")));
  }
});
