import { test } from "node:test";
import assert from "node:assert/strict";
import { documentId } from "../core/ledger.ts";
import { accountStatement } from "../core/nbg.ts";
import { readCsv, readPdf } from "../core/statements.ts";

import { card, wallet, bank } from "./samples.ts";

await test("credits, purchases, fees and unsettled entries retain their actual signs and counts", () => {
  assert.deepEqual(
    readCsv("\uFEFF" + card).entries.map((x) => x.cents),
    [100000, -100000, 800],
  );
  assert.equal(readCsv(card).skipped, 1);
  assert.deepEqual(
    readCsv(wallet).entries.map((x) => x.cents),
    [100000, -50000, -50000],
  );
  assert.equal(readCsv(wallet).skipped, 1);
  assert.equal(readCsv(wallet).balance?.cents, 0);
  assert.equal(readCsv(bank).entries[0].movement, "payment");
});

await test("a known bad statement fails as a whole", () => {
  for (const csv of [
    card.replace("01.05", "31.02"),
    card.replace("1000.00", "1000.001"),
    card.replace("Credit,Posted", "Other,Posted"),
    bank.replace("CHF", "EUR"),
    wallet.replace("-499,1", "-490,1"),
    wallet.replace("COMPLETED", "UNCERTAIN"),
    bank.replace("Coffee", ""),
    "Date,Description\n2025-01-01,Test",
    "",
  ]) {
    assert.throws(() => readCsv(csv));
  }
});

await test("detailed bank statement must explain each balance and reconcile the closing amount", () => {
  const pdf = [
    "Alternative Bank Schweiz AG",
    "Konto 123.123.123-45 / CHF",
    "Anfangssaldo per 01.04.2025 CHF 1'200.00",
    "Schlusssaldo per 30.04.2025 CHF 192.00",
    "Datum Buchungstext Belastung Gutschrift Saldo CHF",
    "29.04.2025 Swisscard AECS GmbH CHF 1'000.00 200.00",
    "29.04.2025 Coffee CHF 8.00 192.00",
  ].join("\n");
  assert.deepEqual(
    readPdf(pdf).entries.map((x) => x.cents),
    [-100000, -800],
  );
  assert.throws(() => readPdf(pdf.replace("1'000.00", "100.00")));
  assert.throws(() => readPdf(pdf.replace("192.00", "193.00")));
});

await test("a credit card PDF must agree with both payments and totals", () => {
  const pdf = [
    "Swisscard",
    "Statement date 15.05.2025",
    "Previous balance Your payments Total new transactions New balance",
    "CHF 1000.00 CHF 1000.00 CHF 992.00 CHF 992.00 CHF 50.00",
    "Date Transaction Amount in CHF",
    "30.04.2025 YOUR PAYMENT - THANK YOU 1000.00",
    "01.05.2025 REVOLUT**9876*, ZURICH 1000.00",
    "01.05.2025 Card refund -8.00",
  ].join("\n");
  const result = readPdf(pdf);
  assert.deepEqual(
    result.entries.map((x) => x.cents),
    [100000, -100000, 800],
  );
  assert.equal(result.balance?.cents, -99200);
  assert.throws(() => readPdf(pdf.replace("-8.00", "8.00")));
});

await test("IBKR positions are a breakdown of the portfolio, never spending", () => {
  const csv = [
    'Statement,Data,Period,"January 1, 2025 - December 31, 2025"',
    "Account Information,Data,Account,U1234567",
    "Account Information,Data,Base Currency,CHF",
    "Net Asset Value,Header,Asset Class,Prior Total,Current Long,Current Short,Current Total,Change",
    "Net Asset Value,Data,Cash,0,0,-10,-10,-10",
    "Net Asset Value,Data,Stock,0,300,0,300,300",
    "Net Asset Value,Data,Total,0,300,-10,290,290",
    "Open Positions,Header,DataDiscriminator,Asset Category,Currency,Symbol,Quantity,Mult,Cost Price,Cost Basis,Close Price,Value,Unrealized P/L,Code",
    "Open Positions,Data,Summary,Stocks,CHF,EXM,1.5,1,100,150,200,300,150,",
  ].join("\n");
  const report = readCsv(csv);
  assert.equal(report.entries.length, 0);
  assert.equal(report.balance?.date, "2025-12-31");
  assert.equal(report.balance?.cents, 29000);
  assert.equal(report.balance?.cash, -1000);
  assert.equal(report.balance?.positions?.[0]?.quantity, 1.5);
  assert.equal(report.balance?.positions?.[0]?.cost, 15000);
  const named = readCsv(
    csv +
      "\nFinancial Instrument Information,Header,Asset Category,Symbol,Description\nFinancial Instrument Information,Data,Stocks,EXM,Example Fund",
  );
  assert.equal(named.balance?.positions?.[0]?.instrumentName, "Example Fund");
  assert.equal(documentId(named), documentId(report));
  assert.throws(() => readCsv(csv.replace("200,300,150", "200,9000,150")));
});

