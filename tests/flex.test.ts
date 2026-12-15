import { test } from "node:test";
import assert from "node:assert/strict";
import { brokerGroup } from "../core/broker.ts";
import { parseFlex, mergeFlex } from "../core/flex.ts";
import { documentId, makeLedger } from "../core/ledger.ts";
import { portfolio } from "../core/finance.ts";
import { statement } from "../core/model.ts";
import type { Book, Statement } from "../core/model.ts";
import { readCsv } from "../core/statements.ts";
import { downloadFlex } from "../worker/flex.ts";

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse type="AF"><FlexStatements count="1">
<FlexStatement accountId="U0001234" fromDate="20250101" toDate="20250131">
<AccountInformation currency="CHF" />
<EquitySummaryInBase>
  <EquitySummaryByReportDateInBase reportDate="20250102" cash="120" stock="0" total="120"/>
  <EquitySummaryByReportDateInBase reportDate="20250131" cash="-15" stock="180" total="165"/>
</EquitySummaryInBase>
<ChangeInNAV startingValue="120" depositsWithdrawals="40" dividends="9" commissions="-1" withholdingTax="-3" internalCashTransfers="0" assetTransfers="0" endingValue="165"/>
<OpenPositions>
  <OpenPosition assetCategory="STK" levelOfDetail="SUMMARY" symbol="ABC" currency="USD" position="2.5" markPrice="80" positionValue="200" costBasisMoney="190" fxRateToBase="0.9"/>
  <OpenPosition assetCategory="STK" levelOfDetail="LOT" symbol="ABC" currency="USD" position="1" markPrice="80" positionValue="80"/>
</OpenPositions>
<CashTransactions>
  <CashTransaction type="Deposits &amp; Withdrawals" currency="CHF" amount="40" dateTime="20250103;101010" transactionID="001" description="Electronic transfer"/>
  <CashTransaction type="Dividends" symbol="ABC" currency="USD" amount="10" reportDate="20250130" transactionID="002"/>
  <CashTransaction type="Withholding Tax" symbol="ABC" currency="USD" amount="-3.333" reportDate="20250130" transactionID="003"/>
</CashTransactions>
<Trades>
  <Trade levelOfDetail="ORDER" tradeID="21" />
  <Trade levelOfDetail="EXECUTION" tradeID="22" symbol="ABC" tradeDate="20250104" currency="USD" quantity="2.5" tradePrice="75.5" buySell="BUY" ibCommission="-1.1" ibCommissionCurrency="USD"/>
