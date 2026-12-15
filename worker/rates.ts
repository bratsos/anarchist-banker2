import { z } from "zod";
import { currency, day } from "../core/model.ts";
import { addDays, today } from "../core/money.ts";
import type { Quotes } from "../core/model.ts";
import { fail, readBody } from "./env.ts";

const series = z.array(
  z.object({ date: day, base: currency, quote: currency, rate: z.number().finite().positive() }),
);

async function get(url: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { accept: "application/json" } });
  if (!res.ok) throw new Error("Rate provider unavailable.");
  return res.json<unknown>();
}

export async function importRates(request: Request, db: D1Database) {
  const { base, year } = z
    .object({
      base: currency,
      year: z
        .int()
        .min(1999)
        .max(Number(today().slice(0, 4))),
    })
    .parse(await readBody(request));
  if (base === "CHF") return fail("CHF is already the base currency.");
  return saveRates(db, base, year);
}

export async function saveRates(db: D1Database, base: string, year: number) {
  // Request whole calendar years. The rate service receives no transaction dates or amounts.
  const params = new URLSearchParams({
    base,
    quotes: "CHF",
    providers: "ECB",
    from: addDays(year + "-01-01", -7),
    to: year + "-12-31" > today() ? today() : year + "-12-31",
  });
  try {
    const rows = series.parse(await get("https://api.frankfurter.dev/v2/rates?" + params.toString()));
    if (!rows.length || rows.some((r) => r.base !== base || r.quote !== "CHF"))
      return fail("No published CHF rate for this currency.", 422);
    await db
      .prepare(
        `INSERT OR REPLACE INTO fx(currency,date,rate)
      SELECT ?, json_extract(value,'$.date'), json_extract(value,'$.rate') FROM json_each(?)`,
      )
      .bind(base, JSON.stringify(rows))
      .run();
    return Response.json({ count: rows.length });
  } catch {
    return fail("Rates could not be refreshed. Saved amounts are unchanged.", 502);
  }
}

const ticker = z.object({
  result: z.record(z.string(), z.object({ a: z.array(z.string()), b: z.array(z.string()) })),
});

export async function currentQuotes() {
  const result: Quotes = {};
  // Fetch the same public pairs for every household. The *midpoint* is an estimate, not a bank fill.
  const [spot, reference] = await Promise.allSettled([
    get("https://api.kraken.com/0/public/Ticker?pair=EURCHF,USDCHF").then((value) => ticker.parse(value).result),
    get("https://api.frankfurter.dev/v2/rates?base=CHF&providers=ECB").then((value) => series.parse(value)),
  ]);
  if (reference.status === "fulfilled") {
    for (const r of reference.value)
      if (r.base === "CHF") result[r.quote] = { value: 1 / r.rate, asOf: r.date, source: "ECB" };
  }
  if (spot.status === "fulfilled") {
    for (const key of ["EUR", "USD"]) {
      const pair = spot.value[key + "CHF"];
      const bid = Number(pair?.b[0]),
        ask = Number(pair?.a[0]);
      if (bid > 0 && ask >= bid && Number.isFinite(ask)) {
        result[key] = { value: (bid + ask) / 2, asOf: new Date().toISOString(), source: "Kraken" };
      }
    }
  }
  return result;
}

export async function quotes() {
  const result = await currentQuotes();
  return Object.keys(result).length ? Response.json(result) : fail("No current rates available.", 502);
}
