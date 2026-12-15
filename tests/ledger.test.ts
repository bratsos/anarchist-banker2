import assert from "node:assert/strict";
import { test } from "node:test";
import {
  documentId,
  makeLedger,
  report,
  receipts,
  missingSources,
  walletSpending,
  preferredYear,
  transferCoverage,
} from "../core/ledger.ts";
import type { Book, Change, Document, Statement } from "../core/model.ts";
import { readCsv, readPdf } from "../core/statements.ts";
import { accountStatement } from "../core/nbg.ts";
import { card, wallet, bank } from "./samples.ts";

const documents = (sources: Statement[]): Document[] =>
  sources.map((statement, i) => ({ statement, id: String(i), filename: "statement-" + i, imported: i }));

function ledger(sources: Statement[], changes: Change[] = [], rates: Book["rates"] = {}) {
  return makeLedger({ documents: documents(sources), changes, rates });
}

const [checking, cc, chf] = [bank, card, wallet].map(readCsv);

await test("bank → card → Revolut → shops leaves only the actual purchases and refunds, in all orders", () => {
  for (const order of [
    [checking, cc, chf],
    [checking, chf, cc],
    [cc, checking, chf],
    [cc, chf, checking],
    [chf, checking, cc],
    [chf, cc, checking],
  ]) {
    for (const lines of [order, [...order, ...order], [...order, { ...chf, entries: chf.entries.slice(1, 2) }]]) {
      const book = ledger(lines);
      assert.equal(book.rows.length, 8);
      assert.equal(book.pairs.length, 2);
      assert.equal(new Set(book.pairs.flatMap(([a, b]) => [a.id, b.id])).size, 4);
      const all = report(book, "2025");
      assert.equal(all.spent, 100000);
      assert.equal(all.income, 0);
      assert.equal(all.count, 4);
      assert.equal(report(book, "2025-05").spent, 99200);
      assert.equal(receipts(book, { period: "2025", scope: "expense" }).length, 4);
    }
  }
});

await test("never infer a transfer from amount or date alone, even with a close wrong amount or missing account", () => {
  const near = readCsv(
    wallet
      .replace("1000,0", "999.99,0")
      .replace("COMPLETED,1000", "COMPLETED,999.99")
      .replace("COMPLETED,500", "COMPLETED,499.99")
      .replace("COMPLETED,0\n", "COMPLETED,-0.01\n"),
  );
  const strangers = readCsv(
    bank.replace("Swisscard AECS GmbH", "Unrelated purchase").replace("2025-04-29", "2025-04-30"),
  );
  assert.equal(ledger([strangers, cc, near]).pairs.length, 0);
  assert.equal(report(ledger([strangers, cc]), "2025").spent, 100000);
  const onlyCard = ledger([cc]);
  assert.equal(onlyCard.pairs.length, 0);
  assert.equal(report(onlyCard, "2025").unmatched, 2);
  assert.equal(ledger([cc, { ...chf, entries: [{ ...chf.entries[0], date: "2025-05-07" }] }]).pairs.length, 0);
  const twoDeposits = { ...chf, entries: [...chf.entries, { ...chf.entries[0], time: "11:11:11" }] };
  const ambiguous = ledger([cc, twoDeposits]);
  assert.equal(ambiguous.pairs.length, 0);
  assert.equal(ambiguous.rows.filter((r) => r.ambiguous).length, 3);
});

await test("a foreign top-up uses the printed wallet amount, even if a CHF deposit equals the card charge", () => {
  const charge = (foreign: string) =>
    readCsv(
      [
        "Transaction date,Description,Card number,Currency,Amount,Debit/Credit,Status,Foreign Currency,Amount in foreign currency",
        "01.05.2025,REVOLUT**9876*,**** 1212,CHF,95,Debit,Posted," + foreign,
      ].join("\n"),
    );
  const deposit = (currency: string, value: number) =>
    readCsv(
      [
        wallet.split("\n")[0],
        `Deposit,Current,2025-05-01 09:00:00,,Top up by *1212,${value},0,${currency},COMPLETED,${value}`,
      ].join("\n"),
    );
  const card = charge("EUR,100");
  const legacy = charge(",");
  const eur = deposit("EUR", 100);
  const sameCHF = deposit("CHF", 95);
  const rates = { EUR: { "2025-05-01": 0.95 } };
  assert.equal(documentId(card), documentId(legacy));
  for (const order of [
    [legacy, card, sameCHF, eur],
    [eur, sameCHF, card, legacy],
  ]) {
    const result = ledger(order, [], rates);
    assert.equal(result.rows.length, 3);
    assert.equal(result.pairs.length, 1);
    const [debit, credit] = result.pairs[0];
    assert.deepEqual(
      [debit.cents, debit.currency, credit.cents, credit.currency],
      [-9500, "CHF", 10000, "EUR"],
    );
    assert.equal(report(result, "2025").spent, 0);
  }
  assert.equal(ledger([legacy, eur], [], rates).pairs.length, 0);
  assert.equal(ledger([card, deposit("EUR", 99.99), sameCHF], [], rates).pairs.length, 0);
  assert.equal(ledger([card, { ...eur, holder: "Other" }]).pairs.length, 0);
});