await test("Revolut checks each product separately, even when two errors cancel out", () => {
  const csv = [
    wallet.split("\n")[0],
    "Transfer,Savings,2025-05-01 11:00:00,,Pocket Withdrawal,-20,0,EUR,COMPLETED,30",
    "Transfer,Current,2025-05-01 11:00:00,,Pocket Withdrawal,20,0,EUR,COMPLETED,27",
    "Exchange,Savings,2025-05-01 13:00:00,,Exchanged to EUR,5,0,EUR,COMPLETED,35",
    "Card Payment,Current,2025-05-01 12:00:00,2025-05-02 14:00:00,Library,-7,0,EUR,COMPLETED,20",
  ].join("\n");
  assert.equal(readCsv(csv).balance?.cents, 5500);
  assert.equal(readCsv(csv).balance?.date, "2025-05-02");
  assert.throws(() => readCsv(csv.replace("COMPLETED,35", "COMPLETED,37")));
  assert.throws(() => readCsv(wallet.replace("COMPLETED,500", "COMPLETED,501")));
});

await test("ABS spreadsheets expand bank batches and reject incomplete or out-of-balance batches", () => {
  const csv = [
    "Buchungsdatum,Valutadatum,Auftragsnummer,Konto,Kontoalias,IBAN,Buchungstext,Gutschrift,Belastung",
    "02.02.2025,02.02.2025,X,Current,,CH0011122334,Belast. E-Banking (2 Transaktionen),,-600",
    "02.02.2025,02.02.2025,A,Current,,CH0011122334,1. Cembra Money Bank AG,,-300",
    "02.02.2025,02.02.2025,B,Current,,CH0011122334,2. Swisscard AECS GmbH,,-300",
    "10.02.2025,10.02.2025,C,Current,,CH0011122334,Gutschrift Rent,200,",
  ].join("\n");
  const file = readCsv(csv);
  assert.deepEqual(
    file.entries.map((r) => r.cents),
    [-30000, -30000, 20000],
  );
  assert.deepEqual(
    file.entries.map((r) => r.movement),
    ["payment", "payment", undefined],
  );
  const withBalances = csv
    .split("\n")
    .map((line, i) => line + "," + ["Saldo", "100", "", "", "300"][i])
    .join("\n");
  assert.deepEqual(readCsv(withBalances).balance, { date: "2025-02-10", cents: 30000, opening: 70000 });
  for (const bad of [
    withBalances.replace(",100\n", ",101\n"),
    withBalances.replace(",100\n", ",\n"),
    csv.replace("-600", "-601"),
    csv.replace("2. Swisscard", "3. Swisscard"),
    csv.replace("(2 Trans", "(3 Trans"),
  ])
    assert.throws(() => readCsv(bad));
});

await test("Cembra credit and debit columns distinguish refunds, purchases and each card in a joint statement", () => {
  const lines = [
    "Cembra Money Bank AG",
    "Rechnungsdatum 21.02.2025",
    "Saldovortrag letzte Rechnung CHF 100.00",
    "Neue Belastungen CHF 130.00",
    "Ihre Zahlung/neue Gutschriften CHF 102.00",
    "Saldo per 21.02.2025 zu unseren Gunsten CHF 128.00",
  ].map((text) => [{ x: 12, text }]);
  const row = (text: string, cents: string, x: number) => [
    { x: 16, text },
    { x, text: cents },
  ];
  const grid = [
    ...lines,
    row("Gutschrift CHF", "Belastung CHF", 500),
    row("01.02.2025 Ihre Zahlung", "100.00", 441),
    [{ x: 10, text: "Certo! One Mastercard Hauptkarte endet auf XXXX XXXX XXXX 4321" }],
    row("02.02.2025 03.02.2025 Revolut**4567* Dublin IRL", "80.00", 528),
    [{ x: 204, text: "83,25 EUR FX00.96096096" }],
    [{ x: 10, text: "Certo! One Mastercard Zusatzkarte endet auf XXXX XXXX XXXX 8765" }],
    row("04.02.2025 05.02.2025 Market", "50.00", 522),
    row("04.02.2025 05.02.2025 Market", "2.00", 450),
  ];
  grid[lines.length][0].x = 418;
  const file = readPdf(grid);
  assert.equal(file.account, "Cembra");
  assert.deepEqual(
    file.entries.map((r) => r.cents),
    [10000, -8000, -5000, 200],
  );
  assert.notEqual(file.entries[1].product, file.entries[2].product);
  assert.deepEqual(file.entries[1].originalAmount, { currency: "EUR", cents: 8325 });
  assert.equal(file.entries[2].originalAmount, undefined);
  assert.equal(file.balance?.cents, -12800);
  assert.throws(() => readPdf(grid.slice(0, -1)));
});

