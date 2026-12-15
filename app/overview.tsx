import { Toolbar } from "./toolbar.tsx";
import { useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  ArrowDownRight,
  ChartNoAxesColumn,
  ChartSpline,
  ChevronDown,
  X,
  ChevronRight,
  CreditCard,
  ArrowLeftRight,
  Coins,
  Repeat2,
  Files,
  Landmark,
  Wallet,
  Link2,
} from "lucide-react";
import { Link, useSearchParams } from "react-router";
import type { Entry } from "../core/ledger.ts";
import Timeline, { metrics } from "./timeline.tsx";
import type { Metric } from "./timeline.tsx";
import { Mark, transfer, TransferMark } from "./marks.tsx";
import { EntryDetail } from "./entry.tsx";
import "./overview.css";
import {
  pairMovement,
  missingSources,
  receipts,
  report,
  transferCoverage,
  transferHint,
  walletSpending,
} from "../core/ledger.ts";
import { money, months, monthShift, periodBounds, periodName, shortDate } from "../core/money.ts";
import { useBook, usePeriod, link } from "./book.tsx";
import MoneyFlow from "./flow.tsx";
const monthAt = (year: string, index: number) => year + "-" + String(index + 1).padStart(2, "0");
const previous = (period: string) =>
  period.length === 4 ? String(Number(period) - 1) : monthShift(period, -1);