await test("exchange sides use exact timestamp and target currency, fees stay in spending", () => {
  const exchange = (currency: string, amount: number, fee: number, time: string) =>
    readCsv(
      [
        wallet.split("\n")[0],
        `Exchange,Current,2025-05-01 ${time},,Exchanged to EUR,${amount},${fee},${currency},COMPLETED,0`,
      ].join("\n"),
    );
  const a = exchange("CHF", -1000, 0, "12:11:20");
  const b = exchange("EUR", 1010, 3, "12:11:20");
  const c = exchange("EUR", 1010, 3, "12:12:20");
  assert.equal(ledger([a, c]).pairs.length, 0);
  const book = ledger([a, b], [], { EUR: { "2025-04-30": 0.955 } });
  assert.equal(book.pairs.length, 1);
  assert.equal(report(book, "2025").spent, 287);
  assert.equal(report(ledger([a, b]), "2025").missing, 1);
});

await test("identical charges are retained, manual decisions survive replays, an unlink keeps both sides visible", () => {
  const file = readCsv(card + "\n" + card.split("\n")[3]);
  const before = ledger([file, chf]);
  assert.equal(before.rows.length, 7);
  const pair = before.pairs[0];
  const blocked: Change = { type: "unpair", id: pair[0].id };
  const one = before.rows.find((r) => r.description === "Market")!;
  const change: Change = { type: "label", id: one.id, category: "Groceries", flow: "expense" };
  const replay = ledger([chf, file, cc, chf, file], [blocked, change]);
  assert.equal(replay.pairs.length, 0);
  assert.equal(replay.rows.length, 7);
  assert.equal(receipts(replay, { category: "Groceries" }).length, 1);
  assert.equal(report(replay, "2025").spent, 98400);
  assert.equal(ledger([chf, file], [{ type: "pair", id: pair[0].id, other: pair[1].id }]).pairs.length, 1);
});

await test("category totals equal their underlying rows for every month and year, with gaps and archived labels", () => {
  const book = ledger(
    [checking, cc, chf],
    [
      { type: "rule", id: "market", contains: "market", category: "Groceries", flow: "expense" },
      { type: "category", id: "Groceries", parent: "Food" },
      { type: "rule", id: "coffee", contains: "coffee", category: "Dining", flow: "expense" },
      { type: "category", id: "Dining", parent: "Food" },
    ],
  );
  for (const period of ["2025", "2025-04", "2025-05", "2025-06"]) {
    const result = report(book, period);
    assert.equal(
      result.categories.reduce((n, c) => n + c.cents, 0),
      result.spent,
    );
    for (const category of result.categories) {
      const rows = receipts(book, { period, scope: "expense", group: category.name });
      assert.equal(
        rows.reduce((n, r) => n - r.chf!, 0),
        category.cents,
      );
    }
  }
  assert.equal(report(book, "2025-06").available, false);
  assert.equal(report(book, "2025").categories.find((c) => c.name === "Food")?.cents, 100800);
});

await test("pockets and migrations pair inside a wallet, household members’ identical charges stay separate", () => {
  const transfers = readCsv(
    [
      wallet.split("\n")[0],
      "Transfer,Savings,2025-05-01 11:00:00,,Pocket Withdrawal,-20,0,EUR,COMPLETED,30",
      "Transfer,Current,2025-05-01 11:00:00,,Pocket Withdrawal,20,0,EUR,COMPLETED,27",
      "Transfer,Current,2025-05-02 10:00:00,,Balance migration to another region,-27,0,EUR,COMPLETED,0",
      "Transfer,Current,2025-05-02 10:00:00,,Balance migration to another region,27,0,EUR,COMPLETED,27",
    ].join("\n"),
  );
  assert.equal(ledger([transfers]).pairs.length, 2);
  const same = ledger([cc, { ...cc, holder: "Robin" }, { ...chf, holder: "Kim" }]);
  assert.equal(same.rows.length, 9);
  assert.equal(same.pairs.length, 0);
  assert.equal(
    ledger([
      { ...cc, holder: "Robin" },
      { ...chf, holder: "Robin" },
    ]).pairs.length,
    1,
  );
});

