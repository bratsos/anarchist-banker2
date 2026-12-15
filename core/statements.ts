import { parse } from "csv-parse/browser/esm/sync";
import { dateKey, runningBalance, toCents, type BalanceRow } from "./money.ts";
import { bankFields, statement } from "./model.ts";
import type { Flow, Movement, PdfRow, Posting, Statement, Snapshot } from "./model.ts";
import { revolutPdf, walletMovement, walletReference, type WalletLine } from "./revolut.ts";
import { loanNotice, transferReceipt } from "./nbg.ts";
import { brokerCsv, brokerPdf, degiroPdf } from "./broker.ts";

const empty = "Uncategorised";
const fees = "Fees & interest";
const clean = (s: string) => s.trim().replace(/\s+/g, " ");
const moves = {
  payment: "Card payments",
  "top-up": "Wallet top-ups",
  exchange: "Currency exchange",
  internal: "Internal moves",
  funding: "Broker transfers",
  transfer: "Other transfers",
};
const labels: [RegExp, string][] = [
  [/\b(tesla|electric vehicle charging|ev charging|electra charging|ionity)\b/i, "EV Charging"],
  [
    /\b(hetzner|google cloud|google workspace|gcp|railway\.app|railway|cloudflare|vercel|openrouter|godaddy)\b/i,
    "Side projects",
  ],
  [
    /\b(netflix|spotify|audible|patreon|apple\.com\/bill|subscription|disney\+|youtube premium)\b/i,
    "Subscriptions & Media",
  ],
  [/\b(uber eats|just eat|wolt|deliveroo|starbucks|coffee|catering|pizzeria|bakery)\b/i, "Dining"],
  [/\b(legal|rechtsanwalt|lawyers?|advisory)\b/i, "Legal & professional"],
  [/\b(sva|sozialversicherungsanstalt|ahv)\b/i, "Social insurance"],
  [/\b(finanzdepartement|stadtpolizei|steueramt|serafe|generalkonsulat)\b/i, "Government & taxes"],
  [/\b(supermarkets?|grocer(?:y|ies)|lebensmittel|migros|coop|aldi|lidl|coles)\b/i, "Groceries"],
  [/\b(restaurant|café|cafe|food and drink|takeaway)\b/i, "Dining"],
  [/(?:\b(?:insurance|assurances?|krankenkasse|rechtsschutz|atupri|sanitas)\b|versicherung)/i, "Insurance"],
  [/\b(rent|miete|mietzins|apartment rental)\b/i, "Rent"],
  [/\b(hotel|flight|airlines|travel|booking\.com|airbnb|emirates|virgin australia|air lines)\b/i, "Travel"],
  [/\b(railways|public transit|transport|taxi|tram|train|uber|sbb|oasa|odos)\b/i, "Transport"],
  [/(?:\b(?:fee[s]?|spesen|sollzinsen|interest|commission)\b|gebühr)/i, fees],
  [/\b(pharmac\w*|apotheke|hospital|medical|health)\b/i, "Health"],
  [/\b(shopping|retail|amazon|digitec|skroutz)\b/i, "Shopping"],
  [/\b(internet|telecom|electricity|salt\.ch)\b/i, "Utilities"],
];

export const expenseCategories = [...new Set(labels.map(([, name]) => name))];

function guessCategory(...words: (string | undefined)[]) {
  for (const word of words) {
    const category = word && labels.find(([pattern]) => pattern.test(word))?.[1];
    if (category) return category;
  }
  return undefined;
}

