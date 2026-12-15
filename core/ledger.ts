import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { accountName, reportingStart } from "./model.ts";
import type { Book, Change, Document, Flow, Posting, Snapshot, Statement } from "./model.ts";
import { convert, rateOn, months } from "./money.ts";
import { productTime, settledMonth } from "./revolut.ts";

export function normalized(text: string) {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

export function digest(value: unknown) {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))));
}

export type Entry = Posting & {
  id: string;
  account: string;
  holder?: string;
  kind: Statement["kind"];
  currency: string;
  chf: number | null;
  sources: string[];
  cashSource?: string;
  pair?: string;
  manual?: boolean;
  ignored?: boolean;
  ambiguous?: boolean;
  group: string;
  originalCategory: string;
  note?: string;
  suggested?: boolean;
  reviewed?: boolean;
};
export type Pair = [Entry, Entry];
export type Ledger = ReturnType<typeof makeLedger>;
export type Filter = {
  period?: string;
  scope?:
    | Flow
    | "net"
    | "purchases"
    | "refunds"
    | "unmatched"
    | "review"
    | "ignored"
    | "missing"
    | "paired"
    | "suggested";
  account?: string;
  institution?: string;
  group?: string;
  category?: string;
  q?: string;
  document?: string;
  id?: string;
  currency?: string;
  from?: string;
  to?: string;
  gap?: string;
  route?: string;
  movement?: Posting["movement"];
};

// A display name added to an old holding must not turn it into a new statement.
function financialSnapshot(snapshot: Snapshot) {
  if (!snapshot.positions?.some((p) => p.instrumentName)) return snapshot;
  return { ...snapshot, positions: snapshot.positions.map((p) => ({ ...p, instrumentName: undefined })) };
}

export function documentId(s: Statement) {
  // Keep the original identifiers when a newer reader can also recover
  // the converted amount or the full payee on a continuation line.
  let entries = s.entries;
  if (s.kind === "card" && entries.some((r) => r.originalAmount))
    entries = entries.map((r) => ({ ...r, originalAmount: undefined }));
  if (!s.balance && s.kind === "bank" && s.account.startsWith("ABS …"))
    entries = entries.map((r) =>
      r.merchant?.startsWith(r.description) && r.reference === "ABS " + normalized(r.description)
        ? { ...r, merchant: r.description }
        : r,
    );
  return digest({
    ...s,
    holder: s.manual ? s.holder : undefined,
    entries,
    balance: s.balance && financialSnapshot(s.balance),
    flex: s.flex && { ...s.flex, history: s.flex.history.map(financialSnapshot) },
  });
}

// One ordering for corrections in the transaction list and the portfolio.
// Old backups only have a masked number. Keep that name unless two different
// IBKR account IDs actually share it, then qualify each without exposing the ID.
export function sources(documents: Document[]) {
  const ordered = [...new Map(documents.map((d) => [d.id, d])).values()].sort(
    (a, b) =>
      (b.statement.flex ? (b.statement.balance?.date ?? "") : "").localeCompare(
        a.statement.flex ? (a.statement.balance?.date ?? "") : "",
      ) ||
      Number(!!b.statement.flex?.automatic) - Number(!!a.statement.flex?.automatic) ||
      (a.statement.flex && b.statement.flex ? b.imported - a.imported : 0) ||
      a.id.localeCompare(b.id),
  );
  const brokers = new Map<string, Set<string>>();
  for (const { statement: s } of ordered) {
    if (!s.brokerId) continue;
    const ids = brokers.get(s.account) ?? new Set<string>();
    ids.add(s.brokerId);
    brokers.set(s.account, ids);
  }
  return ordered.map((d) => {
    const s = d.statement;
    if (s.kind !== "broker" || (brokers.get(s.account)?.size ?? 0) < 2) return d;
    return { ...d, statement: { ...s, account: s.account + " · " + (s.brokerId?.slice(0, 6) ?? "older report") } };
  });
}

