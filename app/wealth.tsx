import { Mark } from "./marks.tsx";
import { Toolbar } from "./toolbar.tsx";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import type { FormEvent } from "react";
import { ChevronRight, Download, Plus, RefreshCw } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { accountName, statement } from "../core/model.ts";
import type { Snapshot, Statement } from "../core/model.ts";
import { portfolio } from "../core/finance.ts";
import { holdingsCsv } from "../core/export.ts";
import { money, shortDate, today, toCents } from "../core/money.ts";
import { api, download } from "./api.ts";
import { useBook, link, loadRates } from "./book.tsx";
import { Busy, Field, Modal, useAction, formValue } from "./ui.tsx";

type Account = ReturnType<typeof portfolio>["accounts"][number];
const kinds = {
  asset: "Asset",
  debt: "Debt",
  bank: "Bank",
  wallet: "Wallet",
  card: "Credit card",
  broker: "Brokerage",
};

function ManualBalance({ close, account }: { close: () => void; account?: Statement }) {
  const { refresh, book } = useBook();
  const action = useAction();
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const value = (k: string) => formValue(data, k).trim();
    void action.run(async () => {
      const kind = account?.kind ?? value("kind");
      const entered = toCents(value("amount"));
      const owed = kind === "debt" || kind === "card";
      if (entered < 0 && owed) throw new Error("Enter the amount owed as a positive number.");
      const balance = { date: value("date"), cents: owed ? -entered : entered };
      const file = statement.parse({
        kind,
        holder: account?.holder,
        account: account?.account ?? value("name"),
        currency: account?.currency ?? value("unit").toUpperCase(),
        balance,
        entries: [],
      });
      const same = book.documents.filter(
        ({ statement: s }) =>
          accountName(s).toLowerCase() === accountName(file).toLowerCase() && s.currency === file.currency,
      );
      if (!account && same.length)
        throw new Error(
          "This account already exists. Open it and choose Update balance, or use a different name.",
        );
      if (same.some(({ statement: s }) => s.kind === file.kind && s.balance?.date === balance.date)) {
        throw new Error(
          "A value already exists for this date. Choose another date or remove the old source first.",
        );
      }
      await api("import", { filename: "Balance · " + file.account + " · " + balance.date, statement: file });
      await loadRates([file], book.rates, () => undefined);
      await refresh();
      close();
    });
  }
  return (
    <Modal title={account ? "Update " + accountName(account) : "Add an asset or debt"} close={close}>
      <form className="stack" onSubmit={submit}>
        {!account && (
          <>
            <Field label="Name">
              <Input name="name" placeholder="Property, mortgage or savings" maxLength={100} required />
            </Field>
            <Field label="Type">
              <select name="kind">
                <option value="asset">Asset</option>
                <option value="debt">Debt</option>
              </select>
            </Field>
          </>
        )}
        <div className="pair">
          <Field label={account?.kind === "card" || account?.kind === "debt" ? "Amount owed" : "Balance"}>
            <Input name="amount" inputMode="decimal" required />
          </Field>
          <Field label="Currency">
            <Input
              name="unit"
              required
              defaultValue={account?.currency || "CHF"}
              disabled={!!account}
              maxLength={3}
            />
          </Field>
        </div>
        <Field label="As of">
          <Input name="date" type="date" required defaultValue={today()} max={today()} />
        </Field>
        <small>This changes net worth only. Add income and payments separately.</small>
        {action.error}
        <Button type="submit" disabled={action.busy}>
          {action.busy ? <Busy>Saving…</Busy> : "Save balance"}
        </Button>
      </form>
    </Modal>
  );
}