function evidence(text: string, kind: Statement["kind"], amount: number): Movement | undefined {
  if (/\b(?:fees?|dividends?|commission|refund|interest|gebühr|spesen)\b/i.test(text)) return;
  if (kind === "bank" && (amount < 0 ? /^transfer to .+/i : /^transfer from .+/i).test(text)) return "transfer";
  if (kind === "bank" && /^Revolut Bank(?: UAB)?(?:,|$)/i.test(text)) return "transfer";
  if (
    kind === "card" &&
    amount > 0 &&
    /^(ihre zahlung|your payment|payment received|payment, received|zahlung erhalten|card payment received)\b/i.test(
      text,
    )
  )
    return "payment";
  if (
    kind === "bank" &&
    amount < 0 &&
    /\b(swisscard\b|cembra money bank\b|credit card payment|payment to (?:visa|amex|mastercard)|kreditkartenabrechnung|kreditkartenzahlung)\b/i.test(
      text,
    )
  )
    return "payment";
  if (
    (kind === "card" || kind === "bank") &&
    amount < 0 &&
    /\brevolut(?:\s*\*+\d{3,}|[ -]+(?:top[ -]?up|deposit|card load))\b/i.test(text)
  )
    return "top-up";
  if (kind === "bank" && /\b(interactive brokers|ibkr)\b/i.test(text)) return "funding";
  return undefined;
}

function entry(
  kind: Statement["kind"],
  date: string,
  text: string,
  cents: number,
  details: Partial<Posting> = {},
): Posting {
  const description = clean(text);
  if (!description) throw new Error("Missing description.");
  const movement = details.movement ?? (details.flow ? undefined : evidence(description, kind, cents));
  const income =
    cents > 0 && kind === "bank" && !/\b(refund|reversal|chargeback|rückerstattung)\b/i.test(description);
  const flow: Flow = movement ? "transfer" : (details.flow ?? (income ? "income" : "expense"));
  const category = movement
    ? moves[movement]
    : (details.category ??
      guessCategory(details.merchant, description) ??
      (flow === "income"
        ? /salary|rippling payments|payroll|lohn/i.test(description)
          ? "Salary"
          : "Other income"
        : empty));
  return { ...details, date: dateKey(date), description, cents, category, flow, movement };
}

function walletEntries({
  type,
  date,
  time,
  settled,
  net,
  fee,
  remaining,
  description,
  product,
  merchant,
}: WalletLine) {
  if (fee < 0) throw new Error("Negative fee.");
  const identified = walletMovement(type, description);
  const salary = identified === "transfer" && net > 0 && /\b(?:salary|payroll|lohn)\b/i.test(description);
  const rent = identified === "transfer" && /\b(?:rent|miete|mietzins)\b/i.test(description);
  const category = salary
    ? "Salary"
    : rent
      ? net > 0
        ? "Rental income"
        : "Rent"
      : ["fee", "charge"].includes(type)
        ? fees
        : type === "atm"
          ? "Cash withdrawals"
          : undefined;
  const flow = salary || rent ? (net > 0 ? "income" : "expense") : undefined;
  const movement = flow ? undefined : identified;
  const reference = walletReference(settled, net, remaining);
  // Separate transfer fees so excluding the transfer never hides a real expense.
  const separate = !!identified && fee > 0;
  const main = entry("wallet", date, description, separate ? net + fee : net, {
    time,
    movement,
    flow,
    product,
    category,
    merchant,
    reference,
  });
  if (!separate) return [main];
  return [
    main,
    entry("wallet", date, description + " · fee", -fee, {
      time,
      product,
      category: fees,
      merchant: "Revolut",
      reference: reference + "/fee",
    }),
  ];
}

function atRow<T>(n: number, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw new Error(`Row ${n} — ${error instanceof Error ? error.message : "Invalid value."}`, { cause: error });
  }
}

// Only an unknown layout can enter review. A recognised statement that fails
// its own checks must never be retried as a less specific bank table.
export class UnknownLayout extends Error {}
export const unsettled = new Set(["REVERTED", "PENDING", "DECLINED", "FAILED", "CANCELLED", "CANCELED"]);
export function bankHeading(text: string) {
  const lower = clean(text).toLowerCase();
  if (lower === "state") return "Status";
  if (lower === "running balance") return "Balance";
  return bankFields.find((h) => h.toLowerCase() === lower) ?? clean(text);
}