// A receipt has seconds and a receipt number. The workbook has minutes
// and its own bank reference. Neither timestamp nor the amount alone proves a match.
function reconcileNbg(rows: Entry[], combine: (target: Entry, copy: Entry) => void) {
  const fees = rows.filter((r) => r.reference?.endsWith("/fee"));
  const payments = rows.filter((r) => !r.reference?.endsWith("/fee"));
  const wires = payments.filter((r) => r.reference?.startsWith("NBG "));
  const receipts = payments.filter((r) => !r.reference?.startsWith("NBG "));
  const related = (receipt: Entry, wire: Entry) => {
    if (receipt.cents !== wire.cents || receipt.sources.some((id) => wire.sources.includes(id))) return false;
    const id = receipt.reference;
    return (
      (id && id.length >= 6 && (wire.reference?.includes(id) || wire.description.includes(id))) ||
      (wire.merchant && normalized(wire.merchant) === normalized(receipt.description))
    );
  };
  for (const receipt of receipts) {
    const candidates = wires.filter((w) => related(receipt, w));
    const wire = candidates[0];
    if (candidates.length !== 1 || receipts.filter((r) => related(r, wire)).length !== 1) continue;
    const charges = (p: Entry) => fees.filter((f) => f.reference === p.reference + "/fee");
    const a = charges(receipt),
      b = charges(wire);
    if (a.length !== b.length || a.length > 1 || a[0]?.cents !== b[0]?.cents) continue;
    combine(receipt, wire);
    if (a.length) combine(a[0], b[0]);
  }
}

function entries(documents: Document[], rates: Book["rates"], changes: Change[]) {
  const unique = new Map<string, Entry>();
  const nbg = new Map<string, Entry[]>();
  const variants = new Map<string, { exact: Entry[]; approximate: Entry[] }>();
  const edited = new Set(changes.flatMap((c) => (c.type === "pair" ? [c.id, c.other] : [c.id])));

  function merge(target: Entry, other: Posting, sources: string[]) {
    target.sources.push(...sources);
    target.merchant ||= other.merchant;
    if (other.originalAmount) target.originalAmount ??= other.originalAmount;
    if (target.category === "Uncategorised") target.category = target.originalCategory = other.category;
  }

  function combine(best: Entry, row: Entry) {
    merge(best, row, row.sources);
    unique.delete(row.id);
    // A decision on the first source still belongs to the combined entry.
    if (edited.has(row.id) && !edited.has(best.id)) {
      unique.delete(best.id);
      best.id = row.id;
      unique.set(best.id, best);
    }
  }

  for (const { statement, id: source } of documents) {
    const { holder, kind } = statement;
    const account = accountName(statement);
    const seen = new Map<string, number>();
    for (const row of statement.entries) {
      const currency = row.currency ?? statement.currency;
      const description = normalized(row.description);
      const wallet = kind === "wallet" && !!row.reference;
      const funding = kind === "broker" && (row.movement === "funding" || row.category === "Fees & interest");
      // A row with a timestamp, card suffix or bank reference has a stable identity.
      // The occurrence count is local to THIS file, never the order of uploaded files.
      const detail = wallet
        ? row.time && row.date + "T" + row.time
        : kind === "card"
          ? row.product
          : row.reference;
      const family = [kind, account, currency];
      const base = wallet ? [...family, row.product, row.reference] : [...family, row.date, row.time, row.cents];
      const key = JSON.stringify([
        ...base,
        detail,
        detail && (wallet || funding || kind === "bank") ? null : description,
      ]);
      const count = (seen.get(key) ?? 0) + 1;
      seen.set(key, count);
      const id = statement.manual
        ? digest(["cash", statement.manual])
        : statement.flex && row.reference
          ? digest(["flex", statement.brokerId ?? account, row.reference])
          : digest([key, count]);
      const existing = unique.get(id);
      if (existing) {
        merge(existing, row, [source]);
        continue;
      }
      const chf = currency === "CHF" ? row.cents : convert(row.cents, rateOn(rates, currency, row.date)?.rate);
      const item: Entry = {
        ...row,
        id,
        account,
        holder,
        kind,
        currency,
        chf,
        sources: [source],
        cashSource: statement.manual ? source : undefined,
        originalCategory: row.category,
        group: row.category,
      };
      unique.set(id, item);
      if (
        kind === "bank" &&
        statement.account.startsWith("NBG …") &&
        row.time &&
        row.reference &&
        row.cents < 0
      ) {
        const stamp = JSON.stringify([...family, row.date, row.time.slice(0, 5)]);
        const batch = nbg.get(stamp) ?? [];
        batch.push(item);
        nbg.set(stamp, batch);
      }
      if (!wallet && !funding && kind !== "card" && kind !== "bank") continue;
      // Flex identifies the movement by transaction ID. A printed statement
      // can name that same payment differently and has no ID.
      // ABS prints full names in different orders in its PDF and workbook.
      // Keep all name tokens and only reconcile across the two formats.
      const abs =
        kind === "bank" && statement.account.startsWith("ABS …") && row.reference?.startsWith("ABS ");
      const name =
        abs && row.merchant ? row.merchant.split(/\s+/).map(normalized).filter(Boolean).sort() : description;
      const bucket = JSON.stringify(wallet ? base : [...base, funding ? row.movement : name]);
      const group = variants.get(bucket) ?? { exact: [], approximate: [] };
      // ABS PDFs print a closing balance. Only the spreadsheets have a
      // running series from which the opening is calculated.
      const printed = statement.balance && statement.balance.opening === undefined;
      if (abs ? printed : detail) group.exact.push(item);
      else group.approximate.push(item);
      variants.set(bucket, group);
    }
  }

  // Reconcile less detailed exports one-to-one. A wallet can hit the same balance
  // more than once in a day. Match names first, before allowing a posted name to differ.
  for (const { exact, approximate } of variants.values()) {
    if (!exact.length || !approximate.length) continue;
    exact.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? ""));
    for (const requireName of [true, false]) {
      for (const row of approximate) {
        if (!unique.has(row.id)) continue;
        const index = exact.findIndex(
          (r) =>
            (!requireName || normalized(r.description) === normalized(row.description)) &&
            !row.sources.some((source) => r.sources.includes(source)),
        );
        if (index < 0) continue;
        const best = exact[index];
        // A single Flex ID can also occur in both a PDF and an Activity CSV.
        // The source intersection above limits it to one row per file.
        if (best.kind !== "broker") exact.splice(index, 1);
        combine(best, row);
      }
    }
  }
  for (const batch of nbg.values()) reconcileNbg(batch, combine);
  return unique;
}