function History({
  account,
  active,
  select,
}: {
  account: Account;
  active: string;
  select: (b: Snapshot) => void;
}) {
  const { history, currency } = account;
  if (history.length < 2) return null;
  if (history.length > 7) {
    const low = Math.min(...history.map((p) => p.cents));
    const high = Math.max(...history.map((p) => p.cents));
    const points = history.map((p, i) => ({
      x: 4 + (i * 392) / (history.length - 1),
      y: high === low ? 40 : 75 - ((p.cents - low) * 70) / (high - low),
      ...p,
    }));
    const current = points.find((p) => p.date === active);
    return (
      <div className="stack mt-3">
        <svg className="w-full history-chart" viewBox="0 0 400 80" aria-hidden>
          <polyline
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            points={points.map((p) => p.x + "," + p.y).join(" ")}
          />
          {current && <circle cx={current.x} cy={current.y} r="3.4" fill="currentColor" />}
        </svg>
        <select
          aria-label="Statement date"
          value={active}
          onChange={(e) => {
            const next = history.find((v) => v.date === e.target.value);
            if (next) select(next);
          }}
        >
          {history
            .slice()
            .reverse()
            .map((v) => (
              <option key={v.date} value={v.date}>
                {shortDate(v.date, true)} · {money(v.cents, currency)}
              </option>
            ))}
        </select>
      </div>
    );
  }
  const max = Math.max(1, ...history.map((v) => Math.abs(v.cents)));
  return (
    <div className="history">
      {history.map((b) => (
        <button key={b.date} onClick={() => select(b)} aria-pressed={b.date === active}>
          <small>{shortDate(b.date, true)}</small>
          <span className="track">
            <i style={{ width: (Math.abs(b.cents) * 100) / max + "%" }} />
          </span>
          <span className="num">{money(b.cents, currency)}</span>
        </button>
      ))}
    </div>
  );
}

export function Positions({
  account,
  balance,
  preview = false,
}: {
  account: Account;
  balance: Snapshot;
  preview?: boolean;
}) {
  const list = balance.positions ?? [];
  if (!list.length)
    return (
      <p className="muted">
        {balance.stocks
          ? "No holdings breakdown. Include Open Positions in your activity statement."
          : "No stocks or funds listed on this statement."}
      </p>
    );
  const translated = list.every((p) => p.baseValue !== undefined);
  const weight = (p: (typeof list)[number]) => Math.abs(translated ? p.baseValue! : p.value);
  const units = translated ? [account.currency] : [...new Set(list.map((p) => p.currency))];
  return (
    <div className="stack holdings">
      {!preview && (
        <div className="split">
          <h3>Stocks & funds</h3>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              download(
                "holdings-" + balance.date + ".csv",
                holdingsCsv(account.name, balance.date, list),
                "text/csv",
              )
            }
          >
            <Download />
            Holdings CSV
          </Button>
        </div>
      )}
      {list[0].inferredRate && (
        <p className="muted">
          Currency inferred from the daily summary. At {list[0].inferredRate} {account.currency} per{" "}
          {list[0].currency}, the holdings match the stock total and each price change. Cost basis
          unavailable.
        </p>
      )}
      {units.map((currency) => {
        const holdings = list
          .filter((p) => translated || p.currency === currency)
          .sort((a, b) => weight(b) - weight(a));
        const total = holdings.reduce((n, p) => n + weight(p), 0);
        const net = holdings.reduce((n, p) => n + (translated ? p.baseValue! : p.value), 0);
        const allocation = !preview || holdings.length > 1;
        return (
          <div key={currency}>
            {preview ? (
              <div className="broker-heading">
                <Mark name={account.name} category="Account" size={28} />
                <span className="grow">
                  {account.name}
                  <small className="block">As of {shortDate(balance.date, true)}</small>
                </span>
                <span className="num">{money(net, currency)}</span>
              </div>
            ) : (
              <small>
                {translated
                  ? "Share of stock value in " + currency
                  : "Share of gross " + currency + " holdings"}
              </small>
            )}
            {allocation && (
              <div className="allocation">
                {holdings.map((p, i) => (
                  <i key={i} style={{ flex: weight(p), background: color(i) }} />
                ))}
              </div>
            )}
            {holdings.map((p, i) => (
              <details key={p.symbol + i} className="position">
                <summary>
                  <i style={{ background: allocation ? color(i) : "var(--input)" }} />
                  <span className="grow">
                    {p.symbol}
                    {p.instrumentName && p.instrumentName !== p.symbol && (
                      <small className="instrument-name">{p.instrumentName}</small>
                    )}
                    <small className="block">
                      {p.quantity.toLocaleString("en", { maximumFractionDigits: 8 })} ×{" "}
                      {p.price.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 8 })}
                    </small>
                  </span>
                  <span className="num">
                    {money(p.value, p.currency)}
                    {allocation && (
                      <small className="block">
                        {total > 0 ? ((weight(p) * 100) / total).toFixed(1) + "%" : "—"}
                        {net !== total && " gross"}
                      </small>
                    )}
                  </span>
                  <ChevronRight className="subicon" />
                </summary>
                {p.baseValue !== undefined && p.currency !== account.currency && (
                  <div className="split">
                    <span>In {account.currency}</span>
                    <span>{money(p.baseValue, account.currency)}</span>
                  </div>
                )}
                <div className="split">
                  <span>Cost basis</span>
                  <span>{money(p.cost, p.currency)}</span>
                </div>
                <div className="split">
                  <span>Unrealised gain</span>
                  <span>{money(p.cost === null ? null : p.value - p.cost, p.currency)}</span>
                </div>
              </details>
            ))}
          </div>
        );
      })}
    </div>
  );
}
function color(index: number) {
  return "var(--series-" + (index % 6) + ")";
}

