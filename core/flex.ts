import { SaxesParser } from "saxes";
import { Decimal } from "decimal.js";
import { brokerStatement, funds, position, reportDate, reportedCents } from "./broker.ts";
import { statement } from "./model.ts";
import type { Investment, Posting, Snapshot, Statement } from "./model.ts";
import { decimal } from "./money.ts";

// Only these messages can cross from the report parser to the UI. XML errors
// and validation errors can include private text from the document.
export class FlexError extends Error {}

type Fields = Record<string, string>;
const sections = {
  AccountInformation: "",
  ChangeInNAV: "",
  EquitySummaryByReportDateInBase: "EquitySummaryInBase",
  OpenPosition: "OpenPositions",
  CashTransaction: "CashTransactions",
  Trade: "Trades",
};

function readXml(xml: string) {
  const parser = new SaxesParser({ xmlns: false });
  const path: string[] = [];
  const rows = new Map<string, Fields[]>();
  let report: Fields | undefined;
  let count = 0;
  const invalid = () => {
    throw new FlexError("Use a single-account Activity Flex Query in XML format.");
  };
  parser.on("doctype", invalid);
  parser.on("error", invalid);
  parser.on("opentag", ({ name, attributes: a }) => {
    const parent = path.at(-1);
    path.push(name);
    if (path.length > 12 || ++count > 150000) invalid();
    if (path.length === 1 && (name !== "FlexQueryResponse" || (a.type && a.type !== "AF"))) invalid();
    if (path.length === 2 && (name !== "FlexStatements" || (a.count && a.count !== "1"))) invalid();
    if (path.length === 3) {
      if (name !== "FlexStatement" || report) invalid();
      report = a;
    }
    if (!Object.hasOwn(sections, name)) return;
    const section = sections[name as keyof typeof sections];
    if (parent !== (section || "FlexStatement") || path.length !== (section ? 5 : 4)) invalid();
    if (a.accountId && a.accountId !== report?.accountId) invalid();
    const list = rows.get(name) ?? [];
    list.push(a);
    rows.set(name, list);
  });
  parser.on("closetag", () => {
    path.pop();
  });
  parser.write(xml).close();
  if (!report) throw new FlexError("The Flex Query contains no statement.");
  const get = (name: keyof typeof sections) => rows.get(name) ?? [];
  return { report, get };
}

function dated(text: string) {
  const [value] = text.trim().split(/[; ,T]/);
  try {
    return reportDate(value);
  } catch {
    throw new FlexError("Set the Flex Query date format to yyyyMMdd.");
  }
}

function cashType(value: string) {
  const type = value.toLowerCase().replace(/[^a-z]/g, "");
  if (/^deposits?(and)?withdrawals?$/.test(type)) return "funding";
  if (type === "commissionadjustments") return "adjustment";
  if (type === "dividends" || type === "paymentinlieuofdividends") return "dividend";
  if (/^(broker|bond)interest(paid|received)$/.test(type)) return "interest";
  if (type === "otherfees") return "fee";
  if (type === "withholdingtax") return "tax";
  return undefined;
}

