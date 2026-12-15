import { dateKey, runningBalance, toCents } from "./money.ts";
import { statement, type Posting } from "./model.ts";

function euro(value: string) {
  if (!/^-?(?:\d+|\d{1,3}(?:\.\d{3})+),\d{2}$/.test(value)) throw new Error("Invalid NBG amount.");
  return toCents(value.replaceAll(".", "").replace(",", "."));
}

const date = (value: string) => dateKey(value.replaceAll("/", "."));

// NBG puts the account on a separate sheet. The amount column is unsigned,
// and the value date can differ from the day shown on a transfer receipt.
export function accountStatement([header, ...rows]: string[][], details: string[][]) {
  const meta = Object.fromEntries(details.map(([label, value]) => [label, value]));
  const account = meta["Αριθμός Λογαριασμού"]?.replace(/\s/g, "");
  const unit = meta["Νόμισμα Λογαριασμού"];
  if (!account || !/^\d{8,}$/.test(account) || unit !== "EUR")
    throw new Error("Use the original NBG EUR workbook with its account details sheet.");
  if (!rows.length || new Set(header).size !== header.length)
    throw new Error("Check the NBG transaction headings and rows.");

  const fees = new Map<string, Posting>();
  const entries: Posting[] = [];
  const balances = rows.map((values, i) => {
    const row = Object.fromEntries(header.map((h, j) => [h, values[j]?.trim() ?? ""]));
    const booked = date(row["Ημερομηνία"] ?? "");
    const time = row["Ώρα"];
    const amount = toCents(row["Ποσό συναλλαγής"] ?? "");
    const sign = row["Χρέωση / Πίστωση"];
    const balance = toCents(row["Λογιστικό Υπόλοιπο"] ?? "");
    const text = row["Περιγραφή"];
    const type = row["Είδος εργασίας"];
    if (!text || !type || !time || row["Νόμισμα"] !== unit || amount < 0 || (sign !== "Χ" && sign !== "Π"))
      throw new Error("Check the currency, amount and debit or credit on NBG row " + (i + 2) + ".");
    const cents = sign === "Χ" ? -amount : amount;
    const ref = row["Αριθμός αναφοράς"];
    const party = row["Ονοματεπώνυμο αντισυμβαλλόμενου"];
    const self = !!party && sameName(party, row["Ονοματεπώνυμο συμβαλλόμενου"]);
    const revolut = self && /^REVOLT/i.test(row["Τράπεζα αντισυμβαλλόμενου"]);
    const fee = /ΠΡΟΜΗΘΕΙ|ΜΗΝΙΑΙΟ ΠΑΓΙΟ/.test(type);
    const loan = /ΧΟΡΗΓΗΣΕΩΝ/.test(type);
    const rent = /ΕΝΟΙΚΙ|ΜΙΣΘΩΜΑ|\bRENT\b/.test(text.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase());
    const proceeds = loan && cents > 0;
    const transfer = !fee && (self || proceeds);
    let category = cents > 0 ? "Other income" : "Uncategorised";
    if (fee) category = "Fees & interest";
    else if (loan) category = proceeds ? "Loan proceeds" : "Loan payments";
    else if (self) category = "Between own accounts";
    else if (rent) category = cents > 0 ? "Rental income" : "Rent";
    else if (/ΑΤΜ|ATM/i.test(type)) category = "Cash withdrawals";
    const entry: Posting = {
      date: booked,
      time,
      cents,
      category,
      description: loan && /^\d+$/.test(text) ? category + " …" + text.slice(-4) : text,
      merchant: revolut ? "Revolut Bank" : party || undefined,
      reference: ref ? "NBG " + ref + (fee ? "/fee" : "") : undefined,
      flow: transfer ? "transfer" : fee || cents < 0 ? "expense" : "income",
      movement: transfer ? "transfer" : undefined,
    };
    // Receipts show one total fee even when a wire incurs two charges.
    // Check each underlying movement against its balance before combining.
    const key = JSON.stringify([booked, time, ref]);
    const part = fee && ref && cents < 0 && /^90020\b/.test(type);
    const previous = part && fees.get(key);
    if (previous) {
      previous.cents += cents;
      previous.description = "NBG · transfer fee";
    } else {
      if (part) fees.set(key, entry);
      entries.push(entry);
    }
    return { date: booked, time, balance, amount: cents };
  });
  return statement.parse({
    kind: "bank",
    account: "NBG …" + account.slice(-4),
    currency: unit,
    entries,
    balance: runningBalance(balances, "NBG"),
  });
}