await test("Cembra reads the carry-forward column and reconciles both covers before any inserts", () => {
  const line = (text: string, amount?: string, x = 515) =>
    amount
      ? [
          { x: 15, text },
          { x, text: amount },
        ]
      : [{ x: 15, text }];
  const closing = "Saldo per 21.02.2026 zu unseren Gunsten CHF 26.50";
  const old = [
    line("Saldovortrag letzte Rechnung CHF 1.00"),
    line("Neue Belastungen CHF 30.00"),
    line("Ihre Zahlung/neue Gutschriften CHF 2.50"),
    line(closing),
  ];
  const current = [
    line("Kontonummer: 1234 Rechnungsbetrag vom 21.01.2026: CHF 1.00"),
    line("Kreditkartenlimite: CHF 500.00 Einzahlungen: CHF 2.50"),
    line("Teilzahlungsoption: aktiviert Neue Belastungen: CHF 30.00"),
    line("Rechnungsdatum: 21.02.2026 Offener Betrag: CHF 26.50"),
  ];
  const bill = [
    line("Rechnungsdatum 21.02.2026"),
    [
      { x: 420, text: "Gutschrift CHF" },
      { x: 492, text: "Belastung CHF" },
    ],
    line("Saldovortrag letzte Rechnung", "1.00", 450),
    line("01.02.2026 Ihre Zahlung", "2.50", 442),
    line("03.02.2026 04.02.2026 Market", "30.00"),
    line(closing),
    line("22.01.2026 - 21.02.2026 Rechnungsdatum: 21.02.2026"),
    line("01.01.2026 Example", "30.00"),
  ];
  const parse = (cover: typeof old, entries = bill) =>
    readPdf([line("Cembra Money Bank AG"), ...cover, ...entries]);
  const file = parse(old);
  assert.deepEqual(parse(current), file);
  assert.equal(file.balance?.cents, -2650);
  assert.deepEqual(
    file.entries.map((e) => e.cents),
    [250, -3000],
  );
  assert.throws(() =>
    parse(
      old,
      bill.filter((_, i) => i !== 3),
    ),
  );
  assert.throws(() =>
    parse(
      current,
      bill.map((r, i) => (i === 2 ? line("Saldovortrag letzte Rechnung", "1.00") : r)),
    ),
  );
  assert.throws(() =>
    parse([...current.slice(0, 3), line("Rechnungsdatum: 21.02.2026 Offener Betrag: CHF 26.51")]),
  );
  assert.throws(() => parse([...current, ...bill, ...current]));
});

await test("IBKR cash movements are read only in their own column and match their currency subtotal", () => {
  const lines = [
    "Activity Statement",
    "January 1, 2025 - December 31, 2025",
    "Account Information",
    "Account U1234567",
    "Base Currency CHF",
    "Net Asset Value",
    "Total 0 1000 0 1000 1000",
    "Ending Value 1000",
  ].map((text) => [{ x: 20, text }]);
  const side = (text: string) => [
    { x: 20, text: "Other section" },
    { x: 420, text },
  ];
  const input = [
    ...lines,
    side("Deposits & Withdrawals"),
    side("Date Description Amount"),
    side("CHF"),
    side("2025-01-22 Disbursement Initiated by A Name -300.00"),
    side("Total -300.00"),
    side("Fees"),
  ];
  assert.equal(readPdf(input).account, "IBKR …4567");
  const entries = readPdf(input).entries;
  assert.equal(entries.length, 1);
  assert.equal(entries[0].cents, -30000);
  assert.equal(entries[0].flow, "transfer");
  assert.throws(() => readPdf([...input.slice(0, -2), side("Total 42.00")]));
});

