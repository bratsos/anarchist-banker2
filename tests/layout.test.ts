import { test } from "node:test";
import assert from "node:assert/strict";
import { change } from "../core/model.ts";
import { bankTable, learnLayout, applyLayout, layoutInput, suggestedColumns } from "../core/layout.ts";
import { pdfTable } from "../core/pdf-table.ts";
import { documentId, makeLedger } from "../core/ledger.ts";

const headers = ["Buchungstag", "Verwendungszweck", "Abgang", "Zugang", "Stand", "Währung", "Konto"];
const rows = [
  ["14.06.2026", "Private shop", "25,00", "", "975,00", "CHF", "Private account"],
  ["15.06.2026", "Deposit", "", "40,00", "1.015,00", "CHF", "Private account"],
];
const fields = { Date: 0, Description: 1, Debit: 2, Credit: 3, Balance: 4, Currency: 5, Account: 6 };

await test("one confirmed layout follows its columns across new exports without storing payment data", () => {
  const table = bankTable([headers, ...rows]);
  const saved = learnLayout(table, fields, "dmy");
  const parsed = change.parse(JSON.parse(JSON.stringify(saved)));
  assert.ok(parsed.type === "layout");
  assert.doesNotMatch(JSON.stringify([saved, layoutInput(table)]), /Private|975|1\.015|14\.06|Deposit/);
  const first = applyLayout(table, parsed);
  const second = applyLayout(bankTable([headers, ...rows].map((row) => row.toReversed())), parsed);
  assert.deepEqual(second, first);
  assert.deepEqual(
    first.entries.map((e) => e.cents),
    [-2500, 4000],
  );
  const next = bankTable([headers, ...rows.map((r) => r.map((c) => c.replace(".06.", ".07.")))]);
  assert.equal(applyLayout(next, parsed).entries[0].date, "2026-07-14");
  assert.throws(() => applyLayout(bankTable([["Changed", ...headers.slice(1)], ...rows]), parsed));
  assert.throws(
    () => applyLayout(bankTable([headers, rows[0], rows[1].with(4, "1015,01")]), parsed),
    /balances/,
  );
  const both = [first, second].map((statement) => ({
    id: documentId(statement),
    filename: "export",
    imported: 1,
    statement,
  }));
  assert.equal(both[0].id, both[1].id);
  assert.equal(makeLedger({ documents: [both[0]], changes: [parsed], rates: {} }).rows.length, 2);
});

await test("a PDF may repeat its balances on dated lines and omit the year from payments only", () => {
  const row = (y: number, ...cells: string[]) =>
    cells.flatMap((text, i) => (text ? [{ y, text, x: i * 100, right: i * 100 + 65 }] : []));
  const lines = [
    row(0, "Opening on 01/09/2026", "$800.00"),
    row(16, "Date", "Description", "Out", "In", "Balance", "Reference"),
    row(36, "01/09", "Opening", "", "", "800.00"),
    row(56, "02/09", "Bread", "3.50", "", "796.50", "01/02"),
    row(66, "", "and milk"),
    row(86, "24/09", "Deposit", "", "20.00", "816.50", "02/03"),
    row(106, "30/09", "Closing", "", "", "816.50"),
    row(126, "Closing on 30/09/2026", "$816.50"),
  ];
  const table = pdfTable([lines]);
  const fields = {
    Date: 0,
    Description: 1,
    Debit: 2,
    Credit: 3,
    Balance: 4,
    Reference: 5,
    Opening: 0,
    Closing: 1,
  };
  const read = (source: typeof lines) =>
    applyLayout(pdfTable([source]), learnLayout(table, fields), { account: "Test", currency: "USD" });
  assert.deepEqual(
    read(lines).entries.map((e) => [e.date, e.description, e.cents, e.reference]),
    [
      ["2026-09-02", "Bread and milk", -350, "01/02"],
      ["2026-09-24", "Deposit", 2000, "02/03"],
    ],
  );
  assert.throws(() => read(lines.with(2, row(36, "01/09", "Opening", "", "", "800.01"))));
  assert.throws(() => read(lines.with(4, row(66, "", "", "", "", "", "and milk"))));
  assert.throws(() => read(lines.with(0, row(0, "Opening", "$800.00"))));
  assert.deepEqual(read([row(-15, "Period end", "30/09/2026"), ...lines]), read(lines));
  assert.doesNotMatch(JSON.stringify(layoutInput(table)), /2026|800|Bread|milk/);
});