function sameName(a: string, b?: string) {
  const words = (s: string) => s.toUpperCase().split(/\s+/).sort().join(" ");
  return !!b && /\s/.test(a) && words(a) === words(b);
}

export function loanNotice(text: string) {
  const account = text.match(/ΣΤΕΓΑΣΤΙΚΟΥ ΔΑΝΕΙΟΥ : ([ \d]+)$/m);
  const issue = text.match(/^Ημερομηνία έκδοσης:\s*([\d/]+)$/m);
  const outstanding = text.match(/^Υπόλ\. αλήκτου κεφαλαίου ([\d/]+) ([\d.,]+)$/m);
  const due = text.match(/^Ημερομηνία λήξης επόμενης δόσης: ([\d/]+)$/m);
  const terms = text.match(/^(\d\d\/\d\d\/\d{4}) ((?:[\d.,]+ ){4})([\d.,]+)$/m);
  if (
    !account ||
    !issue ||
    !outstanding ||
    !due ||
    !terms ||
    issue[1] !== outstanding[1] ||
    due[1] !== terms[1] ||
    !/^Συνολική Ληξιπρόθεσμη Οφειλή: 0,00$/m.test(text)
  )
    throw new Error("Check the NBG principal, arrears and installment dates.");
  const total = euro(terms[3]);
  if (
    terms[2]
      .trim()
      .split(" ")
      .reduce((n, v) => n + euro(v), 0) !== total
  )
    throw new Error("NBG installment components do not add up.");
  return statement.parse({
    account: "NBG mortgage …" + account[1].slice(-4),
    kind: "debt",
    currency: "EUR",
    entries: [],
    balance: { date: date(issue[1]), cents: -euro(outstanding[2]), next: { date: date(due[1]), cents: -total } },
  });
}

export function transferReceipt(text: string) {
  const account = text.match(/^Λογαριασμός χρέωσης: GR(\d{25})$/m);
  const reference = text.match(/^Αριθμός συναλλαγής: (\S+)$/m)?.[1];
  const stamp = text.match(/^Χρονοσφραγίδα Συναλλαγής: ([\d/]+) ([\d:]+)$/m);
  const payee = text.match(/^Όνομα Δικαιούχου: (.+)$/m)?.[1];
  if (!account || !reference || !stamp || !payee) throw new Error("Missing NBG transfer details.");
  const value = (key: string) => euro(text.match(new RegExp("^" + key + ": ([0-9.,]+) €$", "m"))?.[1] ?? "");
  const principal = value("Ποσό"),
    fee = value("Σύνολο εξόδων");
  if (principal + fee !== value("Συνολική χρέωση"))
    throw new Error("NBG total does not include exactly the transfer and fee.");
  const when = { date: date(stamp[1]), time: stamp[2] };
  const entries: Posting[] = [
    {
      ...when,
      reference,
      description: payee,
      cents: -principal,
      flow: "expense",
      category: /insurance/i.test(payee) ? "Insurance" : "Uncategorised",
    },
  ];
  if (fee > 0)
    entries.push({
      ...when,
      reference: reference + "/fee",
      description: "NBG · transfer fee",
      cents: -fee,
      flow: "expense",
      category: "Fees & interest",
    });
  return statement.parse({ kind: "bank", currency: "EUR", account: "NBG …" + account[1].slice(-4), entries });
}