function eligible(a: Entry, b: Entry) {
  return a.cents < 0 && b.cents > 0 && a.account !== b.account && !a.ignored && !b.ignored && !a.pair && !b.pair;
}

function cardIssuer(row: Entry) {
  const issuer = row.description.match(/\b(swisscard|cembra)\b/i)?.[1]?.toLowerCase();
  return issuer && issuer[0].toUpperCase() + issuer.slice(1);
}

// A CHF card bill can show the exact EUR amount credited to a wallet.
// Never infer that amount from a daily conversion rate.
function transferAmount(row: Entry) {
  return row.originalAmount ?? row;
}

function distance(a: Entry, b: Entry): number | null {
  if (a.holder !== b.holder || !a.movement || a.movement !== b.movement) return null;
  if (a.movement === "internal") {
    return a.kind === "wallet" &&
      b.kind === "wallet" &&
      a.account === b.account &&
      a.currency === b.currency &&
      a.cents === -b.cents &&
      a.date === b.date &&
      a.time &&
      a.time === b.time &&
      normalized(a.description) === normalized(b.description)
      ? 0
      : null;
  }
  if (!eligible(a, b)) return null;
  if (a.movement === "exchange") {
    // Both currency exports share the initiation time. A daily FX rate cannot prove a trade.
    return a.kind === "wallet" &&
      b.kind === "wallet" &&
      a.currency !== b.currency &&
      a.date === b.date &&
      a.time &&
      a.time === b.time &&
      normalized(a.description) === normalized(b.description) &&
      normalized(a.description).endsWith(b.currency)
      ? 0
      : null;
  }
  const amount = transferAmount(a);
  if (amount.currency !== b.currency || Math.abs(amount.cents) !== b.cents) return null;
  const days = Math.abs(Date.parse(a.date) - Date.parse(b.date)) / 86400000;
  if (days > 5) return null;
  switch (a.movement) {
    case "payment": {
      if (a.kind !== "bank" || b.kind !== "card") return null;
      const issuer = cardIssuer(a);
      return !issuer || normalized(b.account).includes(normalized(issuer)) ? days : null;
    }
    case "top-up":
      return (a.kind === "bank" || a.kind === "card") && b.kind === "wallet" ? days : null;
    case "funding":
      return [a.kind, b.kind].includes("broker") && [a.kind, b.kind].includes("bank") ? days : null;
    case "transfer": {
      if (a.kind === "bank" && b.kind === "bank" && !days) {
        const to = a.description.match(/^Transfer to (.+)/i)?.[1];
        const from = b.description.match(/^Transfer from (.+)/i)?.[1];
        const isAccount = (name: string | undefined, account: string) =>
          !name || normalized(name) === normalized(account.split(" · ").at(-1) ?? "");
        return isAccount(to, b.account) && isAccount(from, a.account) ? 0 : null;
      }
      const toBank =
        a.kind === "wallet" &&
        b.kind === "bank" &&
        /^To /i.test(a.description) &&
        /^Revolut Bank\b/i.test(b.merchant ?? b.description);
      const toWallet =
        a.kind === "bank" &&
        b.kind === "wallet" &&
        /^Revolut Bank\b/i.test(a.merchant ?? a.description) &&
        /^From /i.test(b.description);
      return toBank || toWallet ? days : null;
    }
  }
}

