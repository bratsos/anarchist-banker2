import { z } from "zod";

// Keep statement and view validation within the app's script policy.
if (typeof window !== "undefined") z.config({ jitless: true });

export const currency = z.string().regex(/^[A-Z]{3}$/);
export const day = z.iso.date().refine((s) => s >= "1900-01-01" && s <= "2199-12-31", "Invalid date");
const cents = z.int().min(-1e13).max(1e13);
const name = z.string().trim().min(1).max(180);
const key = z.string().min(1).max(128);
export const flow = z.enum(["expense", "income", "transfer", "asset"]);
export type Flow = z.infer<typeof flow>;
const movement = z.enum(["payment", "top-up", "exchange", "internal", "funding", "transfer"]);
export type Movement = z.infer<typeof movement>;

export const posting = z.object({
  date: day,
  time: z.iso.time().optional(),
  product: name.optional(),
  currency: currency.optional(),
  description: z.string().trim().min(1).max(1000),
  merchant: name.optional(),
  cents,
  category: name,
  flow,
  movement: movement.optional(),
  reference: z.string().trim().min(1).max(140).optional(),
  originalAmount: z.object({ currency, cents: cents.positive() }).optional(),
});
export type Posting = z.infer<typeof posting>;

const position = z.object({
  symbol: z.string().trim().min(1).max(50),
  instrumentName: z.string().trim().min(1).max(300).optional().catch(undefined),
  currency,
  quantity: z.number().finite(),
  price: z.number().finite(),
  value: cents,
  cost: cents.nullable(),
  baseValue: cents.optional(),
  inferredRate: z.number().positive().optional(),
});
export type PdfRow = { x: number; text: string }[];
export type Position = z.infer<typeof position>;

// Statement balances already include cash and positions. Neither is an extra transaction.
const snapshot = z.object({
  date: day,
  cents,
  opening: cents.optional(),
  netTransfers: cents.optional(),
  cash: cents.optional(),
  stocks: cents.optional(),
  products: z.array(z.object({ name, date: day, time: z.iso.time().optional(), cents })).optional(),
  from: day.optional(),
  dividends: cents.optional(),
  tax: cents.optional(),
  fees: cents.optional(),
  next: z.object({ date: day, cents: cents.negative() }).optional(),
  positions: z.array(position).max(10000).optional(),
});
export type Snapshot = z.infer<typeof snapshot>;

// Investment events explain the broker balance. Only funding and separate
// cash charges belong in the household ledger.
const event = z.object({ id: key, date: day, symbol: name, currency });
const investment = z.discriminatedUnion("type", [
  event.extend({ type: z.enum(["dividend", "tax", "fee", "interest"]), cents }),
  event.extend({
    type: z.enum(["buy", "sell"]),
    quantity: z.number().positive(),
    price: z.number().finite(),
    commission: cents.optional(),
    commissionCurrency: currency.optional(),
  }),
]);
export type Investment = z.infer<typeof investment>;

export const holderName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .transform((v) => (v.toLowerCase() === "shared" ? undefined : v))
  .optional();

export const statement = z
  .object({
    account: name,
    ownerName: name.optional(),
    brokerId: z.hex().length(64).optional(),
    holder: holderName,
    manual: z.uuid().optional(),
    kind: z.enum(["card", "bank", "wallet", "broker", "asset", "debt"]),
    currency,
    entries: z.array(posting).max(25000),
    balance: snapshot.optional(),
    flex: z
      .object({
        history: z.array(snapshot).max(25000),
        activity: z.array(investment).max(100000),
        automatic: z.literal(true).optional(),
      })
      .optional(),
    skipped: z.int().min(0).default(0),
  })
  .refine(
    (s) =>
      s.entries.every(
        (e) =>
          !e.originalAmount ||
          (s.kind === "card" &&
            e.cents < 0 &&
            e.movement === "top-up" &&
            e.originalAmount.currency !== s.currency),
      ),
    "Only a foreign card top-up can have a separate wallet amount.",
  )
  .refine((s) => !s.flex || (s.kind === "broker" && !!s.balance), "Flex reports require a broker balance.")
  .refine(
    (s) => !s.manual || (s.entries.length === 1 && !s.balance && s.kind === "bank"),
    "A cash entry represents one payment.",
  )
  .refine((s) => s.entries.length || s.balance, "No settled transactions or closing balance found.");