await test("IBKR reads ordinary and wrapped names only from the instrument table", () => {
  const lines = [
    "Activity Statement",
    "January 1, 2025 - December 31, 2025",
    "Account U1234567",
    "Base Currency CHF",
    "Net Asset Value",
    "Total 0 300 0 300 300",
    "Open Positions",
    "Stocks",
    "CHF",
    "AAA 1 1 100 100 125 125 25",
    "BBB 1 1 100 100 175 175 75",
    "Total 200 300",
    "Financial Instrument Information",
  ].map((text) => [{ x: 20, text }]);
  const rows = [
    ...lines,
    [
      { x: 20, text: "Symbol" },
      { x: 120, text: "Description" },
      { x: 240, text: "Conid" },
    ],
    [{ x: 20, text: "Stocks" }],
    [
      { x: 20, text: "AAA" },
      { x: 120, text: "Sample stock" },
      { x: 240, text: "123" },
    ],
    [{ x: 120, text: "World stock" }],
    [
      { x: 20, text: "BBB" },
      { x: 240, text: "456" },
    ],
    [{ x: 120, text: "fund" }],
  ];
  const named = readPdf(rows);
  assert.deepEqual(
    named.balance?.positions?.map((p) => p.instrumentName),
    ["Sample stock", "World stock fund"],
  );
  assert.equal(documentId(named), documentId(readPdf(lines)));
});

await test("year-end balances contain no spending, even when the certificate also lists interest", () => {
  const annual = readPdf(
    "Alltagskonto 000.000.123-45 / CHF\nZinsausweis / Kapitalausweis 2025\nZins 20.00\nBuchsaldo am 31.12.2025 3'609.80",
  );
  assert.equal(annual.balance?.cents, 360980);
  assert.equal(annual.entries.length, 0);
  assert.equal(
    readPdf(
      "Swisscard\nCertificate of interest / Investment report 2025\nBalance in our favor as of December 31, 2025 CHF 187.28",
    ).balance?.cents,
    -18728,
  );
  assert.equal(
    readPdf(
      "Cembra Money Bank\nBescheinigung für die Steuern per 31.12.25\nKonto-Nr. Saldo Soll Haben\n1234567890 218.60 89.00 0.00 0.00 0.00 0.00",
    ).balance?.cents,
    -21860,
  );
});

await test("a Greek mortgage notice is a dated debt and never a second payment", () => {
  const source = [
    "ΕΘΝΙΚΗ ΤΡΑΠΕΖΑ ΤΗΣ ΕΛΛΑΔΟΣ Α.Ε.",
    "ΑΡΙΘΜΟΣ ΛΟΓ/ΣΜΟΥ ΣΤΕΓΑΣΤΙΚΟΥ ΔΑΝΕΙΟΥ : 1111 2222223333",
    "Ημερομηνία έκδοσης:29/10/2026",
    "Ημερομηνία λήξης επόμενης δόσης: 19/11/2026",
    "Συνολική Ληξιπρόθεσμη Οφειλή: 0,00",
    "19/11/2026 520,25 529,75 0,00 0,00 1.050,00",
    "Υπόλ. αλήκτου κεφαλαίου 29/10/2026 180.124,56",
  ].join("\n");
  const data = readPdf(source);
  assert.equal(data.kind, "debt");
  assert.equal(data.entries.length, 0);
  assert.equal(data.balance?.cents, -18012456);
  assert.deepEqual(data.balance?.next, { date: "2026-11-19", cents: -105000 });
  assert.throws(() => readPdf(source.replace("520,25", "500,25")));
  assert.throws(() => readPdf(source.replace("Οφειλή: 0,00", "Οφειλή: 48,00")));
});

await test("NBG transfer receipts separate a purchase from the actual bank fee", () => {
  const source = [
    "ΜΕΤΑΦΟΡΑ ΣΕ ΤΡΑΠΕΖΑ ΕΣΩΤΕΡΙΚΟΥ",
    "Αριθμός συναλλαγής: ABC12345",
    "Λογαριασμός χρέωσης: GR0000000000000000000000012",
    "Όνομα Δικαιούχου: Example",
    "Ποσό: 1.000,00 €",
    "Σύνολο εξόδων: 2,50 €",
    "Συνολική χρέωση: 1.002,50 €",
    "Χρονοσφραγίδα Συναλλαγής: 12/03/2026 10:00:03",
  ].join("\n");
  const data = readPdf(source);
  assert.equal(data.currency, "EUR");
  assert.equal(data.account, "NBG …0012");
  assert.deepEqual(
    data.entries.map((e) => e.cents),
    [-100000, -250],
  );
  assert.equal(data.entries[0].reference, "ABC12345");
  assert.throws(() => readPdf(source.replace("1.002,50", "1.003,50")));
});