function match(rows: Map<string, Entry>, changes: Change[]) {
  const blocked = new Set(changes.filter((c) => c.type === "unpair").map((c) => c.id));
  const pairs: Pair[] = [];
  function link(a: Entry, b: Entry, manual: boolean) {
    a.pair = b.id;
    b.pair = a.id;
    a.manual = b.manual = manual;
    a.flow = b.flow = "transfer";
    pairs.push([a, b]);
  }
  for (const c of changes) {
    if (c.type !== "pair") continue;
    const a = rows.get(c.id),
      b = rows.get(c.other);
    if (a && b && eligible(a, b) && (a.currency !== b.currency || a.cents === -b.cents)) link(a, b, true);
  }
  const candidates = [...rows.values()].filter(
    (r) => r.movement && !r.pair && !r.ignored && r.flow === "transfer" && !blocked.has(r.id),
  );
  const incoming = new Map<string, Entry[]>();
  const key = (r: Entry) => {
    const amount = transferAmount(r);
    return r.movement === "exchange"
      ? r.date + "T" + r.time
      : r.movement + amount.currency + Math.abs(amount.cents);
  };
  for (const r of candidates) {
    if (r.cents <= 0) continue;
    const k = key(r);
    const list = incoming.get(k) ?? [];
    list.push(r);
    incoming.set(k, list);
  }
  // Prefer the nearest documented counterpart only when BOTH sides have a unique best choice.
  // A tie remains unresolved even when arbitrary IDs or file order could break it.
  const best = new Map<Entry, { days: number; partner: Entry | null }>();
  function consider(a: Entry, b: Entry, days: number) {
    const previous = best.get(a);
    if (!previous || days < previous.days) best.set(a, { days, partner: b });
    else if (days === previous.days) previous.partner = null;
  }
  for (const a of candidates) {
    if (a.cents >= 0) continue;
    for (const b of incoming.get(key(a)) ?? []) {
      const days = distance(a, b);
      if (days === null) continue;
      consider(a, b, days);
      consider(b, a, days);
    }
  }
  for (const [a, { partner: b }] of best) {
    if (a.cents < 0 && b && best.get(b)?.partner === a) link(a, b, false);
  }
  for (const [r, choice] of best) if (!r.pair && !choice.partner?.pair) r.ambiguous = true;
  return pairs;
}

export function canUseRule(row: Entry) {
  // A transfer and its separately posted fee can have the same payee text.
  return !row.pair && row.originalCategory !== "Fees & interest" && (!row.movement || row.movement === "transfer");
}

export function categoryRule(changes: Change[], name: string) {
  const key = name.trim().toLowerCase();
  return changes
    .filter((c) => c.type === "category")
    .find((c) => c.id.toLowerCase() === key || c.rename?.toLowerCase() === key);
}