</Trades>
</FlexStatement></FlexStatements></FlexQueryResponse>`;

function household(...items: Statement[]): Book {
  return {
    documents: items.map((s) => ({ statement: s, id: documentId(s), filename: "file", imported: 0 })),
    changes: [],
    rates: {},
  };
}

await test("Flex keeps margin, gross holdings, investment return and individual executions separate from spending", () => {
  const { statement: s } = parseFlex(xml);
  assert.equal(s.account, "IBKR …1234");
  assert.equal(JSON.stringify(s).includes("U0001234"), false);
  assert.equal(documentId(statement.parse(JSON.parse(JSON.stringify(s)))), documentId(s));
  const result = portfolio(household(s), {});
  assert.equal(result.total, 16500);
  assert.deepEqual(
    result.accounts[0].history.map((b) => b.cents),
    [12000, 16500],
  );
  const b = s.balance!;
  assert.equal(b.cash, -1500);
  assert.equal(b.cents - b.opening! - b.netTransfers!, 500);
  assert.equal(b.positions?.length, 1);
  assert.equal(b.positions?.[0].cost, 19000);
  const named = parseFlex(xml.replace('symbol="ABC"', 'symbol="ABC" description="Sample Stock"')).statement;
  assert.equal(named.balance?.positions?.[0].instrumentName, "Sample Stock");
  assert.equal(documentId(named), documentId(s));
  assert.equal(b.dividends, 900);
  assert.equal(b.tax, -300);
  assert.equal(b.fees, -100);
  assert.deepEqual(s.flex?.activity.map((r) => r.type).sort(), ["buy", "dividend", "tax"]);
  const tax = s.flex?.activity.find((r) => r.type === "tax");
  assert.equal(tax && "cents" in tax && tax.cents, -333);
  assert.deepEqual(
    makeLedger(household(s)).rows.map((r) => [r.flow, r.cents]),
    [["transfer", 4000]],
  );
});

await test("an IBKR payment in the bank, Activity CSV and Flex report makes one pair in either order", () => {
  const cash = readCsv("Date,Description,Account,Amount,Currency\n2025-01-02,Interactive Brokers,Bank,-40,CHF");
  const csv = readCsv(
    [
      "Statement,Header,Field Name,Field Value",
      "Statement,Data,Period,2025-01-31",
      "Account Information,Data,Account,U0001234",
      "Account Information,Data,Base Currency,CHF",
      "Net Asset Value,Header,Asset Class,Current Total",
      "Net Asset Value,Data,Total,165",
      "Deposits & Withdrawals,Header,Currency,Settle Date,Description,Amount",
      "Deposits & Withdrawals,Data,CHF,2025-01-03,Wire deposit,40",
    ].join("\n"),
  );
  const f = parseFlex(xml).statement;
  for (const book of [household(f, cash, csv), household(cash, csv, f)]) {
    const before = makeLedger(household(csv)).rows[0];
    book.changes.push({
      type: "label",
      id: before.id,
      flow: "transfer",
      category: "Broker transfers",
      note: "Verified",
    });
    const ledger = makeLedger(book);
    assert.equal(ledger.rows.length, 2);
    assert.equal(ledger.pairs.length, 1);
    assert.equal(ledger.byId.get(before.id)?.note, "Verified");
    assert.equal(ledger.byId.get(before.id)?.sources.length, 2);
    assert.equal(portfolio(book, {}).total, 16500);
  }
  const repeated = xml
    .replace(
      "</CashTransactions>",
      '<CashTransaction type="Deposits/Withdrawals" currency="CHF" dateTime="20250103" amount="40" transactionID="004" description="Second"/></CashTransactions>',
    )
    .replace('depositsWithdrawals="40"', 'depositsWithdrawals="80"');
  const ledger = makeLedger(household(cash, csv, parseFlex(repeated).statement));
  assert.equal(ledger.rows.length, 3);
  assert.equal(ledger.pairs.length, 0);
});

await test("overlapping sync is idempotent, applies corrections, keeps older dates and rejects stale or unrelated reports", () => {
  const s = parseFlex(xml).statement;
  assert.equal(documentId(mergeFlex(s, s)), documentId(s));
  const correction = parseFlex(xml.replace('tradePrice="75.5"', 'tradePrice="75.6"')).statement;
  const updated = mergeFlex(s, correction);
  assert.equal(updated.flex?.activity.length, 3);
  assert.equal(documentId(updated), documentId(correction));
  const next = parseFlex(
    xml
      .replaceAll("202501", "202503")
      .replaceAll('transactionID="00', 'transactionID="10')
      .replace('tradeID="22"', 'tradeID="32"'),
  ).statement;
  const merged = mergeFlex(updated, next);
  assert.equal(merged.entries.length, 2);
  assert.equal(merged.flex?.activity.length, 6);
  assert.equal(portfolio(household(merged), {}).accounts[0].history.length, 4);
  assert.equal(documentId(mergeFlex(merged, next)), documentId(merged));
  assert.throws(() => mergeFlex(merged, s));
  assert.throws(() => mergeFlex(s, { ...next, account: "Other" }));
});

await test("a foreign position or deposit needs its own FX Rate to Base even with general rates enabled", () => {
  const missing = xml
    .replace(' fxRateToBase="0.9"', "")
    .replace(
      "<OpenPositions>",
      '<ConversionRates><ConversionRate rate="0.9"/></ConversionRates><OpenPositions>',
    );
  assert.throws(() => parseFlex(missing), /Select All.*Open Positions.*FX Rate to Base/);
  const foreign = xml.replace('currency="CHF" amount="40"', 'currency="USD" amount="50"');
  assert.throws(() => parseFlex(foreign), /Select All.*Cash Transactions.*FX Rate to Base/);
  const defaults = foreign
    .replace(' fxRateToBase="0.9"', "")
    .replace(' transactionID="001"', "")
    .replace(' tradeID="22"', "")
    .replace(' buySell="BUY"', "");
  assert.throws(
    () => parseFlex(defaults),
    /Open Positions.*FX Rate to Base.*Cash Transactions.*Transaction ID.*FX Rate to Base.*Trades.*Trade ID.*Buy\/Sell/,
  );
  const fixed = foreign.replace('amount="50"', 'amount="50" fxRateToBase="0.8"');
  const { balance } = parseFlex(fixed).statement;
  assert.equal(balance?.positions?.[0].baseValue, 18000);
  assert.equal(balance?.netTransfers, 4000);
});

await test("invalid Flex data never replaces a verified balance or silently loses funding", () => {
  for (const bad of [
    xml.slice(0, -1),
    xml.replace('type="AF"', 'type="TC"'),
    xml.replace('count="1"', 'count="2"'),
    xml.replace('endingValue="165"', 'endingValue="166"'),
    xml.replace('positionValue="200"', 'positionValue="198"'),
    xml.replace('stock="180"', 'stock="150"'),
    xml.replace('currency="CHF" amount="40"', 'currency="CHF" amount="42"'),
    xml.replace(/<CashTransactions>[\s\S]*?<\/CashTransactions>/, ""),
    xml.replace('transactionID="002"', 'transactionID="001"'),
    xml.replace("20250103", "20250230"),
    xml.replace("<FlexQueryResponse", '<!DOCTYPE x [<!ENTITY y SYSTEM "file:///example">]><FlexQueryResponse'),
  ])
    assert.throws(() => parseFlex(bad));
});

await test("Flex v3 polls the original IBKR host, ignores response URLs and never repeats the order", async () => {
  const calls: URL[] = [];
  const responses = [
    "<FlexStatementResponse><Status>Success</Status><ReferenceCode>0007</ReferenceCode><url>https://example.org</url></FlexStatementResponse>",
    "<FlexStatementResponse><Status>Warn</Status><ErrorCode>1019</ErrorCode></FlexStatementResponse>",
    xml,
  ];
  const result = await downloadFlex(
    { token: "00000000000000123456789", query: "000123" },
    (url, options) => {
      assert.ok(url instanceof URL);
      calls.push(url);
      assert.equal(options?.redirect, "manual");
      assert.ok(new Headers(options?.headers).get("user-agent"));
      return Promise.resolve(new Response(responses.shift()));
    },
    () => Promise.resolve(),
  );
  assert.equal(result.statement.account, "IBKR …1234");
  assert.deepEqual(
    calls.map((url) => [
      url.origin,
      url.pathname.split("/").pop(),
      url.searchParams.get("q"),
      url.searchParams.get("v"),
    ]),
    ["SendRequest", "GetStatement", "GetStatement"].map((path, i) => [
      "https://ndcdyn.interactivebrokers.com",
      path,
      i ? "0007" : "000123",
      "3",
    ]),
  );
});

await test("a payment shown in two differently worded exports and the XML stays one, even with repeated deposits", () => {
  const first = parseFlex(xml).statement;
  const printed = (name: string, times: number) =>
    statement.parse({
      ...first,
      flex: undefined,
      entries: Array.from({ length: times }, () => ({
        ...first.entries[0],
        description: name,
        reference: undefined,
      })),
    });
  const singleton = makeLedger(household(first, printed("Deposit", 1), printed("Bank transfer", 1)));
  assert.equal(singleton.rows.length, 1);
  assert.equal(singleton.rows[0].sources.length, 3);
  const both = statement.parse({
    ...first,
    entries: [...first.entries, { ...first.entries[0], reference: "cash:another" }],
  });
  const repeated = makeLedger(household(printed("Deposit", 2), both, printed("Bank transfer", 2)));
  assert.equal(repeated.rows.length, 2);
  assert.deepEqual(
    repeated.rows.map((r) => r.sources.length),
    [3, 3],
  );
  const extra = makeLedger(household(first, printed("Deposit", 2)));
  assert.equal(extra.rows.length, 2);
});

await test("cash commission adjustments stay fees even if the broker uses a short description", () => {
  const extra =
    '<CashTransaction type="Commission Adjustments" currency="CHF" amount="-0.8" dateTime="20250112" transactionID="005" description="Adjustment"/>';
  const s = parseFlex(xml.replace("</CashTransactions>", extra + "</CashTransactions>")).statement;
  assert.equal(s.entries.length, 2);
  assert.equal(s.entries[1].flow, "expense");
  assert.equal(s.entries[1].category, "Fees & interest");
  assert.equal(s.entries[1].movement, undefined);
});

await test("an overlapping report with missing sections or the wrong detail cannot erase prior activity", () => {
  const equal = xml
    .replace('depositsWithdrawals="40"', 'depositsWithdrawals="0"')
    .replace(
      "</CashTransactions>",
      '<CashTransaction type="Deposits/Withdrawals" currency="CHF" amount="-40" dateTime="20250106" transactionID="004" description="Return"/></CashTransactions>',
    );
  const s = parseFlex(equal).statement;
  assert.equal(s.entries.length, 2);
  for (const broken of [
    equal.replace(/<CashTransactions>[\s\S]*?<\/CashTransactions>/, ""),
    equal.replace(/<Trades>[\s\S]*?<\/Trades>/, ""),
    equal.replace(/<Trade levelOfDetail="EXECUTION"[^>]*\/>/, ""),
    equal.replace(/<CashTransactions>[\s\S]*?<\/CashTransactions>/, "<CashTransactions/>"),
  ])
    assert.throws(() => mergeFlex(s, parseFlex(broken).statement));
});

await test("Flex IDs survive corrected dates and amounts across manual and automatic imports", () => {
  const first = parseFlex(xml).statement;
  const revised = parseFlex(
    xml
      .replace('amount="40"', 'amount="50"')
      .replace('depositsWithdrawals="40"', 'depositsWithdrawals="50"')
      .replace("20250103", "20250106")
      .replace('tradeID="22"', 'tradeID="22" transactionID="1102"'),
  ).statement;
  revised.flex!.automatic = true;
  for (const group of [
    [first, revised],
    [revised, first],
  ]) {
    const book = household(...group);
    const rows = makeLedger(book).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].sources.length, 2);
    assert.equal(rows[0].cents, 5000);
    assert.equal(rows[0].date, "2025-01-06");
    assert.equal(portfolio(book, {}).accounts[0].events.length, 3);
  }
});

await test("two different IBKR accounts ending in 1234 retain distinct balances and transfers", () => {
  const first = parseFlex(xml).statement;
  const other = parseFlex(xml.replace("U0001234", "U0091234")).statement;
  const book = household(first, other);
  assert.equal(portfolio(book, {}).total, 33000);
  assert.equal(makeLedger(book).rows.length, 2);
  assert.throws(() => mergeFlex(first, other));
  assert.ok(!JSON.stringify(book).includes("U0091234"));
});

await test("fund holdings and exchange trades remain visible without crediting the household twice", () => {
  const { statement: s } = parseFlex(
    xml
      .replace('stock="180"', 'stock="0" funds="180"')
      .replaceAll('assetCategory="STK"', 'assetCategory="FUND"')
      .replace('buySell="BUY"', 'buySell="EXCHANGE BUY"'),
  );
  assert.equal(s.balance?.positions?.[0].symbol, "ABC");
  assert.equal(s.flex?.activity.find((e) => e.type === "buy")?.symbol, "ABC");
  assert.equal(portfolio(household(s), {}).total, 16500);
  assert.equal(makeLedger(household(s)).rows.length, 1);
});

await test("a manual report and sync inherit the same owner and cannot diverge later", () => {
  const s = parseFlex(xml).statement;
  const book = household({ ...s, holder: "Example" });
  assert.equal(brokerGroup(book.documents, s).holder, "Example");
  assert.throws(() => brokerGroup(book.documents, { ...s, holder: "Another" }));
  assert.throws(() => brokerGroup(book.documents, { ...s, currency: "EUR" }));
  assert.throws(() => brokerGroup(household(s).documents, { ...s, holder: "Another" }));
  const other = parseFlex(xml.replace("U0001234", "U0091234")).statement;
  assert.equal(brokerGroup(book.documents, { ...other, holder: "Another" }).holder, "Another");
});

await test("broker interest and fees explain investment activity without counting payouts as paychecks", () => {
  const parsed = parseFlex(
    xml.replace(
      "</CashTransactions>",
      `<CashTransaction type="Broker Interest Paid" currency="CHF" amount="-11" dateTime="20250106" transactionID="004" description="Margin"/>
 <CashTransaction type="Other Fees" currency="CHF" amount="-1" dateTime="20250106" transactionID="005" description="Charge"/></CashTransactions>`,
    ),
  ).statement;
  assert.deepEqual(parsed.flex?.activity.map((e) => e.type).sort(), ["buy", "dividend", "fee", "interest", "tax"]);
  assert.equal(makeLedger(household(parsed)).rows.length, 1);
});