await test("NBG uses the account sheet, signs, booking dates and running balances", () => {
  const heading = [
    "Ημερομηνία",
    "Ώρα",
    "Ποσό συναλλαγής",
    "Νόμισμα",
    "Χρέωση / Πίστωση",
    "Αριθμός αναφοράς",
    "Περιγραφή",
    "Λογιστικό Υπόλοιπο",
    "Είδος εργασίας",
    "Ονοματεπώνυμο αντισυμβαλλόμενου",
    "Ονοματεπώνυμο συμβαλλόμενου",
    "Τράπεζα αντισυμβαλλόμενου",
  ];
  const meta = [
    ["Αριθμός Λογαριασμού", "12345670012"],
    ["Νόμισμα Λογαριασμού", "EUR"],
  ];
  const transfer = [
    "02/03/2026",
    "10:12",
    "75",
    "EUR",
    "Χ",
    "bank-id",
    "Invoice",
    "125",
    "90003 GPP",
    "Example",
  ];
  const rent = ["01/03/2026", "12:05", "200", "EUR", "Π", "income", "Ενοίκιο Μαρτίου", "200", "90102"];
  const top = [
    "03/03/2026",
    "15:23",
    "25",
    "EUR",
    "Π",
    "wire",
    "From Revolut",
    "150",
    "90001",
    "A B",
    "B A",
    "REVOLT21",
  ];
  const parse = (rows: string[][]) => accountStatement([heading, ...rows], meta);
  const file = parse([top, transfer, rent]);
  assert.equal(file.account, "NBG …0012");
  assert.equal(file.currency, "EUR");
  assert.equal(file.balance?.date, "2026-03-03");
  assert.equal(file.balance?.opening, 0);
  assert.equal(file.balance?.cents, 15000);
  assert.deepEqual(
    file.entries.map((e) => [e.cents, e.flow]),
    [
      [2500, "transfer"],
      [-7500, "expense"],
      [20000, "income"],
    ],
  );
  assert.equal(file.entries[2].category, "Rental income");
  assert.equal(parse([rent, transfer, top]).balance?.cents, 15000);
  const loan = rent.with(6, "12345678901").with(8, "91002 ΣΥΜΨΗΦΙΣΤΙΚΗ ΠΙΣΤΩΣΗ ΛΟΓ. ΧΟΡΗΓΗΣΕΩΝ");
  const credit = parse([loan]).entries[0];
  assert.equal(credit.flow, "transfer");
  assert.equal(credit.category, "Loan proceeds");
  assert.ok(!credit.description.includes(loan[6]));
  assert.throws(() => accountStatement([heading, rent], []));
  for (const [column, value] of [
    [2, "-75"],
    [3, "USD"],
    [4, "?"],
    [7, "125.01"],
  ] as const)
    assert.throws(() => parse([top, transfer.with(column, value), rent]));
  assert.throws(() => parse([top, rent]));
});

await test("the DEGIRO portfolio includes cash and foreign holdings only once", () => {
  const source = [
    "DEGIRO",
    "Portfolio Overview per 31-12-2025",
    "Product Symbol/ISIN Quantity Closing price Local value Value in CHF",
    "CASH & CASH FUND (CHF) 10.00",
    "Sample Fund XX0000000001 2 40.0000 80.00 EUR 76.00",
    "Total portfolio value 86.00 CHF",
  ].join("\n");
  const snapshot = readPdf(source).balance;
  assert.equal(snapshot?.cents, 8600);
  assert.equal(snapshot?.cash, 1000);
  assert.equal(snapshot?.positions?.[0]?.value, 8000);
  assert.equal(snapshot?.positions?.[0]?.instrumentName, "Sample Fund");
  assert.throws(() => readPdf(source.replace("86.00", "76.00")));
});

await test("a tax bundle cannot silently become a single statement", () => {
  assert.throws(
    () => readPdf("Activity Statement\nNet Asset Value\nDEGIRO\nPortfolio Overview per 31-12-2025"),
    /multiple statements/,
  );
});