export function readTable(table: string[][]): Statement {
  const [header, ...rows] = table;
  if (!header || !rows.length) throw new Error("This file has no data rows.");
  let keys = header.map(clean);
  const has = (...fields: string[]) => fields.every((k) => keys.includes(k));
  if (has("Buchungsdatum", "IBAN", "Buchungstext", "Gutschrift", "Belastung")) return absTable(keys, rows);
  if (!has("Started Date", "Fee") && !has("Card number", "Debit/Credit")) keys = keys.map(bankHeading);
  const kind = has("Transaction date", "Card number", "Debit/Credit", "Status")
    ? "card"
    : has("Type", "Started Date", "Fee", "State", "Balance")
      ? "wallet"
      : has("Date", "Account")
        ? "bank"
        : null;
  if (!kind || !has("Currency", "Description", "Amount")) {
    throw new UnknownLayout("Unrecognised format. For a bank CSV use Date, Description, Account, Amount and Currency.");
  }
  const named = keys.filter(Boolean);
  if (new Set(named).size !== named.length) throw new Error("Column names must be unique.");
  const entries: Posting[] = [];
  let currency = "";
  let account = "";
  let skipped = 0;
  const balances = new Map<string, BalanceRow[]>();
  function record(product: string, date: string, remaining: string, amount: number, time = "") {
    const series = balances.get(product) ?? [];
    series.push({ date: dateKey(date), time, balance: toCents(remaining), amount });
    balances.set(product, series);
  }
  for (const [i, values] of rows.entries())
    atRow(i + 2, () => {
      if (values.length !== keys.length) throw new Error("Unexpected number of columns.");
      const r = Object.fromEntries(keys.map((key, j) => [key, values[j].trim()]));
      const settled = kind === "card" ? "POSTED" : "COMPLETED";
      const status = (kind === "wallet" ? r.State : (r.Status ?? settled)).toUpperCase();
      if (unsettled.has(status)) {
        skipped++;
        return;
      }
      if (status !== settled && !(kind === "bank" && status === "POSTED")) throw new Error("Unknown status.");
      currency ||= r.Currency.toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency) || r.Currency.toUpperCase() !== currency)
        throw new Error("Use one currency per statement.");
      const name = kind === "card" ? "Swisscard" : kind === "wallet" ? "Revolut " + currency : r.Account;
      account ||= name;
      if (!name || account !== name) throw new Error("Use one named account per statement.");
      const text = r.Description;
      const amount = toCents(r.Amount);
      const person = r.Merchant || undefined;
      if (kind === "card") {
        const direction = r["Debit/Credit"].toLowerCase();
        if (!["credit", "debit"].includes(direction)) throw new Error("Expected Debit or Credit.");
        const charge = entry(
          kind,
          r["Transaction date"],
          text,
          Math.abs(amount) * (direction === "credit" ? 1 : -1),
          {
            product: cardLabel(r["Card number"], text),
            merchant: person,
            category: guessCategory(person, text, r["Registered Category"], r["Merchant Category"]),
          },
        );
        const foreign = r["Foreign Currency"]?.toUpperCase();
        if (charge.movement === "top-up" && foreign && foreign !== currency) {
          charge.originalAmount = {
            currency: foreign,
            cents: Math.abs(toCents(r["Amount in foreign currency"] ?? "")),
          };
        }
        entries.push(charge);
      } else if (kind === "wallet") {
        if (!r.Balance) throw new Error("Use a Revolut export with a running balance on each settled row.");
        const product = r.Product || "Current";
        const [date, time] = r["Started Date"].split(/[T ]/);
        const [posted, postedTime] = (r["Completed Date"] || r["Started Date"]).split(/[T ]/);
        const settled = dateKey(posted);
        const fee = toCents(r.Fee),
          net = amount - fee;
        entries.push(
          ...walletEntries({
            type: r.Type.toLowerCase(),
            date,
            time,
            settled,
            description: text,
            product,
            net,
            fee,
            remaining: toCents(r.Balance),
            merchant: person,
          }),
        );
        record(product, settled, r.Balance, net, postedTime);
      } else {
        const type = r.Type?.toLowerCase();
        if (type && !["income", "expense", "transfer", "asset"].includes(type))
          throw new Error("Unknown transaction type.");
        const flow = type === "income" || type === "expense" || type === "asset" ? type : undefined;
        const movement = type === "transfer" ? (evidence(text, kind, amount) ?? "transfer") : undefined;
        entries.push(
          entry(kind, r.Date, text, amount, {
            merchant: person,
            category: r.Category || undefined,
            flow,
            movement,
            reference: r.Reference || undefined,
          }),
        );
        if (r.Balance) record(account, r.Date, r.Balance, amount);
      }
    });
  if (!entries.length) throw new Error("No settled transactions.");
  let balance;
  if (balances.size) {
    if ([...balances.values()].reduce((sum, series) => sum + series.length, 0) !== rows.length - skipped)
      throw new Error(
        "Some settled rows lack balances. Check the export or remove the incomplete balance column.",
      );
    let date = "",
      cents = 0,
      opening = 0;
    const products: NonNullable<Snapshot["products"]> = [];
    for (const [product, series] of balances) {
      const last = runningBalance(series, product);
      opening += last.opening;
      cents += last.cents;
      if (last.date > date) date = last.date;
      if (kind === "wallet")
        products.push({ name: product, date: last.date, time: last.time || undefined, cents: last.cents });
    }
    products.sort((a, b) => a.name.localeCompare(b.name));
    balance = products.length ? { date, cents, opening, products } : { date, cents };
  }
  return statement.parse({ account, currency, kind, entries, skipped, balance });
}

