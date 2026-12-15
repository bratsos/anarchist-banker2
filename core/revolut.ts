import { dateKey, months, toCents } from "./money.ts";
import type { Movement, Posting } from "./model.ts";

export function productTime(p: { date: string; time?: string }) {
  return p.date + "T" + (p.time ?? "");
}

// Both PDF and CSV report the settled day, amount and balance, even when
// the merchant name or purchase date differs.
export function walletReference(settled: string, net: number, remaining: number) {
  return [settled, net, remaining].join("/");
}

export function settledMonth(row: Posting) {
  return (row.reference ?? row.date).slice(0, 7);
}

export type WalletLine = {
  date: string;
  time?: string;
  settled: string;
  description: string;
  product: string;
  net: number;
  fee: number;
  remaining: number;
  type: string;
  merchant?: string;
};

export function walletMovement(type: string, text: string): Movement | undefined {
  if (type === "exchange") return "exchange";
  if (["deposit", "topup", "top-up", "top up"].includes(type)) return "top-up";
  if (type === "transfer")
    return /^(pocket withdrawal|to pocket|balance migration)\b/i.test(text) ? "internal" : "transfer";
  return undefined;
}

// A printed statement gives the settlement day and running balance, without an initiation time.
function printedType(text: string) {
  if (/^(?:(?:Apple|Google) Pay deposit|Top[ -]?up|Deposit) by\b/i.test(text)) return "deposit";
  if (/^Exchanged to [A-Z]{3}$/i.test(text)) return "exchange";
  if (
    /^(?:To |From |Transfer (?:to|from) |Revolut (?:Ltd|Bank|France)|Pocket withdrawal|Balance migration)/i.test(
      text,
    )
  )
    return "transfer";
  if (/^Cash withdrawal/i.test(text)) return "atm";
  if (/\bplan fee$/i.test(text)) return "fee";
  return "card payment";
}

function printedDate(value: string) {
  const [month, day, year] = value.replace(",", "").split(" ");
  const index = months.findIndex((m) => m === month || m.slice(0, 3) === month);
  if (index === -1) throw new Error("Unrecognised statement date.");
  return dateKey([year, String(index + 1).padStart(2, "0"), day.padStart(2, "0")].join("-"));
}

// Each legal entity prints its own totals. Keep the sections separate when checking them.
export function revolutPdf(text: string, currency: string) {
  const sections = text.split(/^Balance summary$/m).slice(1);
  const units: Record<string, string> = { EUR: "€", USD: "\\$", GBP: "£" };
  const sign = units[currency];
  const number = "[\\d,]+\\.\\d{2}";
  const field = sign ? `(?:-?${number} ${currency}|-?${sign}${number})` : `-?${number} ${currency}`;
  const amount = (raw: string) => toCents(raw.replace(currency, "").replace(/[€£$]/, "").trim());
  const totalPattern = new RegExp(`^Total (${field}) (${field}) (${field}) (${field})$`, "m");
  const rowPattern = new RegExp(`^([a-zA-Z]+ \\d+, \\d{4}) (.+?) (${field}) (${field})$`);
  const feePattern = new RegExp(`^Fee: (${field})(?: |$)`);
  const rows: WalletLine[] = [];
  let skipped = 0,
    date = "",
    cents = 0;
  let start: number | undefined;
  for (const section of sections) {
    const totals = section.match(totalPattern);
    const heading = section.match(/^Account transactions from ([A-Za-z]+ \d+, \d{4}) to ([A-Za-z]+ \d+, \d{4})$/m);
    if (!totals || !heading || /^Pocket transactions from/m.test(section))
      throw new Error("Use a Revolut CSV per currency for this account layout.");
    const [opening, outgoing, incoming, closing] = totals.slice(1).map(amount);
    start ??= opening;
    const from = printedDate(heading[1]);
    if (date && (from < date || opening !== cents)) throw new Error("Revolut account sections do not agree.");
    date = printedDate(heading[2]);
    cents = opening;
    let paid = 0,
      received = 0,
      ignore = false;
    let last: WalletLine | undefined;
    for (const line of section.slice(heading.index).split("\n")) {
      if (/^(?:Reverted|Pending|Declined) from /.test(line)) ignore = true;
      if (line.startsWith("Fee:") && !ignore && last) {
        const fee = line.match(feePattern);
        if (!fee) throw new Error("Cannot identify the Revolut fee.");
        last.fee = amount(fee[1]);
      }
      if (!/^[a-zA-Z]+ \d+, \d{4} /.test(line)) continue;
      if (ignore) {
        skipped++;
        continue;
      }
      const match = line.match(rowPattern);
      if (!match) throw new Error("Missing Revolut balance. Use the full currency CSV.");
      const [, posted, description, printed, remaining] = match;
      const settled = printedDate(posted);
      const next = amount(remaining),
        net = next - cents;
      if (settled < from || settled > date || Math.abs(net) !== amount(printed))
        throw new Error("Revolut running balance mismatch.");
      last = {
        date: settled,
        settled,
        net,
        fee: 0,
        remaining: next,
        description,
        product: "Current",
        type: printedType(description),
      };
      rows.push(last);
      cents = next;
      if (net < 0) paid -= net;
      else received += net;
    }
    if (paid !== outgoing || received !== incoming || cents !== closing)
      throw new Error("Revolut payments do not match the printed totals.");
  }
  if (!date) throw new Error("This Revolut PDF needs a balance summary.");
  return { rows, skipped, balance: { date, cents, opening: start } };
}