await test("one missing funding source replaces a queue of repeated deposits and drills into the exact rows", () => {
  const data = ledger([
    { ...chf, entries: Array.from({ length: 143 }, (_, i) => ({ ...chf.entries[0], reference: "topup" + i })) },
    checking,
  ]);
  const groups = missingSources(data, "2025");
  const deposits = groups.find((g) => g.row.movement === "top-up")!;
  assert.equal(deposits.count, 143);
  assert.equal(deposits.cents, 14300000);
  assert.equal(receipts(data, { period: "2025", gap: deposits.id }).length, 143);
  assert.equal(
    groups.reduce((n, g) => n + g.count, 0),
    report(data, "2025").unmatched,
  );
});

await test("a reporting start hides older activity without breaking source records, edits or transfer evidence", () => {
  const input = [checking, cc, chf];
  const all = ledger(input);
  const before = all.rows.find((r) => r.date < "2025-05" && !r.movement)!;
  const edit: Change = { type: "label", id: before.id, category: "Drinks", flow: "expense" };
  const fromMay = ledger(input, [edit, { type: "reporting", id: "start", from: "2025-05-01" }]);
  assert.equal(report(fromMay, "2025").spent, report(all, "2025-05").spent);
  assert.equal(report(fromMay, "2025-04").available, false);
  assert.equal(
    receipts(fromMay, {}).some((r) => r.date < "2025-05"),
    false,
  );
  assert.equal(receipts(fromMay, { document: "0" }).length, 2);
  assert.equal(fromMay.byId.get(before.id)?.category, "Drinks");
  assert.equal(fromMay.pairs.length, 1);
  const across = ledger(input, [edit, { type: "reporting", id: "start", from: "2025-04-01" }]);
  assert.equal(across.pairs.length, all.pairs.length);
  assert.equal(ledger(input, [edit]).rows.length, all.rows.length);
});

await test("a January spillover does not displace the most recent full year on first open", () => {
  const entries = ["2025-01", "2024-01", "2024-02", "2025-02", "2026-01"].map((m) => ({
    ...checking.entries[0],
    date: m + "-01",
  }));
  assert.equal(preferredYear(ledger([{ ...checking, entries }])), "2025");
});

await test("only an exact, full account-holder name identifies a self transfer, never the amount alone", () => {
  const entries = readCsv(
    [
      "Date,Description,Account,Amount,Currency,Merchant",
      "2025-06-17,Bank payment,Checking,-46010,CHF,Ada Lovelace",
      "2025-06-17,Bank payment to a shop,Checking,-46010,CHF,Ada Lovelace AG",
    ].join("\n"),
  );
  const verified = ledger([{ ...entries, ownerName: "Lovelace Ada" }]);
  assert.equal(report(verified, "2025").spent, 4601000);
  assert.equal(receipts(verified, { scope: "unmatched" }).length, 1);
  assert.equal(report(ledger([entries]), "2025").spent, 9202000);
});

await test("a category with the same name as its group drills into only its own purchases", () => {
  const grouped = ledger(
    [checking, cc, chf],
    [
      { type: "rule", id: "market", contains: "market", category: "Groceries", flow: "expense" },
      { type: "category", id: "Groceries", parent: "Food" },
      { type: "rule", id: "coffee", contains: "coffee", category: "Food", flow: "expense" },
    ],
  );
  assert.equal(receipts(grouped, { group: "Food" }).length, 3);
  assert.equal(receipts(grouped, { category: "Food" }).length, 1);
  assert.equal(receipts(grouped, { group: "Food", category: "Groceries" }).length, 2);
  for (const g of report(grouped, "2025").categories) {
    for (const [category, value] of g.children) {
      const rows = receipts(grouped, { scope: "expense", period: "2025", group: g.name, category });
      assert.equal(
        rows.reduce((sum, row) => sum - row.chf!, 0),
        value,
      );
    }
  }
  assert.equal(receipts(grouped, { scope: "purchases" }).length, 3);
  assert.equal(receipts(grouped, { scope: "refunds" }).length, 1);
});