export function makeLedger(book: Book) {
  const { changes, rates } = book;
  const docs = sources(book.documents);
  const byId = entries(docs, rates, changes);
  // Some banks print family name first. Compare full name tokens, keeping the holder boundary.
  function person(name: string, holder?: string) {
    const words = name.trim().split(/\s+/).map(normalized).filter(Boolean).sort();
    return words.length > 1 ? JSON.stringify([holder, words]) : null;
  }
  const owners = new Set(docs.flatMap(({ statement: s }) => (s.ownerName ? [person(s.ownerName, s.holder)] : [])));
  const labels = new Map(changes.filter((c) => c.type === "label").map((c) => [c.id, c]));
  const ignored = new Set(changes.filter((c) => c.type === "exclude").map((c) => c.id));
  const categories = new Map(changes.filter((c) => c.type === "category").map((c) => [c.id, c]));
  const rules = changes
    .filter((c) => c.type === "rule")
    .map((c) => ({ ...c, key: normalized(c.contains) }))
    .filter((c) => c.key)
    .sort((a, b) => b.key.length - a.key.length || a.id.localeCompare(b.id));
  const rows = [...byId.values()].sort(
    (a, b) =>
      b.date.localeCompare(a.date) || (b.time ?? "").localeCompare(a.time ?? "") || a.id.localeCompare(b.id),
  );
  for (const row of rows) {
    row.ignored = ignored.has(row.id);
    const name = row.kind === "bank" && row.merchant && person(row.merchant, row.holder);
    if (!row.movement && name && owners.has(name)) {
      row.movement = "transfer";
      row.flow = "transfer";
      row.category = "Between own accounts";
    }
    const label = labels.get(row.id);
    if (label && !label.suggested) {
      row.reviewed = true;
      row.category = label.category;
      row.flow = label.flow;
      row.merchant = label.merchant || row.merchant;
      row.note = label.note;
    }
  }
  const pairs = match(byId, changes);
  for (const row of rows) {
    const label = labels.get(row.id);
    if (canUseRule(row) && (!label || label.suggested)) {
      const text = normalized(row.description + " " + (row.merchant ?? ""));
      const rule = rules.find((r) => text.includes(r.key));
      if (rule) {
        row.reviewed = true;
        row.category = rule.category;
        row.flow = rule.flow;
        row.merchant = rule.merchant || row.merchant;
      } else if (label && !row.movement && row.category === "Uncategorised" && row.flow === label.flow) {
        row.suggested = true;
        row.category = label.category;
      }
    }
    const category = categories.get(row.category);
    row.category = category?.rename || row.category;
    row.group = category?.parent || row.category;
  }
  // Link both sides before applying the household's reporting window. A card
  // payment may straddle the boundary. Sources still open the complete file.
  const start = reportingStart(book);
  return {
    start,
    byId,
    allRows: rows,
    rows: start ? rows.filter((r) => r.date >= start) : rows,
    pairs: start ? pairs.filter(([a, b]) => a.date >= start || b.date >= start) : pairs,
  };
}

export function needsReview(row: Entry) {
  return (
    !row.ignored &&
    !row.pair &&
    (row.chf === null ||
      row.ambiguous ||
      row.category === "Uncategorised" ||
      (row.flow === "transfer" && !row.reviewed && (row.cents < 0 || row.movement === "transfer")))
  );
}

// Use one label for both sides even if a manual match spans months or the
// two sources describe it differently. The source postings stay intact.
export function pairMovement(a: Entry, b: Entry) {
  const debit = a.cents < 0 ? a : b,
    credit = a.cents < 0 ? b : a;
  return debit.movement && debit.movement !== "transfer" ? debit.movement : (credit.movement ?? "transfer");
}

// Match the company behind a product only on an exact payee label. A person's name,
// category or transfer mentioning the product is not a purchase from the company.
export function matchesPayee(row: Entry, key: string) {
  const name = normalized(row.merchant || row.description);
  return name === key || (key === "ANTHROPIC" && row.flow === "expense" && /^(CLAUDE|CLAUDEAI)$/.test(name));
}

