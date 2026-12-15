import { Decimal } from "decimal.js";
import { day } from "./model.ts";
import type { Rates, Statement } from "./model.ts";

export function decimal(input: string): Decimal {
  const value = input.trim().replace(/−/g, "-");
  if (!/^[+-]?(?:\d+|\d{1,3}(?:['’,]\d{3})+)(?:\.\d+)?$/.test(value)) {
    throw new Error("Invalid number. Use a decimal point for cents.");
  }
  return new Decimal(value.replace(/['’,]/g, ""));
}

export function toCents(input: string | Decimal): number {
  const value = (typeof input === "string" ? decimal(input) : input).times(100);
  if (!value.isInteger() || !Number.isSafeInteger(value.toNumber()))
    throw new Error("Expected an amount with at most two decimal places.");
  return value.toNumber();
}

export type BalanceRow = { date: string; time?: string; balance: number; amount: number };

// Banks export in either direction. Check chronology as well as cents since
// equal deposits and withdrawals can balance in both directions.
export function runningBalance(rows: BalanceRow[], account: string) {
  const valid = () =>
    rows.every((r, i) => {
      const prev = rows[i - 1];
      return (
        !prev ||
        (prev.balance + r.amount === r.balance && prev.date + (prev.time ?? "") <= r.date + (r.time ?? ""))
      );
    });
  if (!valid()) rows.reverse();
  if (!rows.length || !valid())
    throw new Error("Running balances do not reconcile for " + account + ". Check dates and missing rows.");
  const first = rows[0];
  const last = rows[rows.length - 1];
  return { date: last.date, cents: last.balance, opening: first.balance - first.amount, time: last.time };
}

export function dateKey(value: string) {
  const date = value.trim().replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, "$3-$2-$1");
  if (!day.safeParse(date).success) throw new Error("Expected a calendar date such as 2025-01-31.");
  return date;
}

export function addDays(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
}

export function monthShift(month: string, delta: number) {
  return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + delta, 1))
    .toISOString()
    .slice(0, 7);
}

export function lastDay(month: string) {
  return addDays(monthShift(month, 1) + "-01", -1);
}

export function today() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zurich" }).format(new Date());
}

const format = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function money(cents: number | null, currency = "CHF") {
  return cents === null ? "—" : `${cents < 0 ? "−" : ""}${currency} ${format.format(Math.abs(cents) / 100)}`;
}

export const months = Array.from({ length: 12 }, (_, i) =>
  new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" }).format(Date.UTC(2000, i, 1)),
);

export function periodName(period: string, start?: string) {
  if (period.length === 4 && start?.startsWith(period) && !start.endsWith("-01-01")) {
    const first = months[Number(start.slice(5, 7)) - 1];
    return (first === "December" ? first : first.slice(0, 3) + " – Dec") + " " + period;
  }
  if (period.length === 10) return shortDate(period, true);
  return period.length === 4 ? period : `${months[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;
}

export function shortDate(date: string, year = false) {
  return new Intl.DateTimeFormat("en-GB", {
    month: "short",
    day: "numeric",
    ...(year && { year: "numeric" }),
    timeZone: "UTC",
  }).format(new Date(date));
}

// All rates are CHF per unit. Never use tomorrow's price or fill an unavailable rate with zero.
export function rateOn(rates: Rates, currency: string, date: string) {
  if (currency === "CHF") return { date, rate: 1 };
  const series = rates[currency];
  if (!series) return null;
  for (let i = 0; i <= 7; i++) {
    const key = i === 0 ? date : addDays(date, -i);
    if (series[key]) return { date: key, rate: series[key] };
  }
  return null;
}

export function convert(cents: number, rate: number | undefined): number | null {
  return rate ? new Decimal(cents).mul(rate).round().toNumber() : null;
}

export function missingRateYears(items: Statement[], rates: Rates) {
  const needed = new Set<string>();
  const latest = Object.fromEntries(
    Object.entries(rates).map(([unit, series]) => [unit, Object.keys(series).sort().at(-1)]),
  );
  for (const file of items) {
    for (const row of [...file.entries, file.balance, ...(file.flex?.history ?? [])]) {
      if (!row) continue;
      const currency = "currency" in row ? (row.currency ?? file.currency) : file.currency;
      if (currency === "CHF") continue;
      // A rate from a few days ago is useful while offline. A newer import should
      // still check whether a more recent business day has since been published.
      if (row.date > (latest[currency] ?? "") || !rateOn(rates, currency, row.date))
        needed.add(currency + row.date.slice(0, 4));
    }
  }
  return Array.from(needed, (key) => ({ base: key.slice(0, 3), year: Number(key.slice(3)) }));
}

export function periodBounds(period: string) {
  if (period.length === 10) return { from: period, to: period };
  return period.length === 4
    ? { from: period + "-01-01", to: period + "-12-31" }
    : { from: period + "-01", to: lastDay(period) };
}