await test("Revolut PDF and CSV overlap uses settlement evidence and retains repeated balance cycles", () => {
  const header = wallet.split("\n")[0];
  const morning = [
    "Deposit,Current,2025-04-24 10:10:00,,Apple Pay deposit by *0010,150,0,CHF,COMPLETED,150",
    "Exchange,Current,2025-04-24 10:12:00,,Exchanged to EUR,-150,0,CHF,COMPLETED,0",
  ];
  const evening = morning.map((row) => row.replace(" 10:", " 19:"));
  const shop = "Card Payment,Current,2025-04-24 22:00:00,2025-04-25 01:00:00,Market,-12,0,CHF,COMPLETED,-12";
  const csv = readCsv([header, ...morning, ...evening, shop].join("\n"));
  const split = [morning, evening].map((rows) => readCsv([header, ...rows].join("\n")));
  const pdf = [
    "CHF Statement",
    "Revolut Bank",
    "Balance summary",
    "Total 0.00 CHF 312.00 CHF 300.00 CHF -12.00 CHF",
    "Account transactions from April 24, 2025 to April 25, 2025",
    ...Array<string>(2).fill(
      "Apr 24, 2025 Apple Pay deposit by *0010 150.00 CHF 150.00 CHF\nApr 24, 2025 Exchanged to EUR 150.00 CHF 0.00 CHF",
    ),
    "Apr 25, 2025 Old merchant name 12.00 CHF -12.00 CHF",
    "Reverted from April 24, 2025 to April 25, 2025",
    "Apr 25, 2025 Market 12.00 CHF",
  ].join("\n");
  const printed = readPdf(pdf);
  assert.equal(printed.skipped, 1);
  assert.equal(ledger(split).rows.length, 4);
  for (const files of [
    [csv],
    [printed],
    [printed, csv],
    [csv, printed],
    [...split, printed, csv],
    [printed, ...split],
  ]) {
    const data = ledger(files);
    assert.equal(data.rows.length, 5);
    assert.equal(data.rows.filter((r) => r.movement === "top-up").length, 2);
    assert.equal(report(data, "2025").spent, 1200);
    if (files.includes(csv)) {
      assert.equal(receipts(data, { period: "2025-04-24" }).length, 5);
      assert.equal(receipts(data, { q: "Market" }).length, 1);
    }
  }
  assert.throws(() => readPdf(pdf.replace("312.00", "312.01")));
  assert.throws(() => readPdf(pdf.replace("150.00 CHF 150.00", "150.00 CHF 140.00")));
});

await test("buying an asset leaves its fees in spending and the purchase visible separately", () => {
  const source = readCsv(
    "Date,Description,Account,Amount,Currency,Type\n2025-06-01,Property,Main,-1000,CHF,Asset\n2025-06-01,Transfer fees,Main,-5,CHF,Expense",
  );
  const data = ledger([source, source]);
  const total = report(data, "2025");
  assert.equal(total.spent, 500);
  assert.equal(total.assets, 100000);
  assert.equal(total.unmatched, 0);
  assert.equal(receipts(data, { scope: "asset" }).length, 1);
  assert.equal(receipts(data, { scope: "net" }).length, 1);
  assert.equal(total.income, 0);
});

await test("funding coverage counts each side in its own account and opens exactly those receipts", () => {
  const extra = {
    ...chf,
    entries: [...chf.entries, { ...chf.entries[0], date: "2025-08-01", time: "09:30:00", cents: 30000 }],
  };
  const book = ledger([checking, cc, extra]);
  const coverage = transferCoverage(book, "2025");
  assert.equal(coverage.length, 3);
  assert.deepEqual(coverage.map((g) => g.matched).sort(), [1, 1, 1]);
  assert.deepEqual(coverage.map((g) => g.total).sort(), [1, 1, 2]);
  for (const group of coverage) {
    const rows = receipts(book, {
      scope: "transfer",
      period: "2025",
      route: group.route,
      currency: group.currency,
    });
    assert.equal(group.total, rows.length);
    assert.equal(
      group.cents,
      rows.reduce((n, r) => n + Math.abs(r.cents), 0),
    );
    assert.equal(group.matched, rows.filter((r) => r.pair).length);
    const unpaired = receipts(book, {
      scope: "unmatched",
      period: "2025",
      route: group.route,
      currency: group.currency,
    });
    assert.equal(group.total - group.matched, unpaired.length);
    assert.equal(
      group.cents - group.matchedCents,
      unpaired.reduce((n, r) => n + Math.abs(r.cents), 0),
    );
  }
  assert.equal(report(book, "2025").spent, 100000);
  assert.equal(transferCoverage(book, "2025-08")[0].matched, 0);
});