export function receipts(ledger: Ledger, filters: Filter) {
  const query = normalized(filters.q ?? "");
  const institution = normalized(filters.institution ?? "");
  const rows = filters.document ? ledger.allRows : ledger.rows;
  return rows.filter((r) => {
    if (r.ignored && filters.scope !== "ignored") return false;
    if (filters.id && r.id !== filters.id) return false;
    if (filters.movement) {
      const partner = filters.scope === "paired" && r.pair ? ledger.byId.get(r.pair) : undefined;
      const movement = partner
        ? pairMovement(r, partner)
        : (r.movement ?? (r.flow === "transfer" ? "transfer" : undefined));
      if (movement !== filters.movement) return false;
    }
    if (filters.route && transferRoute(r) !== filters.route) return false;
    if (filters.gap && (r.pair || r.flow !== "transfer" || gapKey(r) !== filters.gap)) return false;
    if (filters.period && !r.date.startsWith(filters.period)) return false;
    if (filters.from && r.date < filters.from) return false;
    if (filters.to && r.date > filters.to) return false;
    if (filters.account && r.account !== filters.account) return false;
    if (institution && !normalized(r.account).includes(institution)) return false;
    if (filters.currency && r.currency !== filters.currency) return false;
    if (filters.group && r.group !== filters.group) return false;
    if (filters.category && r.category !== filters.category) return false;
    if (filters.document && !r.sources.includes(filters.document)) return false;
    if (
      query &&
      !normalized([r.description, r.merchant, r.category, r.group, r.account].join(" ")).includes(query) &&
      !matchesPayee(r, query)
    )
      return false;
    switch (filters.scope) {
      case "ignored":
        return r.ignored;
      case "review":
        return needsReview(r);
      case "suggested":
        return !!r.suggested;
      case "missing":
        return r.chf === null && r.flow !== "transfer";
      case "unmatched":
        return r.flow === "transfer" && !r.pair;
      case "paired":
        return !!r.pair;
      case "transfer":
        return r.flow === "transfer";
      case "purchases":
        return r.flow === "expense" && (!!filters.currency || r.chf !== null) && r.cents < 0;
      case "refunds":
        return r.flow === "expense" && (!!filters.currency || r.chf !== null) && r.cents > 0;
      case "net":
        return (r.flow === "expense" || r.flow === "income") && (!!filters.currency || r.chf !== null);
      case "asset":
      case "expense":
      case "income":
        return r.flow === filters.scope && (!!filters.currency || r.chf !== null);
      case undefined:
        return true;
    }
  });
}

export function report(ledger: Ledger, period: string) {
  const all = receipts(ledger, { period });
  const charges = receipts(ledger, { period, scope: "expense" });
  const groups = new Map<string, number>();
  const children = new Map<string, Map<string, number>>();
  let spent = 0;
  for (const row of charges) {
    const cents = -(row.chf ?? 0);
    spent += cents;
    groups.set(row.group, (groups.get(row.group) ?? 0) + cents);
    const nest = children.get(row.group) ?? new Map<string, number>();
    nest.set(row.category, (nest.get(row.category) ?? 0) + cents);
    children.set(row.group, nest);
  }
  const categories = Array.from(groups, ([name, cents]) => ({
    name,
    cents,
    children: Array.from(children.get(name) ?? []),
  })).sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name));
  const income = receipts(ledger, { period, scope: "income" }).reduce((s, r) => s + (r.chf ?? 0), 0);
  const assets = receipts(ledger, { period, scope: "asset" }).reduce((n, r) => n - (r.chf ?? 0), 0);
  const unmatched = all.filter((r) => r.flow === "transfer" && !r.pair);
  return {
    period,
    available: !!all.length,
    spent,
    income,
    assets,
    net: income - spent,
    categories,
    count: charges.length,
    missing: all.filter((r) => r.chf === null && r.flow !== "transfer").length,
    unmatched: unmatched.length,
    paired: ledger.pairs.filter((pair) => pair.some((r) => r.date.startsWith(period))).length,
  };
}

function transferRoute(r: Entry) {
  if (r.flow !== "transfer") return;
  if (r.movement === "payment" && r.kind === "bank" && r.cents < 0)
    return r.account + " → " + (cardIssuer(r) || "Credit card");
  if (r.movement === "top-up") return r.cents > 0 ? r.account + " deposits" : r.account + " → Revolut";
  return undefined;
}

// Each denominator comes from a single account. A card load can be present on
// either statement, both or neither. These coverage figures must never be added.
export function transferCoverage(ledger: Ledger, period: string) {
  const groups = new Map<
    string,
    {
      route: string;
      currency: string;
      cents: number;
      total: number;
      matched: number;
      matchedCents: number;
      step: number;
      issuer?: string;
    }
  >();
  for (const r of receipts(ledger, { period, scope: "transfer" })) {
    const route = transferRoute(r);
    if (!route) continue;
    const step = r.movement === "payment" ? 1 : r.cents < 0 ? 2 : 3;
    const key = JSON.stringify([route, r.currency]);
    const item = groups.get(key) ?? {
      route,
      currency: r.currency,
      cents: 0,
      total: 0,
      matched: 0,
      matchedCents: 0,
      step,
      issuer: step === 1 ? cardIssuer(r) : undefined,
    };
    item.total++;
    if (r.pair) {
      item.matched++;
      item.matchedCents += Math.abs(r.cents);
    }
    item.cents += Math.abs(r.cents);
    groups.set(key, item);
  }
  return [...groups.values()].sort(
    (a, b) => a.step - b.step || a.route.localeCompare(b.route) || a.currency.localeCompare(b.currency),
  );
}

