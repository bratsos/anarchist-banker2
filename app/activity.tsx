import { Toolbar } from "./toolbar.tsx";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowRight, Download, Link2, Search, SlidersHorizontal, X } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { download } from "./api.ts";
import { link, useBook } from "./book.tsx";
import { CategoryReview, SuggestedCategories } from "./review.tsx";
import { Mark, TransferMark } from "./marks.tsx";
import { EntryDetail } from "./entry.tsx";
import { transactionCsv } from "../core/export.ts";
import { day } from "../core/model.ts";
import { receipts } from "../core/ledger.ts";
import type { Filter } from "../core/ledger.ts";
import { money, periodName, shortDate } from "../core/money.ts";

const scopes = {
  asset: "Asset purchases",
  net: "Income & spending",
  expense: "Spending",
  purchases: "Purchases",
  refunds: "Refunds",
  income: "Income",
  transfer: "Transfers",
  paired: "Matched",
  unmatched: "Unpaired",
  review: "Review",
  suggested: "Suggested categories",
  missing: "Missing rates",
  ignored: "Excluded",
};
const movements = {
  "top-up": "Top-ups",
  payment: "Card payments",
  exchange: "Currency exchanges",
  internal: "Internal moves",
  transfer: "Other transfers",
  funding: "Broker transfers",
};
const keys = [
  "scope",
  "account",
  "institution",
  "group",
  "category",
  "period",
  "q",
  "currency",
  "document",
  "gap",
  "route",
  "movement",
  "id",
  "from",
  "to",
] as const;
const unit = new Intl.NumberFormat("en");
function options(values: string[]) {
  return [...new Set(values)].sort().map((value) => (
    <option key={value} value={value}>
      {value}
    </option>
  ));
}