function readActivity(xml: string) {
  const { report, get } = readXml(xml);
  const { accountId, fromDate, toDate } = report;
  const from = dated(fromDate),
    date = dated(toDate);
  const info = get("AccountInformation"),
    changes = get("ChangeInNAV");
  const base = info[0]?.currency;
  if (!accountId || from > date || info.length !== 1 || !/^[A-Z]{3}$/.test(base ?? ""))
    throw new FlexError("Include Account Information with the account ID and base currency.");
  const nav: Snapshot[] = get("EquitySummaryByReportDateInBase")
    .map((r) => ({
      date: dated(r.reportDate),
      cents: reportedCents(r.total),
      cash: reportedCents(r.cash),
      stocks: reportedCents(r.stock) + (r.funds ? reportedCents(r.funds) : 0),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const last = nav.pop();
  const change = changes[0];
  if (
    !last ||
    last.date !== date ||
    changes.length !== 1 ||
    !change.endingValue ||
    !change.startingValue ||
    !change.depositsWithdrawals
  )
    throw new FlexError("Include NAV Summary in Base and Change in NAV with all fields for the full period.");
  if (
    Math.abs(reportedCents(change.endingValue) - last.cents) > 1 ||
    nav.some((row, i) => row.date === (nav[i + 1] ?? last).date) ||
    (change.fromDate && dated(change.fromDate) !== from) ||
    (change.toDate && dated(change.toDate) !== date)
  )
    throw new FlexError("The IBKR closing values or statement dates disagree.");

  const stocks = get("OpenPosition").filter(
    (r) =>
      ["STK", "FUND"].includes(r.assetCategory) &&
      (!r.levelOfDetail || r.levelOfDetail.toUpperCase() === "SUMMARY"),
  );
  const cash = get("CashTransaction").flatMap((row) => {
    const type = cashType(row.type);
    return type ? [{ row, type } as const] : [];
  });
  const trades = get("Trade").filter(
    (r) => !r.levelOfDetail || r.levelOfDetail.toUpperCase() === "EXECUTION",
  );
  const side = (r: Fields) => r.buySell?.replace(/^EXCHANGE /, "");
  const rate = (r: Fields) => (r.currency === base ? "1" : r.fxRateToBase);
  const missingRate = (r: Fields) => !rate(r) || !decimal(rate(r)).gt(0);

  // IBKR's suggested sections can omit several fields. Report them together before doing any arithmetic.
  const issues: string[] = [];
  if (stocks.some(missingRate)) issues.push("Open Positions (FX Rate to Base)");
  const cashFields = [
    cash.some(({ row }) => !row.transactionID) && "Transaction ID",
    cash.some(({ row, type }) => type === "funding" && missingRate(row)) && "FX Rate to Base",
  ].filter(Boolean);
  if (cashFields.length) issues.push("Cash Transactions (" + cashFields.join(", ") + ")");
  if (
    (get("Trade").length && !trades.length) ||
    trades.some((r) => !(r.transactionID || r.tradeID) || !["BUY", "SELL"].includes(side(r)))
  )
    issues.push("Trades (Executions only, Trade ID and Buy/Sell, exclude cancellations)");
  if (issues.length)
    throw new FlexError(
      "Edit your IBKR query. Choose Select All in " +
        new Intl.ListFormat("en").format(issues) +
        ". Save each section and the query, then retry.",
    );

  const positions = stocks.map((r) =>
    position(
      r.symbol,
      r.currency,
      r.position,
      r.markPrice,
      r.positionValue,
      r.costBasisMoney,
      r.multiplier || "1",
      r.description,
    ),
  );
  if (last.stocks && !positions.length)
    throw new FlexError("Include Open Positions at Summary level with the asset category, prices and values.");
  let stockTotal = new Decimal(0);
  for (const [i, r] of stocks.entries()) {
    if (r.reportDate && dated(r.reportDate) !== date)
      throw new FlexError("Choose closing Open Positions for the last report date.");
    const value = decimal(r.positionValue).mul(decimal(rate(r)));
    positions[i].baseValue = reportedCents(value.toFixed(2));
    stockTotal = stockTotal.add(value);
  }
  if (
    stockTotal
      .mul(100)
      .minus(last.stocks!)
      .abs()
      .gt(Math.max(stocks.length, stockTotal.abs().mul(0.0001).toNumber(), 1))
  )
    throw new FlexError(
      "IBKR holdings do not match the reported stock and fund total. Check the position summary and FX rates.",
    );

  const activity: Investment[] = [];
  const entries: Posting[] = [];
  const ids = new Set<string>();
  function unique(id: string) {
    if (ids.has(id)) throw new FlexError("Duplicate IBKR transaction identifier. Choose detail rows only.");
    ids.add(id);
    return id;
  }
  let net = new Decimal(0);
  for (const { row: r, type } of cash) {
    const id = unique("cash:" + r.transactionID);
    const day = dated(r.settleDate || r.dateTime || r.reportDate);
    const currency = r.currency;
    if (type === "funding" || type === "adjustment") {
      const entry = funds(currency, day, r.description, r.amount, type === "adjustment");
      entries.push({ ...entry, reference: id });
      if (type === "funding") net = net.add(decimal(r.amount).mul(decimal(rate(r))));
    } else {
      activity.push({
        id,
        date: day,
        type,
        symbol: r.symbol || r.description,
        currency,
        cents: reportedCents(r.amount),
      });
    }
  }
  if (net.minus(decimal(change.depositsWithdrawals)).mul(100).abs().gt(Math.max(1, entries.length)))
    throw new FlexError(
      "Deposits and withdrawals do not match Change in NAV. Include all Cash Transactions in detail.",
    );
  if (
    (change.dividends && reportedCents(change.dividends) && !activity.some((e) => e.type === "dividend")) ||
    (change.withholdingTax && reportedCents(change.withholdingTax) && !activity.some((e) => e.type === "tax"))
  )
    throw new FlexError("Include dividend and tax detail in Cash Transactions.");
  for (const r of trades) {
    activity.push({
      id: unique("trade:" + (r.tradeID || r.transactionID)),
      type: side(r) === "BUY" ? "buy" : "sell",
      date: dated(r.tradeDate || r.dateTime),
      symbol: r.symbol,
      currency: r.currency,
      quantity: decimal(r.quantity).abs().toNumber(),
      price: decimal(r.tradePrice).toNumber(),
      commission: r.ibCommission ? reportedCents(r.ibCommission) : undefined,
      commissionCurrency: r.ibCommissionCurrency || undefined,
    });
  }
  const metric = (s: string) => (s ? reportedCents(s) : undefined);
  const balance = {
    ...last,
    from,
    opening: reportedCents(change.startingValue),
    netTransfers:
      reportedCents(change.depositsWithdrawals) +
      (metric(change.internalCashTransfers) ?? 0) +
      (metric(change.assetTransfers) ?? 0),
    dividends: metric(change.dividends),
    tax: metric(change.withholdingTax),
    fees: metric(change.commissions),
    positions: positions.length ? positions : undefined,
  };
  const s = brokerStatement(accountId, base, balance, entries);
  return { accountId, statement: statement.parse({ ...s, flex: { history: nav, activity } }) };
}

export function parseFlex(xml: string) {
  try {
    return readActivity(xml);
  } catch (error) {
    if (error instanceof FlexError) throw error;
    throw new FlexError("Incomplete IBKR report. Check the Flex Query sections and required fields.");
  }
}

// Each new report is authoritative within its window. Preserve older events
// and the closing snapshots we actually saw, including their original holdings.
export function mergeFlex(old: Statement, next: Statement): Statement {
  if (
    !old.flex ||
    !old.balance ||
    !next.flex ||
    !next.balance?.from ||
    old.account !== next.account ||
    (old.brokerId && next.brokerId && old.brokerId !== next.brokerId) ||
    old.currency !== next.currency ||
    old.balance.date > next.balance.date
  )
    throw new FlexError("Report is older than the saved data or belongs to a different account or currency.");
  const { date, from } = next.balance;
  // A zero net transfer can still represent a deposit and a withdrawal.
  // A changed query must not silently erase a whole kind of activity.
  const kinds = (entries: Posting[], activity: Investment[]) =>
    new Set([
      ...entries.filter((e) => e.date >= from).map((e) => e.movement ?? "cash charge"),
      ...activity.filter((e) => e.date >= from).map((e) => ("quantity" in e ? "trade" : e.type)),
    ]);
  const current = kinds(next.entries, next.flex.activity);
  for (const kind of kinds(old.entries, old.flex.activity)) {
    if (!current.has(kind))
      throw new FlexError(
        "Missing previously reported activity. Check Cash Transactions and Trades before syncing again.",
      );
  }
  const history = new Map([...old.flex.history, old.balance].map((b) => [b.date, b]));
  for (const row of next.flex.history) {
    if (history.get(row.date)?.cents !== row.cents) history.set(row.date, row);
  }
  history.delete(date);
  function retain<T extends { date: string }>(before: T[], current: T[], key: (t: T) => string | undefined) {
    const ids = new Set(current.map(key));
    return [...before.filter((e) => e.date < from && !ids.has(key(e))), ...current];
  }
  return statement.parse({
    ...next,
    holder: old.holder,
    entries: retain(old.entries, next.entries, (e) => e.reference),
    flex: {
      history: [...history.values()].sort((a, b) => a.date.localeCompare(b.date)),
      activity: retain(old.flex.activity, next.flex.activity, (e) => e.id),
    },
  });
}