// A funding label can be a digital wallet token. Do not treat its last four digits
// as a bank card number. Use it to group missing evidence, never to establish a pair.
function gapKey(row: Entry) {
  const source =
    row.movement === "payment"
      ? cardIssuer(row)
      : row.movement === "top-up" || row.movement === "exchange" || row.movement === "transfer"
        ? normalized(row.description)
        : "";
  return digest([
    row.account,
    row.currency,
    row.movement,
    Math.sign(row.cents),
    source,
    row.kind === "card" ? row.product : undefined,
  ]);
}

export function missingSources(ledger: Ledger, period: string) {
  const gaps = new Map<
    string,
    { id: string; row: Entry; cents: number; count: number; first: string; last: string; review: number }
  >();
  for (const row of receipts(ledger, { period, scope: "unmatched" })) {
    const id = gapKey(row);
    const group = gaps.get(id) ?? { id, row, count: 0, cents: 0, first: row.date, last: row.date, review: 0 };
    if (needsReview(row)) group.review++;
    group.count++;
    group.cents += row.cents;
    group.first = row.date;
    gaps.set(id, group);
  }
  return [...gaps.values()].sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));
}

// Use each wallet’s original currency. A top-up does not establish which
// purchases it paid for, especially after exchanges or a balance carry-over.
const walletLabels = {
  "top-up": "Top-ups",
  exchange: "Exchanges",
  transfer: "Transfers",
  internal: "Internal moves",
  payment: "Card payments",
  funding: "Broker transfers",
  income: "Income",
  asset: "Assets",
  expense: "Spending",
};

// Use whole statements only. Two individually valid exports can have a gap
// between them. Check each pocket separately, including months when it was idle.
function walletProof(rows: Entry[], documents: Document[]) {
  const coverage = new Map<string, number[]>();
  rows.forEach((row, i) => {
    for (const id of row.sources) {
      const indices = coverage.get(id) ?? [];
      indices.push(i);
      coverage.set(id, indices);
    }
  });
  const files = documents.flatMap(({ id, statement: s }) => {
    const indices = coverage.get(id);
    const b = s.balance;
    return indices && indices.length === s.entries.length && b?.opening !== undefined
      ? [{ indices, entries: s.entries, balance: b, opening: b.opening }]
      : [];
  });
  const full = files.filter((f) => f.indices.length === rows.length);
  if (full.length) {
    const {
      opening,
      balance: { cents: closing },
    } = full[0];
    const conflict = full.some((f) => f.opening !== opening || f.balance.cents !== closing);
    return { opening, closing, conflict, statements: 1 };
  }

  // Identical exports cover the same ledger rows. Partial overlaps are fine for
  // spending, but cannot be added together to certify opening and closing balances.
  const parts = new Map(files.map((f) => [f.indices.join(","), f]));
  const indices = [...parts.values()].flatMap((f) => f.indices);
  if (indices.length !== rows.length || new Set(indices).size !== rows.length) return;
  const segments = [...parts.values()].flatMap(({ entries, balance }) => {
    const net = new Map<string, number>();
    for (const entry of entries) {
      const name = entry.product ?? "Current";
      net.set(name, (net.get(name) ?? 0) + entry.cents);
    }
    const products = balance.products ?? [{ name: "Current", date: balance.date, cents: balance.cents }];
    return products.map((p) => ({ ...p, start: p.cents - (net.get(p.name) ?? 0), at: productTime(p) }));
  });
  const pockets = new Map<string, (typeof segments)[number]>();
  let opening = 0,
    gapAfter: string | undefined;
  for (const part of segments.sort((a, b) => a.at.localeCompare(b.at))) {
    const previous = pockets.get(part.name);
    if (!previous) opening += part.start;
    else if (previous.at === part.at) return;
    else if (previous.cents !== part.start) gapAfter ??= previous.date;
    pockets.set(part.name, part);
  }
  const closing = [...pockets.values()].reduce((n, p) => n + p.cents, 0);
  return { opening, closing, conflict: !!gapAfter, gapAfter, statements: parts.size };
}