await test("ABS keeps the printed payee across clipped or reversed spreadsheet names without guessing by amount", () => {
  const business = "Example Mutual Insurance Company AG";
  const pdf = readPdf(
    [
      "Alternative Bank Schweiz",
      "Konto 1234.56.7890 / CHF",
      "Buchungstext",
      "Anfangssaldo per 31.12.2025 CHF 100.00",
      "01.01.2026 Quinn Avery, Basel CHF 50.00 150.00",
      "02.01.2026 " + business + ", Bern CHF -30.00 120.00",
      "Schlusssaldo per 02.01.2026 CHF 120.00",
    ].join("\n"),
  );
  const sheet = readCsv(
    [
      "Buchungsdatum,IBAN,Buchungstext,Gutschrift,Belastung",
      "01.01.2026,CH000007890,Gutschrift Avery Quinn,50,",
      '02.01.2026,CH000007890,"Belast. E-Banking ' + business.slice(0, -1) + "\n" + business + '",,-30',
      "02.01.2026,CH000007890,Belast. E-Banking Other Company,,-30",
    ].join("\n"),
  );
  const clipped = readCsv(
    [
      "Buchungsdatum,IBAN,Buchungstext,Gutschrift,Belastung",
      "02.01.2026,CH000007890,Belast. E-Banking " + business.slice(0, -1) + ",,-30",
    ].join("\n"),
  );
  assert.equal(documentId({ ...sheet, entries: [sheet.entries[1]] }), documentId(clipped));
  const withBalance = { ...sheet, balance: { date: "2026-01-02", opening: 10000, cents: 9000 } };
  const old = ledger([pdf]);
  for (const files of [
    [sheet, pdf],
    [pdf, sheet],
    [withBalance, pdf],
    [pdf, withBalance],
  ]) {
    const result = ledger(files);
    assert.equal(result.rows.length, 3);
    assert.ok(old.rows.every((r) => result.byId.get(r.id)?.sources.length === 2));
  }
  assert.equal(ledger([sheet, { ...pdf, holder: "Alex" }]).rows.length, 5);
  assert.equal(
    ledger([
      pdf,
      { ...sheet, entries: sheet.entries.slice(0, 1).map((r) => ({ ...r, merchant: "Avery Other" })) },
    ]).rows.length,
    3,
  );
});

await test("NBG matches a receipt with split fees only on independent transfer evidence", () => {
  const receipt = readPdf(
    [
      "ΜΕΤΑΦΟΡΑ ΣΕ ΤΡΑΠΕΖΑ ΕΣΩΤΕΡΙΚΟΥ",
      "Αριθμός συναλλαγής: ABC12345",
      "Λογαριασμός χρέωσης: GR0000000000000000000000012",
      "Όνομα Δικαιούχου: Example Shop",
      "Ποσό: 100,00 €",
      "Σύνολο εξόδων: 3,00 €",
      "Συνολική χρέωση: 103,00 €",
      "Χρονοσφραγίδα Συναλλαγής: 12/03/2026 10:00:03",
    ].join("\n"),
  );
  const sheet = (payee: string) =>
    accountStatement(
      [
        [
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
        ],
        ["12/03/2026", "10:00", "1", "EUR", "Χ", "WIRE", "Fee A", "97", "90020 ΠΡΟΜΗΘΕΙΕΣ ΕΝΤΟΛΩΝ", ""],
        ["12/03/2026", "10:00", "2", "EUR", "Χ", "WIRE", "Fee B", "98", "90020 ΠΡΟΜΗΘΕΙΕΣ ΕΝΤΟΛΩΝ", ""],
        ["12/03/2026", "10:00", "100", "EUR", "Χ", "WIRE", "Payment", "100", "90003 GPP", payee],
      ],
      [
        ["Αριθμός Λογαριασμού", "12345670012"],
        ["Νόμισμα Λογαριασμού", "EUR"],
      ],
    );
  const exportFile = sheet("Example Shop");
  const id = ledger([receipt]).rows.find((r) => r.cents === -10000)!.id;
  const edits: Change[] = [{ type: "label", id, flow: "asset", category: "House" }];
  for (const order of [
    [receipt, exportFile],
    [exportFile, receipt],
    [receipt, exportFile, exportFile],
  ]) {
    const combined = ledger(order, edits);
    assert.equal(combined.rows.length, 2);
    assert.equal(combined.byId.get(id)?.category, "House");
    assert.equal(combined.rows.find((r) => r.flow === "expense")?.cents, -300);
    assert.ok(combined.rows.every((r) => r.sources.length === order.length));
  }
  assert.equal(ledger([receipt, sheet("Other shop")]).rows.length, 4);
  assert.equal(ledger([receipt, { ...exportFile, holder: "Other" }]).rows.length, 4);
});

await test("an old category fills a blank without changing money or taking precedence over new rules", () => {
  const blank = { ...checking, entries: [{ ...checking.entries[1], category: "Uncategorised" }] };
  const before = ledger([blank]);
  const suggestion: Change = {
    type: "label",
    id: before.rows[0].id,
    flow: "expense",
    category: "Coffee",
    suggested: true,
  };
  const initial = ledger([blank], [suggestion]);
  assert.equal(receipts(initial, { scope: "suggested" }).length, 1);
  assert.equal(report(initial, "2025").spent, report(before, "2025").spent);
  const rule: Change = { type: "rule", id: "coffee", contains: "coffee", category: "Dining", flow: "expense" };
  const after = ledger([blank], [suggestion, rule]);
  assert.equal(after.rows[0].category, "Dining");
  assert.equal(receipts(after, { scope: "suggested" }).length, 0);
  assert.equal(ledger([blank], [{ ...suggestion, suggested: false }, rule]).rows[0].category, "Coffee");
});