export default function Activity() {
  const { book, ledger } = useBook();
  const [search, setSearch] = useSearchParams();
  const [selected, inspect] = useState("");
  const [limit, setLimit] = useState(50);
  const [open, toggle] = useState(false);
  const [sort, setSort] = useState("date");
  const filter: Filter = Object.fromEntries(keys.filter((k) => search.get(k)).map((k) => [k, search.get(k)]));
  if (filter.scope && !Object.hasOwn(scopes, filter.scope)) delete filter.scope;
  if (filter.movement && !Object.hasOwn(movements, filter.movement)) delete filter.movement;
  if (
    filter.period &&
    !day.safeParse(filter.period).success &&
    !/^\d{4}(-(?:0[1-9]|1[0-2]))?$/.test(filter.period)
  )
    delete filter.period;
  const { scope, account, category, period, currency } = filter;
  function apply(next: Filter, replace = false) {
    const query = new URLSearchParams(link(next).split("?")[1] ?? "");
    setLimit(50);
    setSearch(query, { replace });
  }
  function update(key: keyof Filter, value: string) {
    apply({ ...filter, [key]: value }, key === "q");
  }
  const rows = receipts(ledger, filter);
  const seen = new Set<string>();
  const pairs = scope === "paired";
  const shown = pairs
    ? rows.filter((row) => {
        if (!row.pair || seen.has(row.pair)) return false;
        seen.add(row.id);
        return true;
      })
    : [...rows];
  if (sort === "oldest") shown.reverse();
  if (sort === "amount") shown.sort((a, b) => Math.abs(b.chf ?? 0) - Math.abs(a.chf ?? 0));
  const total = rows.reduce((n, r) => n + (currency ? r.cents : (r.chf ?? 0)), 0);
  const outgoing = scope === "expense" || scope === "purchases" || scope === "asset";
  const showTotal = outgoing || scope === "income" || scope === "refunds" || scope === "net";
  const source = book.documents.find((d) => d.id === filter.document);
  const start = source ? undefined : ledger.start;
  const records = source ? ledger.allRows.filter((r) => r.sources.includes(source.id)) : ledger.rows;
  const periods = [...new Set(records.map((r) => r.date.slice(0, 7)))].sort().reverse();
  const years = [...new Set(periods.map((m) => m.slice(0, 4)))];
  const active = ledger.byId.get(selected);
  const basic = {
    period: period && periodName(period, start),
    scope: scope && scopes[scope],
    account,
    category,
    currency,
  };
  const extra = {
    institution: filter.institution,
    group: filter.group,
    route: filter.route,
    document: source?.filename || "Source",
    id: "Single transaction",
    gap: "Transfer group",
    movement: filter.movement && movements[filter.movement],
    from: "From " + filter.from,
    to: "Until " + filter.to,
  };
  const chips = Object.entries({ ...basic, ...extra }).filter(([k]) => search.get(k));
  return (
    <div className="stack">
      <Toolbar title="Transactions">
        <Button
          variant="outline"
          disabled={!rows.length}
          onClick={() =>
            download("transactions-" + (period || "all") + ".csv", transactionCsv(rows), "text/csv")
          }
        >
          <Download />
          CSV
        </Button>
      </Toolbar>
      <div className="filters" data-open={open}>
        <Button
          className="show-filters"
          variant="outline"
          onClick={() => toggle(!open)}
          aria-expanded={open}
          aria-controls="refine"
        >
          <SlidersHorizontal />
          Filters
        </Button>
        <div className="search">
          <Search />
          <Input
            id="search"
            type="search"
            aria-label="Search transactions"
            placeholder="Search"
            value={filter.q ?? ""}
            onChange={(e) => update("q", e.target.value)}
          />
        </div>
        <div id="refine">
          <select aria-label="Period" value={period ?? ""} onChange={(e) => update("period", e.target.value)}>
            <option value="">{start ? "Since " + periodName(start.slice(0, 7)) : "All dates"}</option>
            {period && !years.includes(period) && !periods.includes(period) && (
              <option value={period}>{periodName(period)}</option>
            )}
            {years.map((y) => (
              <optgroup key={y} label={y}>
                {(!start || y + "-01-01" >= start || y === period) && (
                  <option value={y}>{periodName(y, start)}</option>
                )}
                {periods
                  .filter((m) => m.startsWith(y))
                  .map((m) => (
                    <option value={m} key={m}>
                      {periodName(m)}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
          <select aria-label="Show" value={scope ?? ""} onChange={(e) => update("scope", e.target.value)}>
            <option value="">All types</option>
            {Object.entries(scopes).map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
          <select
            aria-label="Account"
            value={account ?? ""}
            onChange={(e) => update("account", e.target.value)}
          >
            <option value="">All accounts</option>
            {options(records.map((r) => r.account))}
          </select>
          <select
            aria-label="Category"
            value={category ?? ""}
            onChange={(e) => update("category", e.target.value)}
          >
            <option value="">All categories</option>
            {options(records.filter((r) => !filter.group || r.group === filter.group).map((r) => r.category))}
          </select>
          <select
            aria-label="Currency"
            value={currency ?? ""}
            onChange={(e) => update("currency", e.target.value)}
          >
            <option value="">Currencies</option>
            {options(records.map((r) => r.currency))}
          </select>
        </div>
        {!!search.size && (
          <Button className="clear" variant="ghost" onClick={() => apply({})}>
            <X />
            Clear
          </Button>
        )}
      </div>
      {chips.length > 0 && (
        <div className="applied">
          {chips.map(([key, name]) => (
            <button
              className={Object.hasOwn(basic, key) ? "chip compact-filter" : "chip"}
              key={key}
              onClick={() => {
                const next = new URLSearchParams(search);
                next.delete(key);
                setSearch(next);
              }}
            >
              {name}
              <X />
            </button>
          ))}
        </div>
      )}
      <CategoryReview rows={shown} filter={filter} />
      {account && ledger.rows.some((r) => r.account === account && r.kind === "broker") && (
        <Link className="with-icon text-link" to="/wealth">
          See holdings and account value <ArrowRight />
        </Link>
      )}
      <section className="panel activity">
        <div className="section-title">
          <h2>
            {unit.format(shown.length)}{" "}
            {pairs ? (shown.length === 1 ? "pair" : "pairs") : shown.length === 1 ? "entry" : "entries"}
          </h2>
          <div className="split session-actions">
            {showTotal ? (
              <strong className="num">{money(outgoing ? -total : total, currency)}</strong>
            ) : (
              <Link className="with-icon" to={"/transfers" + (period ? "?period=" + period : "")}>
                Transfer check
                <ArrowRight />
              </Link>
            )}{" "}
            <select className="sort" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="date">Newest</option>
              <option value="oldest">Oldest</option>
              <option value="amount">Largest</option>
            </select>
          </div>
        </div>
        {pairs && (
          <p className="muted">
            Open a pair to inspect either side. CSV includes each entry that matches your filters.
          </p>
        )}
        {scope === "suggested" && <SuggestedCategories rows={shown} />}
        {scope === "asset" && (
          <p className="muted">
            Money moved into or out of assets. It stays outside ordinary income and spending. Account balances
            determine net worth.
          </p>
        )}
        {scope === "unmatched" && rows.length > 0 && (
          <p className="note">
            These entries are excluded from spending and income. Open one to match it or change its type.
          </p>
        )}
        {scope === "missing" && (
          <Link className="note block" to="/settings#data">
            These entries are outside the CHF totals. Refresh rates in Settings →
          </Link>
        )}
        {shown.length === 0 && (
          <p className="muted">
            No entries match.{" "}
            {search.size > 0 ? (
              <button className="text-link" onClick={() => apply({})}>
                Clear filters
              </button>
            ) : (
              <Link className="text-link" to="/files">
                Import statements
              </Link>
            )}
          </p>
        )}
        {shown.slice(0, limit).map((row) => {
          const other = row.pair ? ledger.byId.get(row.pair) : undefined;
          const debit = pairs && other && row.cents > 0 ? other : row;
          const credit = pairs && other && row.cents < 0 ? other : row;
          return (
            <button
              className="receipt"
              data-pair={pairs || undefined}
              key={row.id}
              onClick={() => inspect(debit.id)}
            >
              <span className="receipt-day">
                {shortDate(debit.date)}
                <small>{debit.date.slice(0, 4)}</small>
              </span>
              {pairs ? (
                <TransferMark from={debit} to={credit} />
              ) : (
                <Mark name={row.merchant || row.description} category={row.category} size={29} />
              )}
              <span className="receipt-name">
                {pairs ? (
                  <>
                    <strong>
                      {debit.account}
                      <span> → {credit.account}</span>
                    </strong>
                    {debit.date !== credit.date && <small>Received {shortDate(credit.date, true)}</small>}
                  </>
                ) : (
                  <>
                    <strong>{row.merchant || row.description}</strong>
                    <small>
                      {row.account}
                      {row.product && row.product !== "Current" && (
                        <span className="product"> · {row.product}</span>
                      )}
                      <span className="compact-cat"> · {row.category}</span>
                    </small>
                  </>
                )}
              </span>
              <span className="receipt-kind">
                {other && <Link2 className="subicon" aria-label="Matched" />}
                {debit.category}
              </span>
              <span className="num" data-flow={row.ignored ? "ignored" : row.flow}>
                {money(debit.cents, debit.currency)}
                {pairs ? (
                  <small>+{money(credit.cents, credit.currency)}</small>
                ) : (
                  debit.currency !== "CHF" && <small>{money(debit.chf)}</small>
                )}
                {!pairs && row.flow === "transfer" && <small>{other ? "Matched" : "Unpaired"}</small>}
              </span>
            </button>
          );
        })}
        {shown.length > limit && (
          <Button className="w-full mt-4" variant="outline" onClick={() => setLimit(limit + 100)}>
            Show more · {unit.format(shown.length - limit)} left
          </Button>
        )}
      </section>
      {active && (
        <EntryDetail
          range={{ period, from: filter.from, to: filter.to }}
          key={selected}
          row={active}
          close={() => inspect("")}
        />
      )}
    </div>
  );
}