export function csvRows(text: string) {
  const source = text.replace(/^\uFEFF/, "").trim();
  if (/^Kontoauszug bis:/i.test(source))
    throw new Error(
      "This ABS export groups multiple payments. Use the detailed ABS PDF to avoid double-counting them.",
    );
  const delimiter = source.split("\n", 1)[0].includes(";") ? ";" : ",";
  const config = { bom: true, skip_empty_lines: true, relax_column_count: true };
  let rows: string[][] = parse(source, { ...config, delimiter });
  // Spreadsheets can save a comma-separated statement as one column in a
  // semicolon-separated sheet. Only unpack the explicit IBKR section header.
  if (delimiter === ";" && rows[0]?.[0]?.startsWith("Statement,Header,")) {
    const inner = rows.map((r) => r.join(";").replace(/;+$/, "")).join("\n");
    rows = parse(inner, config);
  }
  return rows;
}

export function readCsv(text: string): Statement {
  return readCsvRows(csvRows(text));
}

export function readCsvRows(rows: string[][]): Statement {
  return brokerCsv(rows) ?? readTable(rows);
}

// A bill payment belongs to the whole account. Purchases on supplementary
// cards stay separate even when day, shop and amount coincide.
function cardLabel(card: string, text: string) {
  const suffix = card.match(/(\d{4})\s*$/)?.[1];
  return suffix && !/^YOUR PAYMENT\b/i.test(text) ? "Card …" + suffix : undefined;
}

