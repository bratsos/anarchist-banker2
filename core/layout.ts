import { digest } from "./ledger.ts";
import { bankFields, columnFields, layout, totalFields } from "./model.ts";
import type { Layout } from "./model.ts";
import { dateKey, toCents } from "./money.ts";
import { bankHeading, readTable, unsettled } from "./statements.ts";

export type Role = keyof Layout["fields"];
export type Mapping = Partial<Record<Role, number | null>>;
export type Defaults = { account?: string; currency?: string };
export const bankExtras = ["Merchant", "Category", "Type"];
type Total = { label: string; value: string };
export type BankTable = {
  source: "sheet" | "pdf";
  id: string;
  headers: string[];
  rows: string[][];
  totals: Total[];
  wrappedColumn?: number;
  period?: string[];
};

const normalize = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ");
const keys = (headers: string[]) => headers.map((h) => normalize(h).toLowerCase());
const labels = (totals: Total[]) => totals.map((t) => t.label);

export function checkedHeadings(raw: string[], summary = false) {
  // A headerless payment can contain several names. Reject dates, amounts,
  // contact details and identifiers before anything can leave the browser.
  const headers = raw.map(normalize);
  if (headers.some((h) => !h || h.length > 80 || /@|\p{C}|\d.*\d/u.test(h) || !/\p{L}/u.test(h)))
    throw new Error("Choose a table with a separate row of column headings.");
  if (new Set(keys(headers.map(bankHeading))).size !== headers.length)
    throw new Error("Column headings must be unique.");
  if (!summary && headers.some((h) => /IBKR|Revolut|Debit\/Credit|Started Date|Card number/i.test(h)))
    throw new Error("Choose a single bank account export.");
  return headers;
}

export function headersForModel(table: string[][]) {
  const raw = table[0];
  if (
    !raw ||
    !table[1] ||
    raw.length < 3 ||
    raw.length > 40 ||
    table.some((row) => row.length !== raw.length)
  )
    throw new Error("Choose one bank table with a header and consistent columns.");
  return checkedHeadings(raw);
}

export function bankTable(
  table: string[][],
  source: BankTable["source"] = "sheet",
  totals: Total[] = [],
): BankTable {
  const headers = headersForModel(table);
  if (totals.length > totalFields.length) throw new Error("Too many statement totals. Use a bank export.");
  const tags = checkedHeadings(labels(totals), true);
  const id = digest(["layout-v1", source, keys(headers).sort(), keys(tags).sort()]);
  return {
    id,
    source,
    headers,
    rows: table.slice(1),
    totals: totals.map((t, i) => ({ label: tags[i], value: t.value })),
  };
}

// Keep existing safeguards on explicit bank fields. A generic "Date" or
// "Amount" may be the value date or original foreign amount, respectively.
export function knownColumns(headers: string[], fixedOnly = false): Mapping {
  const result: Mapping = {};
  for (const field of bankFields) {
    if (fixedOnly && (field === "Date" || field === "Amount" || field === "Description")) continue;
    const index = headers.findIndex((h) => bankHeading(h) === field);
    if (index >= 0) result[field] = index;
  }
  return result;
}

export function suggestedColumns(table: BankTable, suggestion: Mapping): Mapping {
  const known = knownColumns(table.headers, true);
  const mapping = { ...suggestion, ...known };
  for (const role of columnFields) {
    if (known[role] == null && mapping[role] != null && Object.values(known).includes(mapping[role]))
      delete mapping[role];
  }
  // An amount labelled with its unit can be chosen for both roles. A
  // currency column must contain codes, never a column of numeric values.
  const unit = mapping.Currency;
  if (
    known.Currency == null &&
    unit != null &&
    [mapping.Amount, mapping.Debit, mapping.Credit].includes(unit)
  )
    delete mapping.Currency;
  return mapping;
}

const datePattern = /^(\d{4}|\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{1,2})$/;
export const shortDate = /^\d{1,2}([/-])\d{1,2}$/;
export const looksDated = (s: string) => datePattern.test(s.trim());
function booked(s: string, order: Layout["dateOrder"], period?: string[]): string {
  const partial = shortDate.exec(s);
  if (partial && period?.length === 2) {
    const [start, end] = period.map((d) => booked(d, order)).sort();
    if (start.slice(0, 4) === end.slice(0, 4)) {
      const date = booked(s + partial[1] + start.slice(0, 4), order);
      if (date >= start && date <= end) return date;
    }
    throw new Error("The payment date is outside a clear single-year statement period.");
  }
  const parts = datePattern.exec(s.trim());
  if (!parts) throw new Error("Choose a date column with a four-digit year.");
  const [, a, , b, c] = parts;
  // A typed spreadsheet date is already year-first. It gives no evidence
  // about the ordering of day and month in a text export.
  const [year, month, day] =
    a.length === 4 || order === "ymd" ? [a, b, c] : order === "dmy" ? [c, b, a] : [c, a, b];
  return dateKey(year + "-" + month.padStart(2, "0") + "-" + day.padStart(2, "0"));
}