await test("separate cards can make identical purchases and the PDF and CSV still count each one once", () => {
  const one = (digits: string, n = 1) =>
    readCsv(
      [
        card.split("\n")[0],
        ...Array<string>(n).fill("01.05.2025,Migros,Migros,**** " + digits + ",CHF,300.00,Debit,Posted"),
      ].join("\n"),
    );
  const pdf = readPdf(
    [
      "Swisscard",
      "Statement date 10.05.2025",
      "Previous balance Your payments Charges Closing balance",
      "CHF 0.00 CHF 0.00 CHF 900.00 CHF 900.00",
      "1234 00XXXX X1111 One",
      "01.05.2025 Migros 300.00",
      "1234 00XX XXXX 2222 Two",
      "01.05.2025 Migros 300.00",
      "01.05.2025 Migros 300.00",
    ].join("\n"),
  );
  for (const docs of [[one("1111"), one("2222", 2)], [pdf, one("2222", 2), one("1111")], [pdf]]) {
    const result = ledger(docs);
    assert.equal(result.rows.length, 3);
    assert.equal(new Set(result.rows.map((r) => r.product)).size, 2);
    assert.equal(report(result, "2025").spent, 90000);
  }
});

await test("adding an earlier cycle never moves an edit and a partial CSV matches the right PDF descriptions", () => {
  const header = wallet.split("\n")[0];
  const events = [
    "Deposit,Current,2025-09-10 08:00:00,,Top up by *1111,100,0,CHF,COMPLETED,100",
    "Transfer,Current,2025-09-10 08:10:00,,To Savings,-100,0,CHF,COMPLETED,0",
    "Deposit,Current,2025-09-10 14:00:00,,Top up by *1111,100,0,CHF,COMPLETED,100",
    "Card Payment,Current,2025-09-10 14:10:00,,Amazon,-100,0,CHF,COMPLETED,0",
  ];
  const partial = readCsv([header, ...events.slice(-2)].join("\n"));
  const full = readCsv([header, ...events].join("\n"));
  const pdf = readPdf(
    [
      "CHF Statement",
      "Revolut Bank",
      "Balance summary",
      "Total 0.00 CHF 200.00 CHF 200.00 CHF 0.00 CHF",
      "Account transactions from September 1, 2025 to September 30, 2025",
      "Sep 10, 2025 Top up by *1111 100.00 CHF 100.00 CHF",
      "Sep 10, 2025 To Savings 100.00 CHF 0.00 CHF",
      "Sep 10, 2025 Top up by *1111 100.00 CHF 100.00 CHF",
      "Sep 10, 2025 Amazon 100.00 CHF 0.00 CHF",
    ].join("\n"),
  );
  const id = receipts(ledger([partial]), { q: "Amazon" })[0].id;
  for (const files of [
    [full, partial],
    [partial, full],
    [pdf, partial],
    [full, pdf, partial],
  ]) {
    const a = ledger(files);
    assert.equal(a.rows.length, 4);
    assert.equal(report(a, "2025").spent, 10000);
    assert.equal(receipts(a, { q: "Amazon" }).length, 1);
    assert.equal(a.byId.get(id)?.description, "Amazon");
    const b = ledger(files, [{ type: "exclude", id, reason: "ignore" }]);
    assert.equal(report(b, "2025").spent, 0);
    assert.equal(receipts(b, { scope: "ignored" })[0].description, "Amazon");
  }
});

await test("explicit CSV types beat issuer names, a missing optional reference cannot double a payment", () => {
  const text =
    "Date,Description,Account,Amount,Currency,Type,Category,Reference\n" +
    "2025-01-01,Swisscard annual service fee,Bank,-90,CHF,Expense,Fees,first\n" +
    "2025-01-02,Interactive Brokers dividend,Bank,300,CHF,Income,Dividends,second";
  const source = readCsv(text);
  const summary = report(ledger([source, readCsv(text.replace(",first", ",").replace(",second", ","))]), "2025");
  assert.equal(summary.spent, 9000);
  assert.equal(summary.income, 30000);
  assert.equal(summary.unmatched, 0);
  assert.equal(ledger([source, readCsv(text.replace("first", "third"))]).rows.length, 3);
});

