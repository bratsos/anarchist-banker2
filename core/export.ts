import type { Entry } from "./ledger.ts";
import type { Position } from "./model.ts";

// Spreadsheet applications can evaluate textual fields as formulas, even inside quotes.
type Cell = string | number | null;
function cell(value: Cell) {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[\s\p{Cc}]*[=+@-]/u.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function csv(rows: Cell[][]) {
  return rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

export function transactionCsv(rows: Entry[]) {
  return csv([
    [
      "Date",
      "Merchant",
      "Category",
      "Account",
      "Original Statement",
      "Amount",
      "Currency",
      "Amount CHF",
      "Flow",
      "ID",
      "Transfer partner",
      "Card or pocket",
    ],
    ...rows.map((r) => [
      r.date,
      r.merchant ?? r.description,
      r.category,
      r.account,
      r.description,
      r.cents / 100,
      r.currency,
      r.chf === null ? null : r.chf / 100,
      r.ignored ? "excluded" : r.flow,
      r.id,
      r.pair ?? "",
      r.product ?? "",
    ]),
  ]);
}

export function holdingsCsv(account: string, date: string, positions: Position[]) {
  return csv([
    [
      "Account",
      "As of",
      "Symbol",
      "Currency",
      "Quantity",
      "Close Price",
      "Value",
      "Cost Basis",
      "Unrealised",
      "Currency source",
    ],
    ...positions.map((p) => [
      account,
      date,
      p.symbol,
      p.currency,
      p.quantity,
      p.price,
      p.value / 100,
      p.cost === null ? null : p.cost / 100,
      p.cost === null ? null : (p.value - p.cost) / 100,
      p.inferredRate ? "Inferred at " + p.inferredRate : "Statement",
    ]),
  ]);
}