await test("IBKR CSV accepts full precision and settlement dates, and verifies the closing NAV and cash subtotal", () => {
  const csv = [
    "Statement,Header,Field Name,Field Value",
    'Statement,Data,Period,"January 1, 2025 - December 31, 2025"',
    "Account Information,Data,Account,U1234567",
    "Account Information,Data,Base Currency,CHF",
    "Net Asset Value,Header,Asset Class,Prior Total,Current Long,Current Short,Current Total,Change",
    "Net Asset Value,Data,Cash ,0,0,0,10.122954,0",
    "Net Asset Value,Data,Stock,0,0,0,200.012,0",
    "Net Asset Value,Data,Total,0,0,0,210.134954,0",
    "Change in NAV,Header,Field Name,Field Value",
    "Change in NAV,Data,Dividends,3.174",
    "Change in NAV,Data,Ending Value,210.134954",
    "Open Positions,Header,DataDiscriminator,Asset Category,Currency,Symbol,Quantity,Mult,Cost Price,Cost Basis,Close Price,Value,Unrealized P/L,Code",
    "Open Positions,Data,Summary,Stocks,CHF,XX,2,1,90.232,180.464,100.006,200.012,19.548,",
    "Deposits & Withdrawals,Header,Currency,Settle Date,Description,Amount",
    "Deposits & Withdrawals,Data,CHF,2025-01-03,Electronic Transfer,520.10",
    "Deposits & Withdrawals,Data,CHF,2025-03-04,Disbursement,-300",
    "Deposits & Withdrawals,Data,Total,,,220.10",
  ].join("\n");
  const result = readCsv(csv);
  const resaved = csv
    .split("\n")
    .map((line) => '"' + line.replaceAll('"', '""') + '";;')
    .join("\n");
  assert.deepEqual(readCsv(resaved), result);
  assert.equal(result.balance?.cents, 21013);
  assert.equal(result.balance?.cash, 1012);
  assert.equal(result.balance?.dividends, 317);
  assert.equal(result.balance?.positions?.[0].value, 20001);
  assert.deepEqual(
    result.entries.map((r) => [r.date, r.cents]),
    [
      ["2025-01-03", 52010],
      ["2025-03-04", -30000],
    ],
  );
  assert.throws(() => readCsv(csv.replace("Ending Value,210", "Ending Value,300")));
  assert.throws(() => readCsv(csv.replace("Total,,,220", "Total,,,250")));
  assert.throws(() => readCsv(csv.replace("2025-03-04", "")));
  assert.throws(() =>
    readCsv(csv.replace("Account,U1234567", "Account,U1234567\nAccount Information,Data,Account,U2345678")),
  );
});

await test("IBKR daily summaries only recover holdings when one rate explains every change and the stock total", () => {
  const daily = [
    "Activity Statement",
    "May 8, 2025",
    "Account Information",
    "Account U1234567",
    "Base Currency CHF",
    "Net Asset Value",
    "Stock 85.00 90.00 0 90.00 5.00",
    "Total 85.00 90.00 0 90.00 5.00",
    "Ending Value 90.00",
    "Mark-to-Market Performance Summary",
    "Quantity Price Mark-to-Market P/L",
    "Symbol Prior Current Prior Current Position Transaction Commissions Other Total Code",
    "Stocks",
    "SAMPLE 2 2 48.0000 50.0000 3.60 0.00 0.00 0.00 3.60",
    "Total Stocks 3.60 0.00 0.00 0.00 3.60",
    "Forex",
    "CHF 0 0 1 1 0 0 0 0 0",
    "USD 0 0 0.92 0.90 0 0 0 0 0",
    "Total Forex 0 0 0 0 0",
  ].join("\n");
  const balances = readPdf(daily).balance;
  assert.equal(balances?.stocks, 9000);
  assert.deepEqual(balances?.positions, [
    { symbol: "SAMPLE", quantity: 2, price: 50, value: 10000, cost: null, currency: "USD", inferredRate: 0.9 },
  ]);
  for (const changed of [
    daily.replace("3.60", "4.50"),
    daily.replace("0.90", "0.88"),
    daily.replace("Total Forex", "GBP 0 0 0.90 0.90 0 0 0 0 0\nTotal Forex"),
    daily.replace("SAMPLE 2", "SAMPLE 1"),
  ]) {
    const aggregate = readPdf(changed).balance;
    assert.equal(aggregate?.positions, undefined);
    assert.equal(aggregate?.cents, 9000);
  }
});