await test("the most recent running balance wins even when both arithmetic directions work", () => {
  const header = "Date,Description,Account,Amount,Currency,Balance";
  const data = ["2025-01-31,Salary,Bank,5000,CHF,10000", "2025-01-01,Rent,Bank,-5000,CHF,5000"];
  for (const rows of [data, data.slice().reverse()])
    assert.deepEqual(readCsv([header, ...rows].join("\n")).balance, { date: "2025-01-31", cents: 1000000 });
  const walletRows = [
    "Deposit,Current,2025-01-31 09:00:00,2025-01-31 09:01:00,Apple Pay deposit by *1234,100,0,CHF,COMPLETED,100",
    "Card Payment,Current,2025-01-30 20:00:00,2025-01-31 09:15:00,Shop,-100,0,CHF,COMPLETED,0",
  ];
  for (const rows of [walletRows, walletRows.toReversed()]) {
    const closing = readCsv([wallet.split("\n")[0], ...rows].join("\n")).balance;
    assert.equal(closing?.date, "2025-01-31");
    assert.equal(closing?.cents, 0);
  }
});

await test("a bank load via Revolut Bank pairs both ways and never absorbs a fee or a refund", () => {
  const checking = readCsv(
    "Date,Description,Account,Amount,Currency\n2025-01-10,Revolut Bank UAB,Main,-500,CHF\n2025-01-10,Revolut Bank fee,Main,-5,CHF",
  );
  const account = readCsv(
    [
      wallet.split("\n")[0],
      "Transfer,Current,2025-01-10 15:00:00,,From Avery Sample,500,0,CHF,COMPLETED,500",
      "Card Payment,Current,2025-01-11 15:00:00,,Hotel,-500,0,CHF,COMPLETED,0",
    ].join("\n"),
  );
  const all = ledger([checking, account]);
  assert.equal(all.pairs.length, 1);
  assert.equal(report(all, "2025").spent, 50500);
  assert.equal(report(all, "2025").income, 0);
});

await test("wallet transfers with explicit salary and rent text count, other people can be classified with a rule", () => {
  const source = readCsv(
    [
      wallet.split("\n")[0],
      "Transfer,Current,2025-01-01 15:00:00,,From ABC Salary,5300,0,CHF,COMPLETED,5300",
      "Transfer,Current,2025-01-02 15:00:00,,To Real Estate - Rent,-1800,0,CHF,COMPLETED,3500",
      "Transfer,Current,2025-01-03 15:00:00,,From Cooper,950,0,CHF,COMPLETED,4450",
    ].join("\n"),
  );
  const summary = report(ledger([source]), "2025");
  assert.equal(summary.income, 530000);
  assert.equal(summary.spent, 180000);
  assert.equal(summary.unmatched, 1);
  assert.equal(receipts(ledger([source]), { scope: "review", q: "Cooper" }).length, 1);
  const applied = ledger(
    [source],
    [{ type: "rule", id: "tenant", contains: "From Cooper", flow: "income", category: "Rental income" }],
  );
  assert.equal(report(applied, "2025").income, 625000);
});

await test("named transfers between banks count once per side and unrelated equal purchases remain spending", () => {
  const file = (name: string, description: string, cents: number, type = "") =>
    readCsv(
      "Date,Description,Account,Amount,Currency,Type\n2025-12-03," +
        description +
        "," +
        name +
        "," +
        cents +
        ",CHF," +
        type,
    );
  const debit = file("Everyday", "Transfer to Savings", -500);
  const credit = file("Savings", "Transfer from Everyday", 500);
  const book = ledger([credit, debit, file("Everyday", "Home store", -500), file("Savings", "Payroll", 500)]);
  assert.equal(book.pairs.length, 1);
  assert.equal(report(book, "2025").spent, 50000);
  assert.equal(report(book, "2025").income, 50000);
  assert.equal(ledger([credit, file("Everyday", "Transfer to Savings", -500, "Expense")]).pairs.length, 0);
  assert.equal(ledger([credit, file("Different bank", "Transfer to Savings", -500)]).pairs.length, 0);
  assert.equal(
    ledger([file("Everyday", "Move", -500, "Transfer"), file("Savings", "Move", 500, "Transfer")]).pairs.length,
    1,
  );
});

await test("an excluded pocket entry cannot be silently paired when the missing side arrives", () => {
  const incoming = { ...chf, entries: [{ ...chf.entries[0], product: "Savings", movement: "internal" as const }] };
  const outgoing = {
    ...chf,
    entries: [{ ...incoming.entries[0], product: "Current", cents: -incoming.entries[0].cents }],
  };
  const id = ledger([incoming]).rows[0].id;
  const result = ledger([incoming, outgoing], [{ type: "exclude", id, reason: "ignore" }]);
  assert.equal(result.pairs.length, 0);
  assert.equal(report(result, "2025").unmatched, 1);
});