// A short first statement can be ambiguous. Another statement in the
// selection may contain a day above 12, even if columns moved.
function inferDate(tables: BankTable[], name: string) {
  const orders = (["ymd", "dmy", "mdy"] as const).filter((order) => {
    try {
      for (const table of tables) {
        const column = keys(table.headers).indexOf(name.toLowerCase());
        for (const row of table.rows) booked(row[column].trim(), order, table.period);
      }
      return true;
    } catch {
      return false;
    }
  });
  if (!orders.length) throw new Error("Check the booking dates. Use a four-digit year.");
  if (orders[0] !== "ymd" && orders.length > 1)
    throw new Error("Choose whether the day or month comes first.");
  return orders[0];
}

// Accept an unambiguous decimal separator. A single 1,234 or 1.234 could
// express thousandths. Never guess that those are whole currency units.
function numberText(raw: string) {
  const value = raw
    .trim()
    .replace(/−/g, "-")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/^\((.+)\)$/, "-$1")
    .replace(/^([+-]?)\p{Sc}\s*/u, "$1")
    .replace(/^(\d[\d ',.’]*)([+-])$/, "$2$1");
  const parts = /^([+-]?)(\d+|\d{1,3}([ ',.’])\d{3}(?:\3\d{3})*)(?:([.,])(\d{1,2}))?$/.exec(value);
  if (!parts || (parts[3] && (parts[3] === parts[4] || (!parts[4] && /[.,]/.test(parts[3])))))
    throw new Error("Check the amount and its decimal separator.");
  return parts[1] + parts[2].replace(/\D/g, "") + (parts[5] ? "." + parts[5] : "");
}

export const shapes = ["date", "signed number", "number", "text", "empty"] as const;
export function layoutInput(table: BankTable, selection = [table]) {
  const columns = keys(table.headers).map((key) => {
    const values = selection.flatMap((t) => {
      const i = keys(t.headers).indexOf(key);
      return t.rows.map((row) => row[i].trim()).filter(Boolean);
    });
    if (!values.length) return "empty";
    if (values.every((s) => looksDated(s) || (table.period?.length === 2 && shortDate.test(s))))
      return "date";
    if (values.every((s) => /^[+\-−\d ',.’()\p{Sc}\u00a0\u202f]+$/u.test(s)))
      return values.some((s) => /[+\-−(]/.test(s)) ? "signed number" : "number";
    return "text";
  });
  return {
    feature: "columns" as const,
    headers: table.headers,
    shapes: columns,
    totals: labels(table.totals),
  };
}

// The model chooses column indices. Only the reviewed assignments are saved,
// relative to the sorted headings so a reordered export remains usable.
function translate(table: BankTable, mapping: Mapping, save: boolean) {
  const fields: Layout["fields"] = {};
  for (const [roles, names] of [
    [columnFields, table.headers],
    [totalFields, labels(table.totals)],
  ] as const) {
    const original = keys(names);
    const sorted = [...original].sort();
    const used = new Set<number>();
    for (const role of roles) {
      const i = mapping[role];
      if (i == null) continue;
      if (!Number.isInteger(i) || i < 0 || i >= names.length)
        throw new Error("Invalid column for " + role + ".");
      if (used.has(i)) throw new Error("Each column can have only one meaning.");
      used.add(i);
      fields[role] = save ? sorted.indexOf(original[i]) : original.indexOf(sorted[i]);
    }
    if (roles === totalFields && used.size !== names.length) throw new Error("Match each printed total.");
  }
  return fields;
}

function requireColumns(
  mapping: Mapping,
): asserts mapping is Mapping & { Date: number; Description: number } {
  if (mapping.Date == null || mapping.Description == null)
    throw new Error("Choose a booking date and description.");
  const split = mapping.Debit != null || mapping.Credit != null;
  if (
    split ? mapping.Amount != null || mapping.Debit == null || mapping.Credit == null : mapping.Amount == null
  )
    throw new Error("Choose one signed amount or separate money out and money in columns.");
}

export function learnLayout(
  table: BankTable,
  mapping: Mapping,
  order?: Layout["dateOrder"],
  selection = [table],
): Layout {
  requireColumns(mapping);
  const fields = translate(table, mapping, true);
  return layout.parse({
    type: "layout",
    id: table.id,
    fields,
    dateOrder: order ?? inferDate(selection, table.headers[mapping.Date]),
  });
}

export function mappingFor(table: BankTable, saved: Layout) {
  if (saved.id !== table.id) throw new Error("The statement layout changed. Review its columns again.");
  requireColumns(saved.fields);
  return translate(table, saved.fields, false);
}

export function amountCurrency(table: BankTable, mapping: Mapping) {
  const supported = Intl.supportedValuesOf("currency");
  const codes = new Set<string>();
  for (const i of [mapping.Amount, mapping.Debit, mapping.Credit]) {
    if (i == null) continue;
    for (const token of table.headers[i].split(/[^\p{L}]+/u))
      if (token.length === 3 && supported.includes(token)) codes.add(token);
  }
  return codes.size === 1 ? [...codes][0] : undefined;
}

export function applyLayout(table: BankTable, saved: Layout, defaults: Defaults = {}) {
  const m = mappingFor(table, saved);
  if (table.wrappedColumn != null && m.Description !== table.wrappedColumn)
    throw new Error("The wrapped text must be in the description column.");
  const known = knownColumns(table.headers, true);
  for (const field of bankFields)
    if (known[field] != null && known[field] !== m[field])
      throw new Error("Keep the original " + field + " column.");
  if (m.Account == null && !defaults.account?.trim())
    throw new Error("Enter the account for this statement.");
  const code = amountCurrency(table, m);
  if (m.Currency == null && !defaults.currency?.trim()) throw new Error("Enter its three-letter currency.");
  if (m.Status == null && table.rows.some((row) => row.some((s) => unsettled.has(s.trim().toUpperCase()))))
    throw new Error("Choose the Status column to exclude unsettled rows.");

  const total = (index?: number) =>
    index === undefined ? undefined : toCents(numberText(table.totals[index].value));
  const opening = total(m.Opening),
    closing = total(m.Closing);
  const totalIn = total(m.TotalIn),
    totalOut = total(m.TotalOut);
  const extra = bankExtras.filter(
    (name) => table.headers.includes(name) && !columnFields.some((f) => m[f] === table.headers.indexOf(name)),
  );
  const names = [
    ...bankFields.filter((f) => !["Reference", "Status", "Balance"].includes(f) || m[f] != null),
    ...extra,
  ];
  const rows: string[][] = [];
  for (const [i, row] of table.rows.entries()) {
    function cell(role: Role) {
      const index = m[role];
      return index == null ? "" : row[index].trim();
    }
    try {
      const status = cell("Status");
      const skip = unsettled.has(status.toUpperCase());
      let amount = "";
      if (!skip) {
        // A dated balance is not a payment. Only accept a boundary with
        // no movement if the same amount is printed independently.
        const boundary = i === 0 ? opening : i === table.rows.length - 1 ? closing : undefined;
        if (
          boundary != null &&
          !cell("Amount") &&
          !cell("Debit") &&
          !cell("Credit") &&
          boundary === toCents(numberText(cell("Balance")))
        )
          continue;
        if (m.Amount != null) amount = numberText(cell("Amount"));
        else {
          const debit = numberText(cell("Debit") || "0");
          const credit = numberText(cell("Credit") || "0");
          const outCents = toCents(debit),
            inCents = toCents(credit);
          if ((outCents === 0) === (inCents === 0) || inCents < 0)
            throw new Error("Expected one debit or one credit.");
          amount = outCents ? "-" + debit.replace(/^[+-]/, "") : credit;
        }
      }
      const values: Record<string, string> = {
        Date: skip ? "" : booked(cell("Date"), saved.dateOrder, table.period),
        Description: cell("Description"),
        Amount: amount,
        Account: m.Account == null ? (defaults.account ?? "") : cell("Account"),
        Currency: m.Currency == null ? (defaults.currency ?? "") : cell("Currency"),
        Reference: cell("Reference"),
        Status: status,
        Balance: skip || m.Balance == null ? "" : numberText(cell("Balance")),
      };
      rows.push(names.map((name) => values[name] ?? row[table.headers.indexOf(name)]));
    } catch (error) {
      throw new Error(
        "Entry " + (i + 1) + " — " + (error instanceof Error ? error.message : "Check this entry."),
        { cause: error },
      );
    }
  }
  const statement = readTable([names, ...rows]);
  if (code && statement.currency !== code)
    throw new Error("The amount column is in " + code + ". Check the currency.");
  let income = 0,
    expenses = 0;
  for (const { cents } of statement.entries) {
    if (cents > 0) income += cents;
    else expenses -= cents;
  }
  if (!Number.isSafeInteger(income) || !Number.isSafeInteger(expenses))
    throw new Error("The statement totals are too large to check.");
  if ((totalIn != null && totalIn !== income) || (totalOut != null && Math.abs(totalOut) !== expenses))
    throw new Error("Payments do not match the printed totals.");
  const end = statement.balance?.cents ?? (opening != null ? closing : undefined);
  if ((opening != null && end !== opening + (income - expenses)) || (closing != null && closing !== end))
    throw new Error("Payments do not match the opening and closing balances.");
  if (
    table.totals.length &&
    !(statement.balance && statement.entries.length > 1) &&
    !(opening != null && closing != null) &&
    !(totalIn != null && totalOut != null)
  )
    throw new Error("This file has incomplete statement totals. Use a bank export.");
  return statement;
}

export function mappedStatement(rows: string[][], mapping: Mapping) {
  const table = bankTable(rows);
  return applyLayout(table, learnLayout(table, mapping));
}
