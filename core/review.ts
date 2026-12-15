import type { Entry, Ledger } from "./ledger.ts";
import type { MerchantMatch } from "./model.ts";
import type { CategoryAnswer } from "./merchants.ts";
import { expenseCategories } from "./statements.ts";
import type { recurring } from "./finance.ts";

export const reviewSize = 16;
export const categoryBatchSize = 1000;

export function canClassify(row: Entry) {
  return (
    row.flow === "expense" &&
    row.category === "Uncategorised" &&
    !row.pair &&
    !row.movement &&
    !row.reviewed &&
    !row.ignored &&
    !row.suggested
  );
}

export function categoryChoices(ledger: Ledger) {
  const names = new Set(expenseCategories);
  for (const row of ledger.rows) {
    if (
      row.flow === "expense" &&
      !row.ignored &&
      !row.pair &&
      !row.movement &&
      row.category !== "Uncategorised"
    )
      names.add(row.category);
  }
  return [...names];
}

export type PayeeGroup = { name: string; rows: Entry[]; previous: string[] };

// Keep the scope of a review separate from the history used to suggest categories.
// Preserve punctuation and digits. Similar-looking names can be different businesses.
export function categoryGroups(ledger: Ledger, rows: Entry[]) {
  const groups = new Map<string, PayeeGroup>();
  function payee(row: Entry) {
    // NBG supplies the counterparty separately. Its description can be a generic
    // operation like "transfer" or "expenses" shared by unrelated recipients.
    if (!row.merchant && row.kind === "bank" && row.reference?.startsWith("NBG ")) return "";
    return (row.merchant || row.description).normalize("NFC").trim().replace(/\s+/g, " ");
  }
  for (const row of rows) {
    if (!canClassify(row) || (ledger.start && row.date < ledger.start)) continue;
    const name = payee(row);
    if (!name) continue;
    const key = name.toLowerCase();
    const group: PayeeGroup = groups.get(key) ?? { name, rows: [], previous: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  for (const row of ledger.rows) {
    if (row.flow !== "expense" || row.ignored || row.pair || row.movement || row.category === "Uncategorised")
      continue;
    const group = groups.get(payee(row).toLowerCase());
    if (group && !group.previous.includes(row.category)) group.previous.push(row.category);
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(b.previous.length === 1) - Number(a.previous.length === 1) ||
      b.rows.length - a.rows.length ||
      a.name.localeCompare(b.name),
  );
}

export type RecurringCheck = ReturnType<typeof recurring>[number] & {
  verdict: "likely" | "ordinary" | "uncertain";
};
export type CategorySuggestion = CategoryAnswer & {
  id: string;
  cashSource?: string;
  sources?: MerchantMatch[];
};