export type Statement = z.infer<typeof statement>;
export const upload = z.object({ filename: z.string().trim().min(1).max(256), statement });
export type Document = z.infer<typeof upload> & { id: string; imported: number };

// Evidence belongs to a reversible label, never to the imported statement or its ID.
export const merchantMatch = z.object({
  title: z.string().trim().min(1).max(140),
  description: z.string().trim().max(320),
  url: z
    .url({ protocol: /^https$/, hostname: z.regexes.domain })
    .max(600)
    .refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return (
        !url.username && !url.password && !url.port && !/\.(local|localhost|internal)$/i.test(url.hostname)
      );
    }),
});
export type MerchantMatch = z.infer<typeof merchantMatch>;

const label = z.object({ category: name, flow, merchant: name.optional() });
export const schedule = z
  .object({
    type: z.literal("plan"),
    id: key,
    name,
    cents: cents.refine((v) => v !== 0),
    currency,
    first: day,
    frequency: z.enum(["once", "weekly", "monthly", "quarterly", "yearly"]),
    match: name.optional(),
    end: day.optional(),
    note: z.string().trim().max(380).optional(),
    proposed: z.boolean().optional(),
  })
  .refine((p) => !p.end || p.first <= p.end, "End date must follow the start date.");
export type Plan = z.infer<typeof schedule>;

export const bankFields = [
  "Date",
  "Description",
  "Amount",
  "Account",
  "Currency",
  "Reference",
  "Status",
  "Balance",
] as const;
export const columnFields = [...bankFields, "Debit", "Credit"] as const;
export const totalFields = ["Opening", "Closing", "TotalIn", "TotalOut"] as const;

// Positions in the sorted headings, never payment data, account defaults or executable instructions.
export const layout = z.strictObject({
  type: z.literal("layout"),
  id: z.hex().length(64),
  fields: z.partialRecord(z.enum([...columnFields, ...totalFields]), z.int().min(0).max(39)),
  dateOrder: z.enum(["ymd", "dmy", "mdy"]),
});
export type Layout = z.infer<typeof layout>;

// Matches and totals are always derived. Suggestions are weaker than household decisions.
export const change = z.discriminatedUnion("type", [
  layout,
  label.extend({
    type: z.literal("label"),
    id: key,
    note: z.string().trim().max(380).optional(),
    suggested: z.boolean().optional(),
    suggestedAt: z.int().positive().optional(),
    research: merchantMatch.optional(),
    cashSource: z.hex().length(64).optional(),
  }),
  label.extend({ type: z.literal("rule"), id: key, contains: name }),
  z.object({ type: z.literal("budget"), id: name, cents: cents.positive() }),
  z.object({ type: z.literal("category"), id: name, parent: name.optional(), rename: name.optional() }),
  z.object({ type: z.literal("pair"), id: key, other: key }),
  z.object({ type: z.literal("exclude"), id: key, reason: z.enum(["duplicate", "ignore"]) }),
  z.object({ type: z.literal("unpair"), id: key }),
  z.object({ type: z.literal("dismiss"), id: key }),
  z.object({
    type: z.literal("reporting"),
    id: z.literal("start"),
    from: day.refine((v) => v.endsWith("-01")),
  }),
  schedule,
]);
export type Change = z.infer<typeof change>;
export const removal = z.object({ type: z.enum(change.options.map((c) => c.shape.type.value)), id: name });
export const rates = z.record(currency, z.record(day, z.number().positive().max(1e6)));
export type Rates = z.infer<typeof rates>;
export type Book = { documents: Document[]; changes: Change[]; rates: Rates };
export const emptyBook = (): Book => ({ documents: [], changes: [], rates: {} });
export type Quotes = Record<string, { value: number; asOf: string; source: "Kraken" | "ECB" }>;

export function reportingStart(book: Book) {
  return book.changes.find((c) => c.type === "reporting")?.from;
}

export function accountName(s: Statement) {
  return s.holder ? s.holder + " · " + s.account : s.account;
}