await test("unpaired wallet transfers can be reviewed by recipient without reclassifying a transfer fee", () => {
  const file = readCsv(
    [
      wallet.split("\n")[0],
      "Transfer,Current,2025-05-01 11:22:00,,Transfer to Noel,-50,2,CHF,COMPLETED,148",
      "Transfer,Current,2025-05-01 11:23:00,,Transfer to Lei,-20,0,CHF,COMPLETED,128",
      "Transfer,Current,2025-05-03 11:23:00,,Transfer to Noel,-40,0,CHF,COMPLETED,88",
    ].join("\n"),
  );
  const first = ledger([file]);
  const groups = missingSources(first, "2025");
  assert.deepEqual(
    groups.map((g) => g.count),
    [2, 1],
  );
  assert.deepEqual(
    receipts(first, { gap: groups[0].id }).map((r) => r.cents),
    [-4000, -5000],
  );
  const decision = {
    type: "rule",
    id: "noel",
    contains: "Transfer to Noel",
    category: "Other transfers",
    flow: "transfer",
  } as const;
  const confirmed = ledger([file], [decision]);
  assert.equal(report(confirmed, "2025").spent, 200);
  assert.equal(receipts(confirmed, { scope: "review" }).length, 1);
  assert.equal(receipts(confirmed, { scope: "unmatched" }).length, 3);
  const classified = ledger([file], [{ ...decision, category: "Rent", flow: "expense" }]);
  assert.equal(report(classified, "2025").spent, 9200);
  assert.equal(receipts(classified, { category: "Rent" }).length, 2);
  assert.equal(receipts(classified, { category: "Fees & interest" }).length, 1);
});

await test("a wallet balance check accounts for each settled entry once, and needs evidence for both endpoints", () => {
  const file = readCsv(
    [
      wallet.split("\n")[0],
      "Deposit,Current,2025-01-02 09:00:00,,Top up,500,0,CHF,COMPLETED,550",
      "Exchange,Current,2025-01-02 10:00:00,,Exchanged to EUR,-100,2,CHF,COMPLETED,448",
      "Transfer,Current,2025-02-02 10:00:00,,To Jo,-120,1,CHF,COMPLETED,327",
      "Card Payment,Current,2025-02-03 11:00:00,,Lunch,-25,0,CHF,COMPLETED,302",
      "Card Refund,Current,2025-02-04 11:00:00,,Lunch,5,0,CHF,COMPLETED,307",
    ].join("\n"),
  );
  const documentsForWallet = documents([file, file]);
  const view = ledger([file, file]);
  const [all] = walletSpending(view, "2025", documentsForWallet);
  assert.equal(all.cents, 2300);
  assert.equal(all.opening, 5000);
  assert.equal(all.closing, 30700);
  assert.equal(all.change, 25700);
  const linked = all.lines.flatMap((l) => receipts(view, l.filter));
  assert.equal(linked.length, 7);
  assert.equal(new Set(linked.map((r) => r.id)).size, linked.length);
  assert.equal(walletSpending(view, "2025-01", documentsForWallet)[0].closing, undefined);
  const exclude = ledger([file], [{ type: "exclude", id: view.rows[0].id, reason: "ignore" }]);
  assert.equal(walletSpending(exclude, "2025", documentsForWallet)[0].closing, undefined);
});

await test("a year of monthly wallet statements carries idle pockets and catches offsetting gaps", () => {
  const month = (n: number, left: number, pocket = false) =>
    readCsv(
      [
        wallet.split("\n")[0],
        `Card Payment,Current,2025-0${n}-04 11:00:00,,Grocer,-10,0,CHF,COMPLETED,${left}`,
        ...(pocket
          ? [`Transfer,Savings,2025-0${n}-05 09:00:00,,To Pocket,5,0,CHF,COMPLETED,${n === 1 ? 25 : 30}`]
          : []),
      ].join("\n"),
    );
  const check = (...sources: Statement[]) => walletSpending(ledger(sources), "2025", documents(sources))[0];
  const jan = month(1, 90, true);
  const feb = month(2, 80);
  const mar = month(3, 70, true);
  const full = check(mar, feb, jan, feb);
  assert.equal(full.opening, 12000);
  assert.equal(full.closing, 10000);
  assert.equal(full.change, -2000);
  assert.equal(full.conflict, false);
  const wrong = check(jan, month(2, 81), mar);
  assert.equal(wrong.change, full.change);
  assert.equal(wrong.opening, full.opening);
  assert.equal(wrong.closing, full.closing);
  assert.equal(wrong.conflict, true);
  assert.equal(wrong.gapAfter, "2025-01-04");
  assert.deepEqual(full.gaps, []);
  assert.equal(check(jan, mar).conflict, true);
  const unchanged = check(jan, month(3, 80, true));
  assert.equal(unchanged.conflict, false);
  assert.deepEqual(unchanged.gaps, ["2025-02"]);
  const quarter = {
    ...jan,
    entries: [...jan.entries, ...feb.entries, ...mar.entries],
    balance: { date: "2025-03-05", opening: 12000, cents: 10000 },
  };
  assert.equal(check(jan, quarter, feb, mar).closing, full.closing);
});