function Coverage({ year }: { year: string }) {
  const { ledger } = useBook();
  const accounts = [...new Set(ledger.rows.filter((r) => !r.ignored).map((r) => r.account))].sort();
  return (
    <section className="panel">
      <div className="section-title">
        <h2>Statement coverage · {year}</h2>
        <Link className="action" to="/files">
          <Files />
          Sources
        </Link>
      </div>
      <p className="muted">A filled month has at least one entry. Check the dates for gaps.</p>
      <div className="coverage">
        <div>
          {months.map((m) => (
            <small key={m}>{m.slice(0, 1)}</small>
          ))}
        </div>
        {accounts.map((account) => {
          const counts = Array<number>(12).fill(0);
          for (const r of receipts(ledger, { period: year, account }))
            counts[Number(r.date.slice(5, 7)) - 1]++;
          return (
            <div key={account}>
              <span>{account}</span>
              {counts.map((n, i) => {
                const caption = account + " · " + months[i] + " · " + n + " entries";
                return n ? (
                  <Link
                    key={i}
                    aria-label={caption}
                    title={caption}
                    to={link({ period: monthAt(year, i), account })}
                  />
                ) : (
                  <i key={i} title={caption} />
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function Transfers() {
  const { ledger, book } = useBook();
  const { period, year, picker } = usePeriod();
  const details = report(ledger, period);
  const groups = missingSources(ledger, period);
  const walletTransfer = (g: (typeof groups)[number]) =>
    g.row.kind === "wallet" && g.row.movement === "transfer";
  const gaps = groups.filter((g) => !walletTransfer(g));
  const recipients = groups.filter(walletTransfer);
  const review = recipients.reduce((n, g) => n + g.review, 0);
  const spending = walletSpending(ledger, period, book.documents);
  const coverage = transferCoverage(ledger, period);
  return (
    <div className="stack transfer-page">
      <Toolbar title="Transfers">{picker}</Toolbar>
      <section className="panel transfer-lead">
        <Link className="split" to={link({ period, scope: "paired" })}>
          <h2>
            <span>{details.paired}</span> matched {details.paired === 1 ? "pair" : "pairs"}
          </h2>
          {details.paired > 0 && (
            <span className="with-icon">
              See both sides <ArrowRight />
            </span>
          )}
        </Link>
        <p className="muted mt-2">
          {details.paired || details.unmatched
            ? "Card payments and top-ups move money between accounts. Purchases and fees count separately."
            : "No transfers found for this period."}
        </p>
        {details.paired > 0 && <TransferKinds period={period} />}
        {details.unmatched > 0 && (
          <Link className="with-icon gap-link mt-4" to={link({ period, scope: "unmatched" })}>
            {details.unmatched} unpaired {details.unmatched === 1 ? "entry" : "entries"} excluded{" "}
            <ArrowRight />
          </Link>
        )}
      </section>
      {!!spending.length && (
        <section className="panel">
          <h2>Spent from wallets</h2>
          {spending.map((w) => {
            const { opening, closing } = w;
            const check = opening !== undefined && closing !== undefined;
            const matches = check && !w.conflict && opening + w.change === closing;
            return (
              <div className="wallet" key={w.account + w.currency}>
                <Link
                  className="line"
                  to={link({ period, account: w.account, currency: w.currency, scope: "expense" })}
                >
                  <Mark name={w.account} category="Account" size={28} />
                  <div className="grow min-w-0">
                    <strong>{w.account}</strong>
                    <small className="block">
                      {w.currency} · {w.count} {w.count === 1 ? "entry" : "entries"}
                    </small>
                  </div>
                  <span className="num">{money(w.cents, w.currency)}</span>
                  <ChevronRight className="subicon" />
                </Link>
                <details className="wallet-balance">
                  <summary>
                    {w.gaps.length
                      ? "Check statement coverage"
                      : matches
                        ? "Balance matches"
                        : check
                          ? "Check the balance"
                          : "See net change"}
                  </summary>
                  {w.gaps.length > 0 && (
                    <p className="note">
                      No settled entries in {w.gaps.map((m) => months[Number(m.slice(5)) - 1]).join(", ")}.
                      Check your exports.
                    </p>
                  )}
                  {check && (
                    <div className="split">
                      <span>Opening balance</span>
                      <strong className="num">{money(opening, w.currency)}</strong>
                    </div>
                  )}
                  {w.lines.map((l) => (
                    <Link key={l.label} className="split" to={link(l.filter)}>
                      <span className="text-link">
                        {l.label} · {l.count}
                      </span>
                      <span className="num">
                        {l.cents > 0 ? "+" : ""}
                        {money(l.cents, w.currency)}
                      </span>
                    </Link>
                  ))}
                  <div className="split border-t pt-3">
                    <span>
                      {!check ? "Net change" : w.gaps.length ? "Last known balance" : "Closing balance"}
                    </span>
                    <strong className="num">{money(w.closing ?? w.change, w.currency)}</strong>
                  </div>
                  {check && !matches && (
                    <p className="note">
                      {w.gapAfter
                        ? "The next opening balance differs after " +
                          shortDate(w.gapAfter, true) +
                          ". Check for missing entries."
                        : "The totals disagree. Compare the original statements."}
                    </p>
                  )}
                  <small>
                    {matches && !w.gaps.length
                      ? (w.statements && w.statements > 1
                          ? "Balances agree across " + w.statements + " statements. "
                          : "These entries explain the change in balance. ") +
                        "Transfers may still need review."
                      : "Each line shows money in minus money out for the selected entries."}
                  </small>
                </details>
              </div>
            );
          })}
          <p className="muted">
            Included in spending. Purchases, refunds and fees can fall in a different month from the top-up.
          </p>
        </section>
      )}
      {!!coverage.length && (
        <details className="panel coverage-check">
          <summary className="split">
            Check card payments and top-ups by statement <ChevronDown />
          </summary>
          <p className="muted mt-2">
            A top-up appears on both statements. The card charge and wallet deposit form one transfer.
          </p>
          {coverage.map((g) => {
            const criteria = { period, route: g.route, currency: g.currency };
            const missing = g.total - g.matched;
            return (
              <div className="match-route" data-complete={!missing} key={g.route + g.currency}>
                <Link className="split" to={link({ ...criteria, scope: "transfer" })}>
                  <strong className="route-account">
                    <Mark category="Account" name={g.route.split(" → ")[0]} size={24} />
                    {g.route}
                  </strong>
                  <span className="num">
                    {g.matched} of {g.total}
                  </span>
                </Link>
                <span className="track">
                  <i style={{ width: (g.matched / g.total) * 100 + "%" }} />
                </span>
                <div className="split">
                  {g.matched > 0 && (
                    <Link to={link({ ...criteria, scope: "paired" })}>
                      {money(g.matchedCents, g.currency)} matched
                    </Link>
                  )}
                  {missing > 0 && (
                    <Link className="gap-link" to={link({ ...criteria, scope: "unmatched" })}>
                      {money(g.cents - g.matchedCents, g.currency)} unpaired <ArrowUpRight />
                    </Link>
                  )}
                </div>
              </div>
            );
          })}
        </details>
      )}
      {groups.length > 0 && (
        <section className="panel">
          <div className="section-title">
            <h2>Missing counterparts</h2>
            <Link className="with-icon" to={link({ period, scope: "unmatched" })}>
              {details.unmatched} entries <ArrowRight />
            </Link>
          </div>
          <p className="note mb-3">
            Excluded from income and spending. A missing card statement can explain both a bank payment and
            wallet deposits. Don’t add these amounts together.
          </p>
          {recipients.length > 0 && (
            <details className="wallet-review">
              <summary>Wallet transfers by recipient · {review ? review + " to check" : "reviewed"}</summary>
              <p className="muted my-2">
                Check whether you bought something or received income. Open an entry to edit it or apply a
                rule.
              </p>
              {recipients.map(({ row: r, id, count, cents, review }) => (
                <Link className="line" key={id} to={link({ period, scope: "unmatched", gap: id })}>
                  <span className="grow min-w-0">
                    <strong>{r.description}</strong>
                    <small className="block">
                      {r.account} · {count} {count === 1 ? "entry" : "entries"}
                      {review ? "" : " · reviewed"}
                    </small>
                  </span>
                  <span className="num">{money(cents, r.currency)}</span>
                  <ChevronRight className="subicon" />
                </Link>
              ))}
            </details>
          )}
          {gaps.map((g) => {
            const r = g.row;
            const label = r.movement === "top-up" || r.movement === "exchange" ? r.description : r.category;
            return (
              <Link key={g.id} className="line" to={link({ period, scope: "unmatched", gap: g.id })}>
                <div className="grow min-w-0">
                  <strong>{label}</strong>
                  <small className="block">
                    {r.account} · {r.kind === "card" && r.product ? r.product + " · " : ""}
                    {g.cents < 0 ? "Out" : "In"} · {shortDate(g.first)}
                    {g.last !== g.first ? " – " + shortDate(g.last) : ""}
                  </small>
                  <p className="muted mt-1">{transferHint(r, ledger)}</p>
                </div>
                <div className="num">
                  {g.count}
                  <small className="block">{money(Math.abs(g.cents), r.currency)}</small>
                </div>
                <ChevronRight className="subicon" />
              </Link>
            );
          })}
        </section>
      )}
      <Coverage year={year} />
    </div>
  );
}

function TransferKinds({ period }: { period: string }) {
  const { ledger } = useBook();
  const routes = [
    { movement: "payment", name: "Card payments", icon: CreditCard },
    { movement: "top-up", name: "Revolut top-ups", icon: Wallet },
    { movement: "funding", name: "Broker transfers", icon: Landmark },
    { movement: "exchange", name: "Currency exchanges", icon: Coins },
    { movement: "internal", name: "Internal moves", icon: Repeat2 },
    { movement: "transfer", name: "Other transfers", icon: ArrowLeftRight },
  ] as const;
  return (
    <div className="transfer-kinds">
      {" "}
      {routes.map(({ movement, name, icon: Icon }) => {
        const count = ledger.pairs.filter(
          (pair) => pairMovement(...pair) === movement && pair.some((r) => r.date.startsWith(period)),
        ).length;
        return (
          count > 0 && (
            <Link key={movement} className="line" to={link({ period, scope: "paired", movement })}>
              <Icon className="subicon" />
              <span className="grow">{name}</span>
              <span className="num">{count}</span>
            </Link>
          )
        );
      })}
    </div>
  );
}

function TransferSummary({ current }: { current: ReturnType<typeof report> }) {
  const { period } = current;
  return (
    <section className="panel">
      <Link className="section-title" to={"/transfers?period=" + period}>
        <h2>Transfers</h2>
        <ArrowUpRight className="subicon" />
      </Link>
      <Link className="split matched" to={link({ period, scope: "paired" })}>
        <span>Matched pairs</span>
        <strong>{current.paired}</strong>
      </Link>
      <TransferKinds period={period} />
      <Link className="line border-t" to={"/transfers?period=" + period}>
        <Link2 className="subicon" />
        <span className="grow">Unpaired entries</span>
        <span className="num">{current.unmatched}</span>
      </Link>
      <p className="muted">
        Transfers stay outside spending.
        {current.unmatched > 0 ? " Check unpaired entries for missing purchases." : ""}
      </p>
    </section>
  );
}

const plain = (n: number) => money(n).replace("CHF ", "");

export function RecentRows({ rows, inspect }: { rows: Entry[]; inspect: (r: Entry) => void }) {
  const { ledger } = useBook();
  const seen = new Set<string>();
  const recent = rows
    .filter((row) => {
      if (row.pair && seen.has(row.pair)) return false;
      seen.add(row.id);
      return true;
    })
    .slice(0, 5);
  return (
    <>
      {recent.map((row) => {
        const other = row.pair && ledger.byId.get(row.pair);
        const pair = other ? transfer(row, other) : undefined;
        const text = pair ? pair.title : row.merchant || row.description;
        const label = pair ? pair.from.account + " → " + pair.to.account : row.category;
        const amount = pair?.from.chf ?? row.chf;
        return (
          <button key={row.id} className="home-row" onClick={() => inspect(row)}>
            {pair ? <TransferMark {...pair} /> : <Mark name={text} category={row.category} />}
            <span className="grow">
              <strong title={text}>{text}</strong>
              <small title={label}>{label}</small>
            </span>
            <small>{shortDate(row.date)}</small>
            <span data-flow={row.flow} className="num">
              {row.flow === "transfer" && <ArrowLeftRight />}
              {amount === null
                ? "—"
                : row.flow === "transfer"
                  ? plain(Math.abs(amount))
                  : (amount > 0 ? "+" : "") + plain(amount)}
            </span>
          </button>
        );
      })}
    </>
  );
}

function Recent({
  rows,
  period,
  group,
  inspect,
}: {
  rows: Entry[];
  period: string;
  group: string;
  inspect: (r: Entry) => void;
}) {
  const { ledger } = useBook();
  const filter = group ? { period, group, scope: "expense" as const } : { period };
  const visible = group ? receipts(ledger, filter) : rows;
  return (
    <section className="recent">
      <div className="home-heading">
        <Link to={link(filter)}>
          <span className="desktop-copy">Recent activity</span>
          <span className="mobile-copy">See all</span>
          <ChevronRight />
        </Link>
        <small>CHF</small>
      </div>
      <RecentRows rows={visible} inspect={inspect} />
      {!visible.length && <p className="muted">No entries in {periodName(period)}.</p>}
    </section>
  );
}

function Categories({
  current,
  group,
  focus,
}: {
  current: ReturnType<typeof report>;
  group: string;
  focus: (s: string) => void;
}) {
  const [all, expand] = useState(false);
  const { categories, period, spent } = current;
  const compact = !all && categories.length > 5;
  const listed = compact ? categories.slice(0, 4) : categories;
  const other = spent - listed.reduce((n, c) => n + c.cents, 0);
  const showPercent = spent > 0 && categories.every((c) => c.cents >= 0);
  const shade = (i: number) => "var(--series-" + Math.min(i, 5) + ")";
  function data(cents: number) {
    return (
      <>
        {showPercent && <small>{Math.round((cents / spent) * 100)}%</small>}
        <span className="num">{plain(cents)}</span>
      </>
    );
  }
  return (
    <section className="categories">
      <div className="home-heading">
        <button onClick={() => expand(!all)} aria-expanded={all}>
          <span className="desktop-copy">Categories</span>
          <span className="mobile-copy">{all ? "Show fewer" : "Show all"}</span>
          {all ? <ChevronDown /> : <ChevronRight />}
        </button>
        <small>CHF</small>
      </div>
      {showPercent && (
        <div className="distribution">
          {listed.map(
            ({ name, cents }, i) =>
              cents > 0 && (
                <button
                  key={name}
                  title={name + " · " + money(cents)}
                  aria-label={"Show " + name}
                  onClick={() => focus(name === group ? "" : name)}
                  style={{ flexGrow: cents, background: shade(i) }}
                />
              ),
          )}
          {compact && other > 0 && (
            <button
              style={{ flexGrow: other, background: shade(5) }}
              aria-label="Show remaining categories"
              onClick={() => expand(true)}
            />
          )}
        </div>
      )}
      {listed.map(({ name, cents, children }, i) => (
        <div key={name} className="home-category">
          <button
            aria-label={"Show " + name + " over time"}
            aria-pressed={group === name}
            onClick={() => focus(group === name ? "" : name)}
            title={name}
          >
            <i style={{ background: shade(i) }} />
            <span>{name}</span>
          </button>
          <Link
            to={link({ scope: "expense", period, group: name })}
            aria-label={"See " + name + " entries, " + money(cents)}
          >
            {data(cents)}
          </Link>
          {(children.length > 1 || children[0]?.[0] !== name) && (
            <details>
              <summary>{children.length === 1 ? children[0][0] : children.length + " categories"}</summary>
              {children.map(([child, v]) => (
                <Link
                  key={child}
                  className="split"
                  to={link({ period, scope: "expense", group: name, category: child })}
                >
                  {child}
                  <span>{money(v)}</span>
                </Link>
              ))}
            </details>
          )}
        </div>
      ))}
      {compact && (
        <button className="home-category remainder" onClick={() => expand(true)}>
          <i style={{ background: shade(5) }} />
          <span>Other</span>
          {data(other)}
        </button>
      )}
      {!listed.length && <p className="muted">No purchases in {periodName(period)}.</p>}
    </section>
  );
}

export default function Overview() {
  const { ledger } = useBook();
  const { period, year, picker, setPeriod } = usePeriod();
  const [params, setParams] = useSearchParams();
  const bars = params.get("chart") === "bars";
  const compare = params.get("compare") !== "off";
  const option = (name: string, value?: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  };
  const showGroups = params.get("tab") === "categories";
  const [id, select] = useState("");
  const active = ledger.byId.get(id);
  const inspect = (row: Entry) => select(row.id);
  const metric: Metric =
    params.get("metric") === "income" ? "income" : params.get("metric") === "net" ? "net" : "expense";
  const group = metric === "expense" ? params.get("category") || "" : "";
  const current = report(ledger, period);
  const prior = report(ledger, previous(period));
  const showPrior = !ledger.start || periodBounds(prior.period).from >= ledger.start;
  const rows = receipts(ledger, { period });
  const before = receipts(ledger, { period: prior.period });
  const annual = period.length === 4;
  const previousName = annual ? prior.period : months[Number(prior.period.slice(5)) - 1];
  const amount = (r: typeof current) =>
    group
      ? (r.categories.find((c) => c.name === group)?.cents ?? 0)
      : metric === "expense"
        ? r.spent
        : r[metric];
  const value = amount(current);
  const old = amount(prior);
  const difference = value - old;
  const coverage = new Set(rows.map((r) => r.date.slice(0, 7))).size;
  const suggested = rows.filter((r) => r.suggested).length;
  const comparable =
    current.available &&
    prior.available &&
    current.missing === 0 &&
    prior.missing === 0 &&
    (!annual || (coverage === 12 && new Set(before.map((r) => r.date.slice(0, 7))).size === 12));
  function focus(next: Metric, category = "") {
    const query = new URLSearchParams(params);
    if (next === "expense") query.delete("metric");
    else query.set("metric", next);
    if (category) query.set("category", category);
    else query.delete("category");
    query.delete("tab");
    setParams(query);
    document.querySelector(".workspace")?.scrollTo(0, 0);
  }
  const changeGroup = (name: string) => focus("expense", name);
  return (
    <div className="stack dashboard">
      <Toolbar title="Overview">{picker}</Toolbar>
      <div className="overview">
        <section>
          <div className="viz-nav">
            <div className="metrics" role="group" aria-label="Chart metric">
              {(Object.keys(metrics) as Metric[]).map((key) => (
                <button key={key} aria-pressed={metric === key} onClick={() => focus(key)}>
                  {metrics[key]}
                </button>
              ))}
            </div>
            <div className="viz-options">
              {showPrior && prior.available && (
                <button
                  className="compare"
                  title={"Compare with " + previousName}
                  aria-label={"Compare with " + previousName}
                  aria-pressed={compare}
                  onClick={() => option("compare", compare ? "off" : undefined)}
                >
                  <i />
                  <span>{previousName}</span>
                </button>
              )}
              <div className="chart-styles" role="group" aria-label="Chart style">
                <button
                  aria-label="Running total"
                  title="Running total"
                  aria-pressed={!bars}
                  onClick={() => option("chart")}
                >
                  <ChartSpline />
                </button>
                <button
                  aria-label={annual ? "Monthly amounts" : "Daily amounts"}
                  title={annual ? "Monthly amounts" : "Daily amounts"}
                  aria-pressed={bars}
                  onClick={() => option("chart", "bars")}
                >
                  <ChartNoAxesColumn />
                </button>
              </div>
            </div>
          </div>
          {group && (
            <button className="chip group-filter" onClick={() => changeGroup("")}>
              {group}
              <X />
            </button>
          )}
          <div className="hero-value">
            <Link
              className="figure"
              aria-label={money(current.available ? value : null)}
              to={link({ period, scope: metric, group })}
            >
              <span>CHF</span> {current.available ? plain(value) : "—"}
            </Link>
            {comparable && compare && old !== 0 && difference !== 0 && (
              <span className="comparison">
                <span className="pct" data-good={metric === "expense" ? difference < 0 : difference > 0}>
                  {difference < 0 ? <ArrowDownRight /> : <ArrowUpRight />}
                  {(Math.abs(difference / old) * 100).toFixed(1)}%
                </span>
                vs {previousName}
              </span>
            )}
            {annual && coverage > 0 && (
              <span className="mean">
                {money(Math.round(value / coverage))} / month · {coverage}{" "}
                {coverage === 1 ? "month" : "months"}
              </span>
            )}
            {!!(current.unmatched || current.missing) && (
              <Link
                className="partial"
                to={current.missing ? link({ period, scope: "missing" }) : "/transfers?period=" + period}
              >
                Partial
              </Link>
            )}
          </div>
          {current.available ? (
            <Timeline
              key={period}
              period={period}
              prior={prior.period}
              metric={metric}
              group={group}
              rows={rows}
              before={showPrior && compare ? before : []}
              bars={bars}
              inspect={inspect}
              choose={setPeriod}
            />
          ) : (
            <div className="chart-empty">
              No entries in {periodName(period)}.{" "}
              <Link className="text-link" to="/files">
                Check statements
              </Link>
            </div>
          )}
          {current.missing > 0 && (
            <Link className="chart-notice" to={link({ period, scope: "missing" })}>
              {current.missing} entries need exchange rates
              <ArrowRight />
            </Link>
          )}
          {current.unmatched > 0 && (
            <Link className="chart-notice" to={"/transfers?period=" + period}>
              {current.unmatched} unpaired transfer {current.unmatched === 1 ? "entry" : "entries"} excluded
              <ArrowRight />
            </Link>
          )}
        </section>
        <div className="home-columns" data-groups={showGroups}>
          <div className="home-switch">
            <button aria-pressed={!showGroups} onClick={() => option("tab")}>
              Recent activity
            </button>
            <button aria-pressed={showGroups} onClick={() => option("tab", "categories")}>
              Categories
            </button>
          </div>
          <Recent rows={rows} group={group} period={period} inspect={inspect} />
          <Categories current={current} group={group} focus={changeGroup} />
        </div>
        <div className="home-summary">
          <div className="summary-totals">
            {(
              [
                { scope: "income", label: "Income", cents: current.income },
                { scope: "expense", label: "Spending", cents: current.spent },
                { scope: "net", label: "After spending", cents: current.net },
              ] as const
            ).map(({ scope, label, cents }) => (
              <div key={scope}>
                <small>{label}</small>
                <Link
                  aria-label={
                    scope === metric && !group
                      ? "All " + label.toLowerCase() + " entries"
                      : money(current.available ? cents : null)
                  }
                  to={link({ period, scope })}
                >
                  {money(current.available ? cents : null)}
                </Link>
                {scope === "net" && current.income > 0 && (
                  <small>{((100 * cents) / current.income).toFixed(1)}% of income</small>
                )}
              </div>
            ))}
          </div>
          {current.assets !== 0 && (
            <Link className="split" to={link({ period, scope: "asset" })}>
              Asset purchases<span>{money(current.assets)}</span>
            </Link>
          )}
          {suggested > 0 && (
            <Link className="text-link" to={link({ period, scope: "suggested" })}>
              {suggested} {suggested === 1 ? "entry" : "entries"} with suggested categories
            </Link>
          )}
          <details>
            <summary>Spending by account</summary>
            <MoneyFlow period={period} />
          </details>
          <details>
            <summary>Transfers & statement coverage</summary>
            <div className="overview-columns">
              <Coverage year={year} />
              <TransferSummary current={current} />
            </div>
          </details>
        </div>
      </div>
      {active && <EntryDetail range={{ period }} key={id} row={active} close={() => select("")} />}
    </div>
  );
}