function Broker({ account }: { account: Account }) {
  const [selected, setSelected] = useState("");
  const balance = account.history.find((h) => h.date === selected) ?? account.balance;
  const { currency } = account;
  if (!balance) return null;
  const { cash, stocks, dividends, tax, fees } = balance;
  const other = cash !== undefined && stocks !== undefined ? balance.cents - cash - stocks : undefined;
  const figures: [string, number | undefined][] = [
    ["Stocks & funds", stocks],
    ["Cash", cash],
    ["Other balances", other || undefined],
  ];
  const result =
    balance.opening !== undefined && balance.netTransfers !== undefined
      ? balance.cents - balance.opening - balance.netTransfers
      : undefined;
  const events = account.events.filter(
    (e) => balance.from && e.date >= balance.from && e.date <= balance.date,
  );
  const activity: [string, number | undefined][] = [
    ["Opening value", result !== undefined ? balance.opening : undefined],
    ["Net transfers", balance.netTransfers],
    ["Dividends", dividends],
    ["Withholding tax", tax],
    ["Commissions", fees],
  ];
  return (
    <section className="panel stack">
      <div className="split">
        <h2 className="broker-name">
          <Mark name={account.name} category="Account" size={25} />
          {account.name}
        </h2>
        <small>Statement · {shortDate(balance.date, true)}</small>
      </div>
      <p className="value">{money(balance.cents, currency)}</p>
      <div className="breakdown">
        {figures.map(
          ([key, value]) =>
            value !== undefined && (
              <div key={key}>
                <small>{key}</small>
                <strong>{money(value, currency)}</strong>
              </div>
            ),
        )}
      </div>
      {result !== undefined && balance.from && (
        <div className="split">
          <div>
            <strong>Investment result</strong>
            <small className="block">
              {shortDate(balance.from, true)} – {shortDate(balance.date, true)}
            </small>
          </div>
          <strong className="num">{money(result, currency)}</strong>
        </div>
      )}
      <Positions account={account} balance={balance} />
      {activity.some(([, v]) => v !== undefined) && (
        <details>
          <summary>{result !== undefined ? "What changed" : "Investment income & costs"}</summary>
          <small>
            {balance.from && shortDate(balance.from, true) + " – "}
            {shortDate(balance.date, true)}
          </small>
          {result !== undefined && (
            <p className="muted mt-2">
              The result is the closing value minus opening value and net transfers. It includes income and
              costs.
            </p>
          )}
          {activity.map(
            ([key, value]) =>
              value !== undefined && (
                <div className="split" key={key}>
                  <span>{key}</span>
                  <span>{money(value, currency)}</span>
                </div>
              ),
          )}
        </details>
      )}
      {events.length > 0 && (
        <details key={balance.date}>
          <summary>Trades & payouts · {events.length}</summary>
          <div className="investment-events">
            {events.map((e) => (
              <div key={e.id} className="line">
                <div className="grow">
                  <strong>{e.symbol}</strong>
                  <small className="block">
                    {shortDate(e.date, true)} ·{" "}
                    {
                      {
                        dividend: "Dividend",
                        tax: "Withholding tax",
                        buy: "Buy",
                        sell: "Sell",
                        interest: "Interest",
                        fee: "Fee",
                      }[e.type]
                    }
                  </small>
                </div>
                {"cents" in e ? (
                  <span className="num">{money(e.cents, e.currency)}</span>
                ) : (
                  <div className="num">
                    {e.quantity.toLocaleString("en", { maximumFractionDigits: 8 })} × {e.currency}{" "}
                    {e.price.toLocaleString("en", { maximumFractionDigits: 8 })}
                    {e.commission !== undefined && e.commissionCurrency && (
                      <small className="block">Commission {money(e.commission, e.commissionCurrency)}</small>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </details>
      )}
      {account.history.length > 1 && (
        <div>
          <h3>Reported value</h3>
          <p className="muted">
            Choose a date to see the available detail. Transfers also change the balance.
          </p>
          <History account={account} active={balance.date} select={(b) => setSelected(b.date)} />
        </div>
      )}
      {account.latest && (
        <Link className="text-link" to={link({ account: account.name, scope: "transfer" })}>
          Broker transfers
        </Link>
      )}
    </section>
  );
}

export default function Wealth() {
  const { book, quotes, quoteIssue, refreshQuotes, user } = useBook();
  const { accounts, total, missing } = useMemo(() => portfolio(book, quotes), [book, quotes]);
  const [adding, add] = useState<Statement | null | false>(false);
  const [currency, setCurrency] = useState("CHF");
  const action = useAction();
  const debts = accounts.reduce((n, a) => n + Math.min(a.chf ?? 0, 0), 0);
  const rate = currency === "CHF" ? 1 : quotes[currency]?.value;
  const display = (value: number | null) =>
    money(value === null || !rate ? null : Math.round(value / rate), currency);
  const brokers = accounts.filter((a) => a.kind === "broker");
  const days = accounts.flatMap((a) => (a.balance ? [a.balance.date] : [])).sort();
  const stale = accounts.some((a) => a.balance && a.latest > a.balance.date);
  return (
    <div className="stack">
      <Toolbar title="Net worth">
        <Button variant="outline" onClick={() => add(null)}>
          <Plus />
          Asset or debt
        </Button>
      </Toolbar>
      <section className="panel stack net-worth">
        <div className="split">
          <div>
            <small>{missing ? "Partial total" : "Latest reported balances"}</small>
            <h2 className="value">
              <span>{currency}</span> {display(total).replace(currency + " ", "")}
            </h2>
          </div>
          <div className="segmented">
            {["CHF", "EUR", "USD"].map((k) => (
              <button
                key={k}
                aria-pressed={currency === k}
                disabled={k !== "CHF" && !quotes[k]}
                onClick={() => setCurrency(k)}
              >
                {k}
              </button>
            ))}
          </div>
        </div>
        {total !== null && (
          <div className="breakdown">
            <div>
              <small>Positive balances</small>
              <strong>{display(total - debts)}</strong>
            </div>
            <div>
              <small>Negative balances</small>
              <strong>{display(debts)}</strong>
            </div>
          </div>
        )}
        {days.length > 0 && (
          <p className="muted">
            Statement dates · {shortDate(days[0], true)}
            {days[0] !== days.at(-1) ? " – " + shortDate(days[days.length - 1], true) : ""}. Share prices are
            from those statements.
          </p>
        )}
        {(!!missing || stale) && (
          <p className="note">
            {!!missing && (
              <>
                {missing === 1
                  ? "One account needs a balance or rate and is excluded."
                  : missing + " accounts need a balance or rate and are excluded."}{" "}
              </>
            )}
            {stale && "Some transactions are newer than their last balance."}
          </p>
        )}
      </section>
      <div className="columns wealth-columns">
        <div className="stack">
          {brokers.map((a) => (
            <Broker key={a.key} account={a} />
          ))}
          {!brokers.length && (
            <div className="panel stack">
              <h2>Investments</h2>
              <p className="muted">Import an IBKR Activity Statement or Flex XML to see your holdings.</p>
              {user.role === "owner" && (
                <Link className="text-link" to="/settings#ibkr">
                  Connect IBKR in Settings
                </Link>
              )}
              <Link className="action" to="/files">
                Import statement
              </Link>
            </div>
          )}
        </div>
        <div className="stack">
          <section className="panel">
            <h2 className="mb-2">Accounts</h2>
            {accounts.map((a) => (
              <details className="position" key={a.key}>
                <summary>
                  <Mark name={a.name} category="Account" size={28} />
                  <span className="grow">
                    {a.name}
                    <small className="block">
                      {kinds[a.kind]} ·{" "}
                      {a.conflict
                        ? "Conflicting balances"
                        : a.balance
                          ? shortDate(a.balance.date, true)
                          : "Balance needed"}
                    </small>
                  </span>
                  <span className="num">
                    {display(a.chf)}
                    {a.balance && a.currency !== currency && (
                      <small className="block">{money(a.balance.cents, a.currency)}</small>
                    )}
                  </span>
                  <ChevronRight className="subicon" />
                </summary>
                {a.balance?.products?.map((p) => (
                  <p key={p.name} className="split">
                    <span>
                      {p.name} · {shortDate(p.date, true)}
                    </span>
                    <span>{money(p.cents, a.currency)}</span>
                  </p>
                ))}
                {a.balance?.next && (
                  <p className="muted">
                    Installment on this statement · {shortDate(a.balance.next.date, true)} ·{" "}
                    {money(-a.balance.next.cents, a.currency)}
                  </p>
                )}
                {a.latest && <p className="muted">Last entry · {shortDate(a.latest, true)}</p>}
                {a.currency !== "CHF" && a.rate && (
                  <p className="muted">
                    1 {a.currency} = {a.rate.toFixed(5)} CHF · {a.asOf?.slice(0, 10)}
                  </p>
                )}
                {a.conflict && (
                  <p className="note">
                    Two statements disagree on the same date. Review their balances in Statements.
                  </p>
                )}
                {a.kind !== "broker" && a.history.length > 1 && (
                  <div className="stack">
                    {a.history
                      .slice()
                      .reverse()
                      .map((b) => (
                        <p className="split" key={b.date}>
                          {shortDate(b.date, true)} <span>{money(b.cents, a.currency)}</span>
                        </p>
                      ))}
                  </div>
                )}
                <div className="actions">
                  <Link className="action" to="/files">
                    Sources
                  </Link>
                  {a.kind !== "broker" && (
                    <Button
                      size="sm"
                      onClick={() =>
                        add(
                          book.documents.find(
                            (d) =>
                              accountName(d.statement) === a.name &&
                              d.statement.kind === a.kind &&
                              d.statement.currency === a.currency,
                          )?.statement ?? null,
                        )
                      }
                    >
                      {a.balance ? "Update balance" : "Add balance"}
                    </Button>
                  )}
                  {a.latest && (
                    <Link className="action" to={link({ account: a.name })}>
                      Transactions
                    </Link>
                  )}
                </div>
              </details>
            ))}
            {!accounts.length && <p className="muted">Add a balance or import a statement.</p>}
          </section>
          <section className="panel">
            <div className="section-title">
              <h2>Exchange rates</h2>
              <Button
                size="icon"
                variant="ghost"
                aria-label="Refresh quotes"
                disabled={action.busy}
                onClick={() => action.run(refreshQuotes)}
              >
                <RefreshCw className={action.busy ? "animate-spin" : ""} />
              </Button>
            </div>
            <p className="muted">CHF per unit · market midpoint or ECB reference</p>
            {quoteIssue && <p className="note">{quoteIssue}</p>}
            {[...new Set(["EUR", "USD", ...accounts.map((a) => a.currency)])]
              .filter((k) => k !== "CHF")
              .map((k) => {
                const q = quotes[k];
                return (
                  <div className="line" key={k}>
                    <strong>{k}</strong>
                    <small className="grow">
                      {q
                        ? q.source +
                          " · " +
                          (q.asOf.length > 10 ? new Date(q.asOf).toLocaleTimeString() : q.asOf)
                        : "Unavailable"}
                    </small>
                    <span className="num">{q ? q.value.toFixed(5) : "—"}</span>
                  </div>
                );
              })}
          </section>
        </div>
      </div>
      {adding !== false && <ManualBalance close={() => add(false)} account={adding ?? undefined} />}
    </div>
  );
}
