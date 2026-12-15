import { Decimal } from "decimal.js";
import { dateKey, decimal, toCents } from "./money.ts";
import { digest } from "./ledger.ts";
import { statement } from "./model.ts";
import type { Document, PdfRow, Position, Posting, Snapshot, Statement } from "./model.ts";

export function reportDate(value: string) {
  const date = value.split(" - ").at(-1)?.trim() ?? "";
  if (/^\d{8}$/.test(date)) return dateKey(date.replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3"));
  if (/^\d{4}-/.test(date)) return dateKey(date);
  const match = date.match(/^([A-Za-z]+) (\d{1,2}), (\d{4})$/);
  if (!match) throw new Error("Missing IBKR reporting period.");
  const month =
    "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(match[1].slice(0, 3).toLowerCase()) + 1;
  return dateKey([match[3], String(month).padStart(2, "0"), match[2].padStart(2, "0")].join("-"));
}

export function brokerStatement(
  account: string,
  currency: string,
  balance: Snapshot,
  entries: Posting[],
  ownerName?: string,
): Statement {
  if (!/^[A-Z]*\d{4,}$/.test(account)) throw new Error("Use an individual IBKR account number.");
  const { positions, stocks } = balance;
  if (
    positions?.length &&
    positions.every((p) => p.currency === currency) &&
    stocks !== undefined &&
    Math.abs(positions.reduce((s, p) => s + p.value, 0) - stocks) > positions.length
  ) {
    throw new Error("IBKR positions do not reconcile with the stock total.");
  }
  return statement.parse({
    account: "IBKR …" + account.slice(-4),
    brokerId: digest(["IBKR", account]),
    currency,
    kind: "broker",
    entries,
    balance,
    ownerName,
  });
}

// The account selects the owner, including for manual downloads that overlap a sync.
// A source with no explicit owner inherits the previous choice.
export function brokerGroup(documents: Document[], incoming: Statement) {
  const sameMask = documents.filter(({ statement: s }) => s.kind === "broker" && s.account === incoming.account);
  const reports = [...sameMask.map((d) => d.statement), incoming];
  if (reports.some((s) => !s.brokerId) && new Set(reports.map((s) => s.brokerId).filter(Boolean)).size > 1)
    throw new Error("Two IBKR accounts end in the same digits. Reimport the older reports to identify them.");
  const group = sameMask.filter(
    ({ statement: s }) => !s.brokerId || !incoming.brokerId || s.brokerId === incoming.brokerId,
  );
  const holder = group.length ? group[0].statement.holder : incoming.holder;
  if (
    group.some(({ statement: s }) => s.holder !== holder || s.currency !== incoming.currency) ||
    (incoming.holder && incoming.holder.toLowerCase() !== holder?.toLowerCase())
  )
    throw new Error(
      "Use the same owner (" + (holder ?? "Shared") + ") and base currency for this IBKR account as in Sources.",
    );
  return { holder, previous: group.find((d) => d.statement.flex?.automatic) };
}

export function position(
  symbol: string,
  currency: string,
  units: string,
  price: string,
  reported: string,
  cost: string,
  mult = "1",
  instrumentName?: string,
): Position {
  const quantity = decimal(units);
  const multiplier = decimal(mult);
  const close = decimal(price);
  const value = decimal(reported);
  const tolerance = new Decimal(0.01).add(
    quantity
      .abs()
      .mul(multiplier)
      .mul(0.5)
      .mul(new Decimal(10).pow(-(price.split(".")[1]?.length ?? 0))),
  );
  if (quantity.mul(close).mul(multiplier).minus(value).abs().gt(tolerance)) {
    throw new Error("IBKR position value does not match its quantity and closing price.");
  }
  return {
    symbol,
    ...(instrumentName && { instrumentName }),
    currency,
    quantity: quantity.toNumber(),
    price: close.toNumber(),
    value: toCents(value.toDecimalPlaces(2)),
    cost: cost ? toCents(decimal(cost).toDecimalPlaces(2)) : null,
  };
}

// Short daily reports can list closing quantities and prices without naming
// the currency. Only infer it for unchanged holdings when a single printed
// rate explains every instrument's daily P/L and the aggregate stock value.
function dailyPositions(text: string, stocks: number | undefined): Position[] {
  const tables = text.match(
    /^Mark-to-Market Performance Summary\nQuantity Price Mark-to-Market P\/L\nSymbol Prior Current .+\nStocks\n([\s\S]+?)\nTotal Stocks .+\nForex\n([\s\S]+?)\nTotal Forex /m,
  );
  if (!tables || !stocks) return [];
  const rows: {
    symbol: string;
    quantity: Decimal;
    price: Decimal;
    value: Decimal;
    delta: Decimal;
    pnl: number;
  }[] = [];
  for (const line of tables[1].split("\n")) {
    const [symbol, before, after, prior, close, pnl, trade] = line.split(" ");
    if (
      !trade ||
      before !== after ||
      [before, prior, close, pnl, trade].some((v) => !/^[-\d,.]+$/.test(v) || v === "--")
    )
      return [];
    if (!decimal(trade).isZero()) return [];
    const quantity = decimal(after),
      price = decimal(close);
    rows.push({
      symbol,
      quantity,
      price,
      value: price.times(quantity),
      delta: price.minus(decimal(prior)).times(quantity),
      pnl: toCents(pnl),
    });
  }
  const total = rows.reduce((sum, p) => sum.add(p.value), new Decimal(0));
  const rates = tables[2].split("\n").flatMap((line) => {
    const [currency, , , , value] = line.split(" ");
    if (!/^[A-Z]{3}$/.test(currency) || !/^\d+(\.\d+)?$/.test(value)) return [];
    const rate = decimal(value);
    const amount = (v: Decimal) => toCents(v.times(rate).toDecimalPlaces(2));
    return rate.isPositive() && amount(total) === stocks && rows.every((r) => amount(r.delta) === r.pnl)
      ? [{ currency, rate }]
      : [];
  });
  if (rates.length !== 1) return [];
  const [{ currency, rate }] = rates;
  return rows.map((p) => ({
    symbol: p.symbol,
    quantity: p.quantity.toNumber(),
    price: p.price.toNumber(),
    currency,
    value: toCents(p.value.toDecimalPlaces(2)),
    cost: null,
    inferredRate: rate.toNumber(),
  }));
}

// The instrument table has its own rows. For a wrapped description IBKR
// centres the symbol and contract ID between the two lines of the name.
function instrumentNames(layout: PdfRow[]) {
  const names = new Map<string, string>();
  for (const [i, header] of layout.entries()) {
    const [symbol, description, id] = header;
    if (symbol?.text !== "Symbol" || description?.text !== "Description" || id?.text !== "Conid") continue;
    const cell = (row: PdfRow, x: number) => row.find((c) => Math.abs(c.x - x) < 2)?.text;
    const fragment = (row?: PdfRow) => (row?.length === 1 ? cell(row, description.x) : undefined);
    for (let j = i + 1; j < layout.length; j++) {
      const row = layout[j];
      if (row[0]?.text === "Stocks" || fragment(row)) continue;
      const ticker = cell(row, symbol.x);
      if (!ticker || !/^\d+$/.test(cell(row, id.x) ?? "")) break;
      const name = cell(row, description.x);
      if (name) names.set(ticker, name);
      else {
        const first = fragment(layout[j - 1]),
          last = fragment(layout[j + 1]);
        if (first && last) names.set(ticker, first + " " + last);
      }
    }
  }
  return names;
}

export function brokerPdf(text: string, layout: PdfRow[]): Statement {
  const [header] = text.split("\nNet Asset Value\n");
  const period = header.match(/^[A-Z][a-z]+ \d{1,2}, \d{4}(?: - [A-Z][a-z]+ \d{1,2}, \d{4})?$/m)?.[0];
  const accounts = [...header.matchAll(/^Account ([A-Z]*\d{4,})$/gm)];
  const account = accounts.length === 1 ? accounts[0][1] : undefined;
  const currency = header.match(/^Base Currency ([A-Z]{3})$/m)?.[1];
  if (!account || !currency || !period)
    throw new Error("Use an English IBKR activity statement for a single account.");
  const summary = text.slice(header.length).split("\n").slice(0, 45);
  function amount(label: string) {
    const line = summary.find((s) => s.startsWith(label + " ") && s.split(" ").length === 6);
    return line ? toCents(line.split(" ")[4]) : undefined;
  }
  const cents = amount("Total");
  const ending = summary.find((s) => s.startsWith("Ending Value "))?.split(" ")[2];
  if (cents === undefined || (ending && Math.abs(cents - toCents(ending)) > 1))
    throw new Error("Cannot verify the IBKR net asset value.");
  const positions: Position[] = [];
  const lines = text.split("\n");
  const start = lines.indexOf("Stocks", lines.indexOf("Open Positions"));
  if (lines.includes("Open Positions") && start > 0) {
    let unit = "";
    let total = 0;
    for (const line of lines.slice(start + 1)) {
      if (/^[A-Z]{3}$/.test(line)) {
        unit = line;
        total = 0;
        continue;
      }
      if (line.startsWith("Total in ")) continue;
      if (line.startsWith("Total ") && unit) {
        if (Math.abs(toCents(line.split(" ")[2]) - total) > positions.length)
          throw new Error("IBKR holdings do not match the subtotal.");
        unit = "";
        continue;
      }
      if (/^(Activity Statement - |Open Positions$|Symbol Quantity|Page:|Stocks$)/.test(line)) continue;
      if (!unit) break;
      const m = line.match(/^(.+?) ([-\d,.]+) ([\d,.]+) ([-\d,.]+) ([-\d,.]+) ([-\d,.]+) ([-\d,.]+) /);
      if (!m) throw new Error("Cannot verify an IBKR stock. Try the activity CSV.");
      const [, symbol, quantity, mult, , cost, price, value] = m;
      const holding = position(symbol, unit, quantity, price, value, cost, mult);
      positions.push(holding);
      total += holding.value;
    }
    if (unit) throw new Error("Incomplete IBKR positions.");
  }
  if (!period.includes(" - ") && !lines.includes("Open Positions"))
    positions.push(...dailyPositions(text, amount("Stock")));
  const names = instrumentNames(layout);
  for (const p of positions) {
    const name = names.get(p.symbol);
    if (name) p.instrumentName = name;
  }
  const metric = (label: string) => {
    const value = summary.find((l) => l.startsWith(label + " "))?.slice(label.length + 1);
    return value && /^[-\d,.]+$/.test(value) ? toCents(value) : undefined;
  };
  return brokerStatement(
    account,
    currency,
    {
      date: reportDate(period),
      cents,
      cash: amount("Cash"),
      stocks: amount("Stock"),
      positions: positions.length ? positions : undefined,
      dividends: metric("Dividends"),
      tax: metric("Withholding Tax"),
      fees: metric("Commissions"),
      from: reportDate(period.split(" - ")[0]),
    },
    brokerMovements(layout),
    header.match(/^Name (.+)$/m)?.[1],
  );
}

// Activity CSVs carry sub-cent valuations even when the equivalent PDF prints cents.
export const reportedCents = (value: string) => toCents(decimal(value).toDecimalPlaces(2));

export function brokerCsv(rows: string[][]): Statement | null {
  if (!rows.some((row) => row[0] === "Net Asset Value" && row[1] === "Header")) return null;
  const info = (section: string, name: string) =>
    rows.find((r) => r[0] === section && r[1] === "Data" && r[2] === name)?.[3]?.trim() ?? "";
  if (rows.filter((r) => r[0] === "Account Information" && r[1] === "Data" && r[2] === "Account").length !== 1)
    throw new Error("Use one IBKR account statement per file.");
  const account = info("Account Information", "Account");
  const currency = info("Account Information", "Base Currency");
  const period = info("Statement", "Period");
  const records = (section: string) => {
    const header = rows.find((r) => r[0] === section && r[1] === "Header");
    return rows
      .filter((r) => r[0] === section && r[1] === "Data")
      .map((row) => Object.fromEntries((header ?? []).map((key, i) => [key.trim(), row[i]?.trim() ?? ""])));
  };
  const nav = records("Net Asset Value");
  const amount = (label: string) => {
    const row = nav.find((r) => r["Asset Class"] === label);
    const value = row?.["Current Total"] || row?.["Total"];
    return value ? reportedCents(value) : undefined;
  };
  const cents = amount("Total");
  if (cents === undefined) throw new Error("Export the IBKR activity statement with Net Asset Value.");
  const metric = (key: string) => {
    const value = info("Change in NAV", key);
    return value ? reportedCents(value) : undefined;
  };
  const ending = metric("Ending Value");
  if (ending !== undefined && ending !== cents) throw new Error("IBKR closing values disagree.");
  const names = new Map(
    records("Financial Instrument Information")
      .filter((r) => r["Asset Category"] === "Stocks" && r.Symbol && r.Description)
      .map((r) => [r.Symbol, r.Description]),
  );
  const positions = records("Open Positions")
    .filter(
      (p) => p["Asset Category"] === "Stocks" && (!p.DataDiscriminator || p.DataDiscriminator === "Summary"),
    )
    .map((p) =>
      position(
        p.Symbol,
        p.Currency,
        p.Quantity,
        p["Close Price"],
        p.Value,
        p["Cost Basis"],
        p.Mult || "1",
        p.Description || names.get(p.Symbol),
      ),
    );
  const entries: Posting[] = [];
  let subtotal = new Decimal(0);
  for (const r of records("Deposits & Withdrawals")) {
    if (r.Currency === "Total") {
      if (!decimal(r.Amount).equals(subtotal)) throw new Error("IBKR funding does not match its subtotal.");
      subtotal = new Decimal(0);
    } else if (!r.Currency?.startsWith("Total ")) {
      if (!r.Amount || !r.Description || !r.Currency) throw new Error("Incomplete IBKR funding table.");
      entries.push(funds(r.Currency, r.Date || r["Settle Date"] || "", r.Description, r.Amount));
      subtotal = subtotal.add(decimal(r.Amount));
    }
  }
  return brokerStatement(
    account,
    currency,
    {
      date: reportDate(period),
      cents,
      cash: amount("Cash"),
      stocks: amount("Stock"),
      dividends: metric("Dividends"),
      tax: metric("Withholding Tax"),
      fees: metric("Commissions"),
      positions: positions.length ? positions : undefined,
      from: reportDate(period.split(" - ")[0]),
    },
    entries,
    info("Account Information", "Name") || undefined,
  );
}

export function funds(
  currency: string,
  date: string,
  description: string,
  amount: string,
  fee = /^Commission Adjustment/i.test(description),
): Posting {
  const cents = reportedCents(amount);
  if (fee)
    return { currency, date: dateKey(date), description, cents, flow: "expense", category: "Fees & interest" };
  return {
    currency,
    date: dateKey(date),
    description,
    cents,
    flow: "transfer",
    movement: "funding",
    category: "Broker transfers",
  };
}

// IBKR prints two independent tables side by side. Keep the one under the cash
// header, then reconcile each currency before accepting its movements.
function brokerMovements(layout: PdfRow[]) {
  const entries: Posting[] = [];
  for (const [i, line] of layout.entries()) {
    const title = line.find((item) => item.text === "Deposits & Withdrawals");
    if (!title) continue;
    const column = (row: PdfRow) =>
      row
        .filter((span) => span.x >= title.x - 5 && span.x < title.x + 360)
        .map((s) => s.text)
        .join(" ")
        .trim();
    if (!column(layout[i + 1] ?? []).startsWith("Date Description Amount")) continue;
    let currency = "",
      subtotal = 0;
    for (const row of layout.slice(i + 2)) {
      const text = column(row);
      if (!text || text.startsWith("Total in ")) continue;
      if (!currency) {
        if (!/^[A-Z]{3}$/.test(text)) break;
        currency = text;
        subtotal = 0;
        continue;
      }
      if (text.startsWith("Total ")) {
        if (subtotal !== toCents(text.slice(6))) throw new Error("IBKR funding does not match its subtotal.");
        currency = "";
        continue;
      }
      const match = text.match(/^(\d{4}-\d\d-\d\d) (.+?) (-?[\d,.]+)$/);
      if (!match) throw new Error("Cannot read a broker transfer. Try the activity CSV.");
      const record = funds(currency, match[1], match[2], match[3]);
      subtotal += record.cents;
      entries.push(record);
    }
    if (currency) throw new Error("Incomplete IBKR funding table.");
  }
  return entries;
}

// The account-value header excludes flatex cash. The dated portfolio includes it.
export function degiroPdf(text: string) {
  const section = text.match(/Portfolio Overview per ([\d-]+)\n([\s\S]+?)\nTotal portfolio value ([\d.,-]+) CHF/);
  const cash = section?.[2].match(/^CASH & CASH FUND \(CHF\) ([\d.,-]+)$/m);
  if (!section || !cash) throw new Error("Use the DEGIRO report with the CHF portfolio overview.");
  const positions: Position[] = [];
  let stocks = 0;
  for (const row of section[2].matchAll(
    /^(.+?) ([A-Z]{2}[A-Z0-9]{10}) ([\d.,-]+) ([\d.,-]+) ([\d.,-]+) ([A-Z]{3}) ([\d.,-]+)$/gm,
  )) {
    const [, instrumentName, symbol, units, close, value, currency, chf] = row;
    positions.push({
      symbol,
      instrumentName,
      currency,
      quantity: decimal(units).toNumber(),
      price: decimal(close).toNumber(),
      value: toCents(value),
      cost: null,
    });
    stocks += toCents(chf);
  }
  const cents = toCents(section[3]);
  if (toCents(cash[1]) + stocks !== cents)
    throw new Error("DEGIRO cash and holdings do not match the portfolio total.");
  const date = dateKey(section[1].replaceAll("-", "."));
  return statement.parse({
    kind: "broker",
    currency: "CHF",
    account: "DEGIRO",
    entries: [],
    balance: { date, cents, cash: toCents(cash[1]), stocks, positions },
  });
}