await test("a text PDF can have two dates and swapped money columns, with a printed opening and closing balance", () => {
  const row = (...values: string[]) =>
    values.flatMap((text, i) => (text ? [{ text, x: 20 + 90 * i, right: 75 + 90 * i }] : []));
  const heading = row("Date de valeur", "Date comptable", "Détail", "Entrées", "Sorties", "Solde");
  const lines = [
    row("Ancien solde", "1 000,00"),
    heading,
    row("16/04/2026", "14/04/2026", "Café", "", "25,00", "975,00"),
    row("17/04/2026", "15/04/2026", "Travail", "40,00", "", "1 015,00"),
    row("Nouveau solde", "1 015,00"),
  ];
  const table = pdfTable([lines]);
  const layout = learnLayout(
    table,
    { Date: 1, Description: 2, Credit: 3, Debit: 4, Balance: 5, Opening: 0, Closing: 1 },
    "dmy",
  );
  const read = (source: typeof table) => applyLayout(source, layout, { account: "Joint", currency: "EUR" });
  assert.throws(() => applyLayout(table, layout));
  assert.equal(read(table).entries[0].date, "2026-04-14");
  assert.equal(read(table).balance?.cents, 101500);
  assert.throws(() => read(pdfTable([[...lines.slice(0, 2), ...lines.slice(3)]])));
  assert.throws(() => read(pdfTable([[...lines.slice(0, -1), row("Nouveau solde", "1 015,01")]])));
  assert.throws(() => pdfTable([lines.slice(2)]));
  assert.throws(() => pdfTable([lines, []]));
  const twoDates = pdfTable([
    [lines[0], row("Date", "Date comptable", "Détail", "Entrées", "Sorties", "Solde"), ...lines.slice(2)],
  ]);
  const proposal = suggestedColumns(twoDates, {
    Date: 1,
    Description: 2,
    Credit: 3,
    Debit: 4,
    Balance: 5,
    Opening: 0,
    Closing: 1,
  });
  assert.equal(
    applyLayout(twoDates, learnLayout(twoDates, proposal), { account: "Joint", currency: "EUR" }).entries[0]
      .date,
    "2026-04-14",
  );
});

await test("incomplete or contradictory mappings and ambiguous dates never become silently booked amounts", () => {
  const t = bankTable([headers, ...rows]);
  for (const bad of [
    { ...fields, Credit: 2 },
    { ...fields, Amount: 3 },
    { ...fields, Debit: 27 },
  ])
    assert.throws(() => applyLayout(t, learnLayout(t, bad, "dmy")));
  const ambiguous = bankTable([headers, ["01/02/2026", ...rows[0].slice(1)]]);
  assert.throws(() => learnLayout(ambiguous, fields));
  assert.equal(applyLayout(ambiguous, learnLayout(ambiguous, fields, "mdy")).entries[0].date, "2026-01-02");
  const reversed = bankTable([headers, ...rows].map((r) => r.toReversed()));
  assert.equal(learnLayout(ambiguous, fields, undefined, [ambiguous, reversed]).dateOrder, "dmy");
  const excel = bankTable([headers, ...rows.map((r, i) => r.with(0, "2026-06-" + (14 + i)))]);
  const mixed = learnLayout(t, fields, undefined, [t, excel]);
  assert.deepEqual(applyLayout(excel, mixed), applyLayout(t, mixed));
  assert.throws(() => learnLayout(ambiguous, fields, undefined, [ambiguous, excel]));
  assert.throws(() =>
    applyLayout(
      bankTable([headers, [...rows[0].slice(0, 3), "40", ...rows[0].slice(4)]]),
      learnLayout(t, fields, "dmy"),
    ),
  );
});

await test("text without totals keeps signed amounts and rejects any supplied balance discrepancy", () => {
  const grid = [
    ["Buchung", "Vermerk", "Betrag (EUR)"],
    ["21.05.2026", "Cafe", "1.059,18-"],
    ["22.05.2026", "Lohn", "2 010,50+"],
  ];
  const mapping = { Date: 0, Description: 1, Amount: 2 };
  const defaults = { account: "Example", currency: "EUR" };
  const table = bankTable(grid, "pdf");
  assert.deepEqual(suggestedColumns(table, { ...mapping, Currency: 2 }), mapping);
  const result = applyLayout(table, learnLayout(table, mapping), defaults);
  assert.deepEqual(
    result.entries.map((e) => e.cents),
    [-105918, 201050],
  );
  assert.equal(result.balance, undefined);
  assert.throws(
    () => applyLayout(table, learnLayout(table, mapping), { ...defaults, currency: "CHF" }),
    /EUR/,
  );
  const broken = bankTable(grid, "pdf", [
    { label: "Vor", value: "0.00" },
    { label: "Nach", value: "951.31" },
  ]);
  assert.throws(
    () => applyLayout(broken, learnLayout(broken, { ...mapping, Opening: 0, Closing: 1 }), defaults),
    /balances/,
  );
});
