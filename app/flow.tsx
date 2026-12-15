import { useState } from "react";
import { Link } from "react-router";
import { receipts } from "../core/ledger.ts";
import { money } from "../core/money.ts";
import { link, useBook } from "./book.tsx";

type Group = { total: number; categories: Map<string, number> };
const largestFirst = (values: Map<string, number>) => [...values].sort((a, b) => b[1] - a[1]);

export default function MoneyFlow({ period }: { period: string }) {
  const { ledger } = useBook();
  const accounts = new Map<string, Group>();
  const totals = new Map<string, number>();
  const purchases = receipts(ledger, { period, scope: "purchases" });
  const refunds = receipts(ledger, { period, scope: "refunds" }).reduce((n, r) => n + (r.chf ?? 0), 0);
  let gross = 0;
  for (const row of purchases) {
    const amount = -(row.chf ?? 0);
    gross += amount;
    totals.set(row.group, (totals.get(row.group) ?? 0) + amount);
    const grouped = accounts.get(row.account) ?? { total: 0, categories: new Map<string, number>() };
    grouped.total += amount;
    grouped.categories.set(row.group, (grouped.categories.get(row.group) ?? 0) + amount);
    accounts.set(row.account, grouped);
  }
  if (!gross && !refunds) return <p className="muted">No purchases or refunds in this period.</p>;
  const groups = [...accounts].sort((a, b) => b[1].total - a[1].total);
  return (
    <div className="money-flow stack">
      <p className="muted">
        <Link className="text-link" to={link({ period, scope: "purchases" })}>
          {money(gross)} in purchases
        </Link>
        {refunds > 0 && (
          <>
            {" "}
            less{" "}
            <Link className="text-link" to={link({ period, scope: "refunds" })}>
              {money(refunds)} in refunds and credits
            </Link>
          </>
        )}
      </p>
      {gross > 0 && <Routes groups={groups} totals={totals} period={period} />}
      <div className="flow-list">
        {groups.map(([account, { total, categories }]) => (
          <details className="account-flow" key={account}>
            <summary>
              <span className="flex justify-between gap-2">
                <strong>{account}</strong>
                <span className="num">{money(total)}</span>
              </span>
              <span className="track">
                <i style={{ width: (100 * total) / gross + "%" }} />
              </span>
            </summary>
            {largestFirst(categories).map(([group, cents]) => (
              <Link
                key={group}
                className="line justify-between"
                to={link({ period, scope: "purchases", account, group })}
              >
                {group}
                <span className="num">{money(cents)}</span>
              </Link>
            ))}
          </details>
        ))}
      </div>
    </div>
  );
}

// One horizontal lane per account. Sum the outgoing ribbons before drawing
// either side so the width carries the same meaning at both ends.
function Routes({
  groups,
  totals,
  period,
}: {
  groups: [string, Group][];
  totals: Map<string, number>;
  period: string;
}) {
  const [focused, setFocus] = useState("");
  const categories = largestFirst(totals).slice(0, 7);
  const rest = largestFirst(totals)
    .slice(7)
    .reduce((n, [, v]) => n + v, 0);
  if (rest) categories.push(["", rest]);
  const height = Math.max(groups.length, categories.length) * 54;
  const scale = 36 / Math.max(...groups.map(([, g]) => g.total), ...categories.map(([, n]) => n));
  const mid = (i: number, n: number) => ((i + 0.5) * height) / n;
  const right = categories.map(([, n], i) => mid(i, categories.length) - (n * scale) / 2);
  const links = groups.flatMap(([account, g], i) => {
    let left = mid(i, groups.length) - (g.total * scale) / 2;
    const amounts = categories.map(([name]) => g.categories.get(name) ?? 0);
    if (rest) amounts[amounts.length - 1] = g.total - amounts.slice(0, -1).reduce((a, b) => a + b, 0);
    return amounts.flatMap((value, j) => {
      if (!value) return [];
      const size = value * scale;
      const y = left + size / 2,
        end = right[j] + size / 2;
      left += size;
      right[j] += size;
      return [{ i, j, y, end, size, account, group: categories[j][0], value }];
    });
  });
  function side(records: [string, number][], by: "account" | "group") {
    return (
      <div className="ribbon-labels">
        {records.map(([name, value], i) => {
          const id = by + i;
          const text = (
            <>
              <span>{name || "Other categories"}</span>
              <small>{money(value)}</small>
            </>
          );
          return name ? (
            <Link
              to={link({ period, scope: "purchases", [by]: name })}
              key={id}
              onFocus={() => setFocus(id)}
              onBlur={() => setFocus("")}
              onMouseEnter={() => setFocus(id)}
            >
              {text}
            </Link>
          ) : (
            <span key={id} onMouseEnter={() => setFocus(id)}>
              {text}
            </span>
          );
        })}
      </div>
    );
  }
  return (
    <div className="ribbons" onMouseLeave={() => setFocus("")}>
      {side(
        groups.map(([n, g]) => [n, g.total]),
        "account",
      )}
      <svg
        aria-label="Purchases by account and category"
        role="img"
        viewBox={"0 0 180 " + height}
        preserveAspectRatio="none"
        style={{ height }}
      >
        {links.map(({ i, j, y, end, size, account, group, value }) => (
          <path
            key={i + "-" + j}
            d={`M0 ${y} C90 ${y} 90 ${end} 180 ${end}`}
            fill="none"
            stroke={"var(--series-" + (j % 4) + ")"}
            strokeWidth={Math.max(size, 0.7)}
            opacity={!focused ? 0.62 : focused === "account" + i || focused === "group" + j ? 1 : 0.08}
          >
            <title>
              {account} → {group || "Other categories"} · {money(value)}
            </title>
          </path>
        ))}
      </svg>
      {side(categories, "group")}
    </div>
  );
}