export function walletSpending(ledger: Ledger, period: string, documents: Document[]) {
  const wallets = new Map<string, Entry[]>();
  for (const r of receipts(ledger, { period })) {
    if (r.kind !== "wallet") continue;
    const key = JSON.stringify([r.account, r.currency]);
    const rows = wallets.get(key) ?? [];
    rows.push(r);
    wallets.set(key, rows);
  }
  return [...wallets.values()]
    .map((rows) => {
      const { account, currency } = rows[0];
      const totals = new Map<keyof typeof walletLabels, { filter: Filter; cents: number; count: number }>();
      for (const row of rows) {
        const movement = row.flow === "transfer" ? (row.movement ?? "transfer") : undefined;
        const key = movement ?? row.flow;
        const filter = { account, currency, scope: row.flow, period, movement };
        const group = totals.get(key) ?? { filter, cents: 0, count: 0 };
        group.cents += row.cents;
        group.count++;
        totals.set(key, group);
      }
      const lines = [...totals]
        .map(([key, line]) => ({ ...line, label: walletLabels[key] }))
        .sort((a, b) => b.cents - a.cents);
      const change = lines.reduce((sum, line) => sum + line.cents, 0);
      // A month can have purchases yet no net change. Balance checks cannot reveal its absence.
      const seen = [...new Set(rows.map(settledMonth).filter((m) => m.startsWith(period)))].sort();
      const gaps = months
        .map((_, i) => period + "-" + String(i + 1).padStart(2, "0"))
        .filter((m) => m > seen[0] && m < seen[seen.length - 1] && !seen.includes(m));
      const proof = walletProof(rows, documents);
      const expenses = totals.get("expense");
      return {
        account,
        currency,
        cents: -(expenses?.cents ?? 0),
        count: expenses?.count ?? 0,
        lines,
        change,
        opening: proof?.opening,
        closing: proof?.closing,
        conflict: proof?.conflict,
        gapAfter: proof?.gapAfter,
        statements: proof?.statements,
        gaps,
      };
    })
    .sort((a, b) => a.account.localeCompare(b.account));
}

export function transferHint(r: Entry, ledger?: Ledger) {
  const credit = r.cents > 0;
  switch (r.movement) {
    case "payment":
      return credit
        ? "Check the bank account that paid this card."
        : "Add statements from " + (cardIssuer(r) ?? "this card issuer") + ".";
    case "top-up": {
      if (!credit)
        return r.product?.startsWith("Additional")
          ? "Check the wallet funded by the additional card."
          : "Add the wallet’s deposit history.";
      if (ledger) {
        const matched = ledger.pairs.filter(
          ([, deposit]) =>
            deposit.movement === "top-up" &&
            deposit.account === r.account &&
            deposit.description === r.description &&
            !deposit.manual,
        );
        const sources = new Set(matched.map(([charge]) => charge.account));
        if (matched.length >= 2 && sources.size === 1)
          return (
            matched.length +
            " deposits with this label matched " +
            matched[0][0].account +
            ". Check that card’s statements first."
          );
      }
      return "Look for the card or bank behind this deposit label.";
    }
    case "exchange":
      return "Check the wallet export in the other currency.";
    case "funding":
      return r.kind === "broker" ? "Check the bank statement." : "Check the broker’s deposits and withdrawals.";
    case "internal":
      return "Check the other pocket or wallet balance.";
    case "transfer":
    case undefined:
      return credit ? "Check whether any receipts were income." : "Check whether any payments were purchases.";
  }
}

export function preferredYear(ledger: Ledger) {
  const years = new Map<string, Set<string>>();
  for (const row of ledger.rows)
    if (!row.ignored) {
      const year = row.date.slice(0, 4);
      const seen = years.get(year) ?? new Set<string>();
      seen.add(row.date.slice(5, 7));
      years.set(year, seen);
    }
  return [...years].sort(([a, m], [b, n]) => n.size - m.size || b.localeCompare(a))[0]?.[0];
}
