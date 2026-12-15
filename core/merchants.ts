import { merchantMatch } from "./model.ts";
import type { MerchantMatch } from "./model.ts";
import { normalized } from "./ledger.ts";
import type { Entry } from "./ledger.ts";
import { canClassify } from "./review.ts";

export type SearchMode = "standard" | "zdr";
export const searchBatchSize = 4;
export type CategoryAnswer = { category: string; uncertain: boolean };
export type SavedReview = {
  name: string;
  sources?: MerchantMatch[];
  // Omitted if unchecked. A null answer is a saved "no match".
  answer?: CategoryAnswer | null;
};
export type MerchantResult = { query: string; sources: MerchantMatch[]; cached?: boolean };
export type SearchResponse = {
  results: MerchantResult[];
  credits?: number;
  error?: string;
  retryAfter?: number;
};

const payment =
  /^(?:to|from|transfer|payment to|top[ -]?up|refund|cash withdrawal|twint|bank fee|überweisung|gutschrift|lastschrift)\b/i;
const processor =
  /^(?:paypal|stripe|sumup|sq|sp|mpos|weixin|wechat pay|apple pay|google pay|meta pay|card payment|viva wallet)$/i;
const company = /\b(?:gmbh|sarl|sàrl|llc|ltd|inc|corp|ag|sa|srl|plc|klg)\b/i;
const trade =
  /\b(?:hotel|bakery|restaurant|supermarket|apotheke|café|cafe|coffee|kiosk|shop|store|airlines|services|versand)\b/i;
const domain = /^(?:https?:\/\/)?((?:[\w-]+\.)+[a-z]{2,})(?:[/?#].*)?$/i;

// A bank memo may include a private message. For card descriptors keep printed
// location and domain clues when they belong to this merchant. Never use the
// billing currency as a location (a CHF Revolut wallet also pays for travel).
function descriptor(row: Entry) {
  if (!canClassify(row) || row.cashSource || !["wallet", "card", "bank"].includes(row.kind)) return;
  if (row.kind === "bank" && !row.merchant && row.reference) return;
  const clean = (s: string) =>
    s
      .normalize("NFKC")
      .trim()
      .replace(/\s+/g, " ")
      .replace(/^(?:sumup|sq|paypal|stripe|nyx|sp)\s*\*+\s*/i, "")
      .replace(/^\d+[.,]\d{2}\s+(?=\p{L})/u, "");
  const name = clean(row.merchant || row.description);
  const full = clean(row.description);
  const location = full.slice(name.length);
  const text =
    row.merchant &&
    row.kind !== "bank" &&
    full.toLowerCase().startsWith(name.toLowerCase()) &&
    /^(?: [\p{L}.'’-]+){1,3} [A-Z]{3}$/u.test(location)
      ? full
      : name;
  if (/@/.test(text) || payment.test(text) || processor.test(text)) return;
  const host = domain.exec(text.replace(/^sp /i, ""))?.[1];
  const value = host?.toLowerCase() ?? text;
  if (
    value.length > 96 ||
    !/\p{L}{2}/u.test(value) ||
    /[^\p{L}\p{M}\p{N} .,&'’()*+-]/u.test(value) ||
    /\d{3}|\d[.,-]\d|\b\w*\d\w*\d\w*\b|\b\d+\b|\b(?:iban|bic|swift|ref|reference|invoice|order|tel|card ending|account|private|memo|note|message)\b/i.test(
      value,
    )
  )
    return;
  if (row.holder && normalized(value).includes(normalized(row.holder))) return;
  return value;
}

export function merchantQuery(rows: Entry[]) {
  if (!rows.length) return;
  const query = descriptor(rows[0]);
  if (!query || !rows.every((r) => descriptor(r)?.toLowerCase() === query.toLowerCase())) return;
  // Ambiguous names start unchecked in the preview. Only an explicit choice
  // can send those terms. All selections are rederived on the worker.
  const suggested = company.test(query) || trade.test(query) || domain.test(query);
  return { query, suggested };
}

const plain = (s: string) =>
  s
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const words = (s: string) =>
  s
    .split(/[^\p{L}\p{N}]+/u)
    .map(normalized)
    .filter((w) => w.length >= 2);
function identifiers(query: string) {
  return words(query.replace(/ [A-Z]{3}$/, "")).filter(
    (w) => !company.test(w) && !/^(WWW|COM|SP|WEIXIN|PAYPAL|SUMUP)$/.test(w),
  );
}

// Leave a single ambiguous brand unchecked even when a model is confident.
export function corroborated(query: string, match: MerchantMatch) {
  const hostname = new URL(match.url).hostname;
  if (domain.test(query)) {
    const host = query.toLowerCase().replace(/^www\./, "");
    return hostname === host || hostname.endsWith("." + host);
  }
  const tokens = identifiers(query);
  const evidence = new Set(words(hostname + " " + match.title + " " + match.description));
  return new Set(tokens.filter((w) => evidence.has(w))).size >= 2;
}

// A location or company suffix alone cannot identify a business. Keep links
// from Firecrawl, never model-generated links. No result URL is fetched here.
export function merchantResults(query: string, hits: Partial<Record<keyof MerchantMatch, string | null>>[]) {
  const tokens = identifiers(query);
  const names = / [A-Z]{3}$/.test(query) && tokens.length > 1 ? tokens.slice(0, -1) : tokens;
  const brand = names.find((w) => !trade.test(w));
  const results: MerchantMatch[] = [];
  for (const hit of hits) {
    const title = plain(hit.title ?? "").slice(0, 140);
    const item = merchantMatch.safeParse({
      title,
      description: plain(hit.description ?? "").slice(0, 320),
      url: hit.url?.split(/[?#]/)[0],
    }).data;
    if (!item || results.some((r) => r.url === item.url)) continue;
    if (domain.test(query)) {
      if (!corroborated(query, item)) continue;
    } else {
      const text = words(new URL(item.url).hostname + " " + title);
      if (!brand || (!text.includes(brand) && !text.includes(names.slice(0, 2).join("")))) continue;
    }
    results.push(item);
  }
  return results.sort((a, b) => Number(corroborated(query, b)) - Number(corroborated(query, a))).slice(0, 3);
}