function cardPdf(text: string): Statement {
  const date = text.match(/Statement date (\d\d\.\d\d\.\d{4})/)?.[1];
  const amounts = [...text.slice(text.indexOf("Previous balance")).matchAll(/CHF (-?[\d'’]+\.\d\d)/g)]
    .slice(0, 4)
    .map((m) => toCents(m[1]));
  if (!date || amounts.length !== 4) throw new Error("Missing Swisscard summary.");
  const [opening, paid, charges, closing] = amounts;
  const entries: Posting[] = [];
  let card = "";
  for (const line of text.split("\n")) {
    const header = line.match(/^\d{4} \d{2}[X*]{2,4} [X*]{1,4} ?(\d{4})\b/i);
    if (header) card = header[1];
    if (line.startsWith("Total transactions")) card = "";
    const payment = line.match(/^(\d\d\.\d\d\.\d{4}) (.+?) (-?[\d'’]+\.\d\d)$/);
    if (!payment) continue;
    const [, dt, description, amount] = payment;
    const cents = toCents(amount);
    entries.push(
      entry("card", dt, description, /^YOUR PAYMENT\b/i.test(description) ? Math.abs(cents) : -cents, {
        product: cardLabel(card, description),
      }),
    );
  }
  if (
    entries.length !== text.match(/^\d\d\.\d\d\.\d{4} /gm)?.length ||
    opening - paid + charges !== closing ||
    entries.reduce((n, r) => n + (r.movement === "payment" ? r.cents : 0), 0) !== paid ||
    entries.reduce((n, r) => n + r.cents, 0) !== paid - charges
  ) {
    throw new Error("Swisscard entries do not reconcile with the printed totals.");
  }
  return statement.parse({
    account: "Swisscard",
    currency: "CHF",
    kind: "card",
    entries,
    balance: { date: dateKey(date), cents: -closing },
  });
}

function bankPdf(text: string): Statement {
  const opening = text.match(/Anfangssaldo per \S+ CHF (-?[\d'’]+\.\d\d)/);
  const end = text.match(/Schlusssaldo per (\S+) CHF (-?[\d'’]+\.\d\d)/);
  const account = text
    .match(/Konto ([\d.-]+) \/ CHF/)?.[1]
    .replace(/\D/g, "")
    .slice(-4);
  if (!opening || !end || !account) throw new Error("Missing ABS account or balances.");
  let balance = toCents(opening[1]);
  const entries: Posting[] = [];
  const lines = text.split(/(?=^\d\d\.\d\d\.\d{4} )/m).slice(1);
  for (const block of lines) {
    const fields = block.match(/^(\d\d\.\d\d\.\d{4}) (.+?) ([A-Z]{3}) (-?[\d'’]+\.\d\d) (-?[\d'’]+\.\d\d)$/m);
    if (!fields) throw new Error("Cannot read an ABS transaction.");
    const [, dt, desc, currency, printed, remaining] = fields;
    const next = toCents(remaining);
    // The bank prints the converted CHF figure below a foreign payment.
    const chf = currency === "CHF" ? printed : block.match(/^CHF (-?[\d'’]+\.\d\d)$/m)?.[1];
    if (!chf || Math.abs(next - balance) !== Math.abs(toCents(chf)))
      throw new Error("An ABS payment does not match its running balance.");
    entries.push(absEntry(dt, desc, next - balance, block));
    balance = next;
  }
  if (!entries.length || balance !== toCents(end[2])) throw new Error("ABS closing balance mismatch.");
  return statement.parse({
    account: "ABS …" + account,
    ownerName: text.match(/^Inhaber\/in (.+)$/m)?.[1],
    currency: "CHF",
    kind: "bank",
    entries,
    balance: { date: dateKey(end[1]), cents: balance },
  });
}

export function readPdf(input: string | PdfRow[]): Statement {
  const layout = typeof input === "string" ? [] : input;
  const raw = typeof input === "string" ? input : layout.map((row) => row.map((s) => s.text).join(" ")).join("\n");
  const text = raw
    .split(/[\f\n]/)
    .map(clean)
    .filter(Boolean)
    .join("\n");
  const currency = text.match(/^([A-Z]{3}) Statement$/m)?.[1];
  const types = [
    text.includes("ΕΘΝΙΚΗ ΤΡΑΠΕΖΑ") && text.includes("ΣΤΕΓΑΣΤΙΚΟΥ ΔΑΝΕΙΟΥ") && (() => loanNotice(text)),
    /^ΜΕΤΑΦΟΡΑ ΣΕ (?:ΤΡΑΠΕΖΑ ΕΣΩΤΕΡΙΚΟΥ|ΛΟΓΑΡΙΑΣΜΟ ΕΘΝΙΚΗΣ ΤΡΑΠΕΖΑΣ)/m.test(text) && (() => transferReceipt(text)),
    text.includes("DEGIRO") && text.includes("Portfolio Overview per") && (() => degiroPdf(text)),
    !!currency &&
      /Revolut/.test(text) &&
      /Account transactions from/.test(text) &&
      (() => {
        const { rows, skipped, balance } = revolutPdf(text, currency);
        return statement.parse({
          account: "Revolut " + currency,
          currency,
          kind: "wallet",
          entries: rows.flatMap(walletEntries),
          skipped,
          balance,
        });
      }),
    /Activity Statement/.test(text) && /Net Asset Value/.test(text) && (() => brokerPdf(text, layout)),
    /Cembra Money Bank/i.test(text) && /Saldovortrag letzte Rechnung/.test(text) && (() => cembra(text, layout)),
    /Alternative Bank Schweiz/i.test(text) && /Buchungstext/.test(text) && (() => bankPdf(text)),
    /Swisscard/i.test(text) && /Previous balance Your payments/.test(text) && (() => cardPdf(text)),
  ].filter((fn) => fn !== false);
  const snapshot = certificate(text);
  if (types.length + Number(!!snapshot) > 1 || (text.match(/^Αριθμός συναλλαγής:/gm)?.length ?? 0) > 1) {
    throw new Error(
      "This PDF contains multiple statements. Choose the individual statements so every account is checked.",
    );
  }
  if (snapshot) return snapshot;
  if (types[0]) return types[0]();
  throw new UnknownLayout(
    "This PDF layout is not recognised. Check the supported statements list or use the CSV example.",
  );
}

// Use the same counterparty across the bank's abbreviated PDF and multi-line spreadsheet.
// Repeated rows with the same dates and amounts still keep their occurrence numbers.
function absEntry(date: string, desc: string, cents: number, detail: string) {
  const fromWallet = cents > 0 && /Revolut Bank UAB|Sent from Revolut/i.test(detail);
  const broker = /\/RFB\/WITHDRAWAL|\/ROC\/IBCD\.|Interactive Brokers/i.test(detail);
  const merchant = fromWallet ? "Revolut Bank UAB" : clean(desc.split(",")[0]).replace(/\s+\d{6}\*+\d+$/, "");
  const reference =
    "ABS " +
    merchant
      .normalize("NFKD")
      .toUpperCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
  const category =
    cents < 0 && /Dauerauftrag/i.test(detail) && /verwaltung|immobilien|vermiet/i.test(merchant)
      ? "Rent"
      : undefined;
  return entry("bank", date, desc, cents, {
    merchant,
    reference,
    category,
    movement: broker ? "funding" : fromWallet ? "transfer" : undefined,
  });
}

function absTable(keys: string[], rows: string[][]): Statement {
  const entries: Posting[] = [];
  const balances: BalanceRow[] = [];
  let iban = "";
  let batch: { date: string; count: number; next: number; remaining: number } | undefined;
  for (const [i, values] of rows.entries())
    atRow(i + 2, () => {
      const r = Object.fromEntries(keys.map((k, j) => [k, values[j]?.trim() ?? ""]));
      const id = r.IBAN.replace(/\s+/g, "");
      iban ||= id;
      if (!id.startsWith("CH") || id !== iban) throw new Error("Expected one Swiss CHF account.");
      const date = dateKey(r.Buchungsdatum);
      if (!!r.Gutschrift === !!r.Belastung) throw new Error("Expected one debit or credit.");
      const cents = r.Gutschrift ? toCents(r.Gutschrift) : -Math.abs(toCents(r.Belastung));
      const text = r.Buchungstext;
      const group = text.match(/\((\d+) Transaktionen?\)/);
      const part = text.match(/^(\d+)\.\s+/);
      // The group total moves the running balance. Its children only itemize it.
      if (r.Saldo !== undefined && !part) balances.push({ date, balance: toCents(r.Saldo), amount: cents });
      if (group) {
        if (batch) throw new Error("Missing grouped payments.");
        batch = { date, count: Number(group[1]), next: 1, remaining: cents };
        return;
      }
      if (batch || part) {
        if (!batch || !part || Number(part[1]) !== batch.next || batch.date !== date)
          throw new Error("Incomplete payment group.");
        batch.remaining -= cents;
        if (batch.next++ === batch.count) {
          if (batch.remaining !== 0) throw new Error("Grouped payments do not match the batch total.");
          batch = undefined;
        }
      }
      const [heading, detail] = text.split("\n", 2).map(clean);
      const desc = heading.replace(/^(?:\d+\.|Gutschrift|Belast\. E-Banking|Dauerauftrag)\s+/, "");
      const posting = absEntry(date, desc, cents, text);
      // The next line can repeat the counterparty in full. Keep the original
      // bank reference stable for prior spreadsheet imports.
      if (detail?.startsWith(desc) && /^\p{L}/u.test(detail.slice(desc.length)))
        posting.merchant = detail.split(",")[0];
      entries.push(posting);
    });
  if (batch) throw new Error("Missing grouped payments at the end of the statement.");
  const balance = balances.length ? runningBalance(balances, "ABS") : undefined;
  return statement.parse({
    account: "ABS …" + iban.slice(-4),
    currency: "CHF",
    kind: "bank",
    entries,
    balance,
  });
}

function cembra(text: string, layout: PdfRow[]): Statement {
  const date = text.match(/^Rechnungsdatum (\d\d\.\d\d\.\d{4})$/m)?.[1];
  const final = text.match(/^Saldo per (\d\d\.\d\d\.\d{4}) zu (unseren|Ihren) Gunsten CHF ([\d'’.]+)$/m);
  if (!date || !final || final[1] !== date) throw new Error("Check the Cembra statement date and balance.");
  const closing = (final[2] === "Ihren" ? -1 : 1) * toCents(final[3]);
  // Newer bills put the summary in a second column and may append an example bill.
  const cover = text.split("Gutschrift CHF", 1)[0];
  const amount = (label: RegExp) => {
    const raw = cover.match(label)?.[1];
    if (!raw) throw new Error("Missing Cembra balance.");
    return toCents(raw);
  };
  const modern = /Rechnungsbetrag vom /.test(cover);
  let opening = amount(/(?:Saldovortrag letzte Rechnung|Rechnungsbetrag vom [\d.]+:) CHF ([\d'’.]+)$/m);
  const charges = amount(/Neue Belastungen:? CHF ([\d'’.]+)$/m);
  const credits = amount(/(?:Ihre Zahlung\/neue Gutschriften|Einzahlungen:) CHF ([\d'’.]+)$/m);
  if (
    modern &&
    (amount(/Offener Betrag: CHF ([\d'’.]+)$/m) !== Math.abs(closing) ||
      cover.match(/Rechnungsdatum: ([\d.]+)/)?.[1] !== date)
  )
    throw new Error("Check the Cembra cover against the closing balance.");
  if ((text.match(/^Saldovortrag letzte Rechnung [\d'’.]+$/gm)?.length ?? 0) > 1)
    throw new Error("Choose one Cembra bill at a time.");
  const entries: Posting[] = [];
  let product: string | undefined,
    split = 0,
    start = 0;
  for (const [i, row] of layout.entries()) {
    const line = clean(row.map((x) => x.text).join(" "));
    const card = line.match(/(Hauptkarte|Zusatzkarte) endet auf .+? (\d{4})\b/);
    if (card) product = (card[1] === "Hauptkarte" ? "Primary" : "Additional") + " …" + card[2];
    const debit = row.find((x) => x.text === "Belastung CHF");
    const credit = row.find((x) => x.text === "Gutschrift CHF");
    if (debit && credit) {
      split = debit.x;
      start = credit.x;
    }
    if (split && line.startsWith("Saldo per ")) {
      if (line !== final[0]) throw new Error("Conflicting Cembra closing balances.");
      break;
    }
    // Only the detail table distinguishes a carried credit from a debt.
    const carry = line.match(/^Saldovortrag letzte Rechnung ([\d'’.]+)$/);
    if (carry) {
      const x = row[row.length - 1].x;
      if (!split || x < start - 25 || toCents(carry[1]) !== opening)
        throw new Error("Check the Cembra opening balance.");
      if (x < split) opening = -opening;
      continue;
    }
    if (!/^\d\d\.\d\d\.\d{4} /.test(line)) continue;
    const parts = line.match(/^(\d\d\.\d\d\.\d{4}) (?:(\d\d\.\d\d\.\d{4}) )?(.+) ([\d'’]+\.\d\d)$/);
    const x = row[row.length - 1].x;
    if (!parts || !split || x < start - 25) throw new Error("Cannot identify a Cembra credit or debit.");
    const [, dt, posted, desc, raw] = parts;
    const value = toCents(raw) * (x < split ? 1 : -1);
    const category = desc === "Gutschrift Ersparnis" ? "Card rewards" : !posted ? fees : undefined;
    const charge = entry("card", dt, desc, value, { product: posted ? product : undefined, category });
    if (charge.movement === "top-up") {
      const next = layout[i + 1]?.map((cell) => cell.text).join(" ");
      const fx = next?.match(/^([\d'’]+[,.]\d\d)\s+([A-Z]{3})\s+FX\d/);
      if (fx && fx[2] !== "CHF")
        charge.originalAmount = { currency: fx[2], cents: toCents(fx[1].replace(",", ".")) };
    }
    entries.push(charge);
  }
  if (
    !entries.length ||
    opening + charges - credits !== closing ||
    entries.reduce((s, e) => s + Math.max(0, e.cents), 0) !== credits ||
    entries.reduce((s, e) => s - Math.min(0, e.cents), 0) !== charges
  )
    throw new Error("Cembra payments, credits or debits do not match the statement totals.");
  return statement.parse({
    account: "Cembra",
    kind: "card",
    currency: "CHF",
    entries,
    balance: { date: dateKey(date), cents: -closing },
  });
}

function certificate(text: string): Statement | undefined {
  function balance(account: string, kind: "bank" | "card", date: string, value: string, sign = 1) {
    return statement.parse({
      account,
      kind,
      currency: "CHF",
      entries: [],
      balance: { date: dateKey(date), cents: sign * toCents(value) },
    });
  }
  const neon = text.match(/^Neon Konto ([\d.]+) CHF$/m);
  const total = text.match(/^Guthabensaldo am (\d\d\.\d\d\.\d{4}) ([-\d'’.]+)$/m);
  if (neon && total) return balance("Neon …" + neon[1].replace(/\D/g, "").slice(-4), "bank", total[1], total[2]);
  const bank = text.match(/Alltagskonto ([\d.-]+) \/ CHF/);
  const last = text.match(/^Buchsaldo am (\d\d\.\d\d\.\d{4}) (-?[\d'’.]+)$/m);
  if (bank && last && text.includes("Zinsausweis / Kapitalausweis"))
    return balance("ABS …" + bank[1].replace(/\D/g, "").slice(-4), "bank", last[1], last[2]);
  const sc = text.match(/^Balance in (our|your) favor as of December 31, (\d{4}) CHF ([\d'’.,]+)$/m);
  if (sc && /Swisscard/i.test(text))
    return balance("Swisscard", "card", sc[2] + "-12-31", sc[3], sc[1] === "our" ? -1 : 1);
  const year = text.match(/Bescheinigung für die Steuern per 31\.12\.(\d\d)$/m);
  const card = [...text.matchAll(/^\d{10} (-?[\d'’.]+)(?: [\d'’.]+){5}$/gm)];
  if (year && card.length === 1 && /Cembra Money Bank/.test(text) && text.includes("Konto-Nr. Saldo Soll Haben")) {
    return balance("Cembra", "card", "20" + year[1] + "-12-31", card[0][1], -1);
  }
  return undefined;
}
