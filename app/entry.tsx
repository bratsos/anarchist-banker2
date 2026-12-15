import { Mark, transfer as transferInfo } from "./marks.tsx";
import { AssistantIcon } from "./toolbar.tsx";
import { Manual } from "./cash.tsx";
import { useState } from "react";
import { Link } from "react-router";
import { ArrowRight, ChevronDown, Link2, Unlink } from "lucide-react";
import type { FormEvent } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import type { Entry, Filter } from "../core/ledger.ts";
import { categoryRule, canUseRule, digest, normalized, transferHint } from "../core/ledger.ts";
import type { Flow } from "../core/model.ts";
import { money, rateOn, shortDate } from "../core/money.ts";
import { useBook, link } from "./book.tsx";
import { Field, Modal, useAction, formValue } from "./ui.tsx";
import { MerchantSource } from "./merchant-search.tsx";

function PairPicker({ row, close }: { row: Entry; close: () => void }) {
  const { ledger, save } = useBook();
  const action = useAction();
  const [q, search] = useState("");
  const [id, choose] = useState("");
  const query = normalized(q);
  const list = ledger.rows
    .filter(
      (r) =>
        !r.ignored &&
        !r.pair &&
        row.account !== r.account &&
        Math.sign(row.cents) * Math.sign(r.cents) === -1 &&
        (row.currency !== r.currency || r.cents === -row.cents) &&
        (!query ||
          normalized(
            [r.account, r.description, r.date, r.currency, Math.abs(r.cents) / 100].join(" "),
          ).includes(query)),
    )
    .sort(
      (a, b) =>
        Number(b.currency === row.currency) - Number(a.currency === row.currency) ||
        Math.abs(Date.parse(a.date) - Date.parse(row.date)) -
          Math.abs(Date.parse(b.date) - Date.parse(row.date)),
    );
  const selected = list.find((r) => r.id === id);
  return (
    <div className="stack">
      <p className="muted">
        Choose the other side. Same currency requires the exact opposite amount. Both entries will be excluded
        from income and spending.
      </p>
      <Input
        type="search"
        aria-label="Find a counterpart"
        placeholder="Account, description, date or amount"
        value={q}
        onChange={(e) => search(e.target.value)}
      />
      <div className="options">
        {list.length === 0 && <p className="muted">No counterpart found.</p>}
        {list.slice(0, 60).map((r) => (
          <button key={r.id} aria-pressed={r.id === id} className="line" onClick={() => choose(r.id)}>
            <div className="grow min-w-0">
              <strong>{r.merchant || r.description}</strong>
              <small className="block">
                {r.account} · {shortDate(r.date, true)}
              </small>
            </div>
            <span className="num">{money(r.cents, r.currency)}</span>
          </button>
        ))}
        {list.length > 60 && <small>Showing the nearest 60. Search to narrow the list.</small>}
      </div>
      {selected && selected.currency !== row.currency && (
        <p className="note">Different currencies. Confirm that these amounts refer to one exchange.</p>
      )}
      {action.error}
      <Button
        disabled={action.busy || !selected}
        onClick={() =>
          action.run(async () => {
            if (!selected) return;
            await save({
              type: "pair",
              id: row.cents < 0 ? row.id : selected.id,
              other: row.cents > 0 ? row.id : selected.id,
            });
            close();
          })
        }
      >
        Confirm transfer
      </Button>
    </div>
  );
}

const flowNames: Record<Flow, string> = {
  expense: "Expense",
  income: "Income",
  transfer: "Transfer",
  asset: "Asset",
};
function CategoryEdit({ row, close }: { row: Entry; close: () => void }) {
  const { save, ledger, book, undo } = useBook();
  const action = useAction();
  const [flow, setFlow] = useState<Flow>(row.flow);
  const [name, setCategory] = useState(row.category);
  const category = categoryRule(book.changes, name)?.id ?? name;
  const [applyAll, all] = useState(false);
  const [contains, match] = useState(row.merchant || row.description.slice(0, 180));
  const key = normalized(contains);
  const matches = key
    ? ledger.rows.filter(
        (r) =>
          canUseRule(r) && !r.ignored && normalized(r.description + " " + (r.merchant ?? "")).includes(key),
      )
    : [];
  const labels = [
    ...new Set([
      "Groceries",
      "Dining",
      "Travel",
      "Rent",
      "Insurance",
      "Salary",
      "Rental income",
      "Subscriptions & Media",
      "Other transfers",
      "Fees & interest",
      ...ledger.rows.map((r) => r.category),
    ]),
  ].sort();
  const override = book.changes.find((c) => c.type === "label" && c.id === row.id);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const merchant = formValue(data, "merchant").trim() || undefined;
    const note = formValue(data, "note").trim() || undefined;
    void action.run(async () => {
      if (applyAll) {
        if (!matches.length) throw new Error("Choose text that appears in a transaction.");
        await save({ type: "rule", id: digest(key), contains, merchant, flow, category });
      }
      if (!applyAll || override || note)
        await save({ type: "label", id: row.id, merchant, category, flow, note });
      close();
    });
  }
  return (
    <form className="stack" onSubmit={submit}>
      <div className="segmented entry-types">
        {(["expense", "income", "transfer", "asset"] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={k === flow}
            onClick={() => {
              setFlow(k);
              setCategory(
                k === row.flow
                  ? row.category
                  : k === "transfer"
                    ? "Other transfers"
                    : k === "income"
                      ? "Other income"
                      : k === "asset"
                        ? "Asset purchase"
                        : "Uncategorised",
              );
            }}
          >
            {flowNames[k]}
          </button>
        ))}
      </div>
      {flow === "asset" && (
        <small>
          Buying or selling an asset changes what you own. Only the related fees go into spending.
        </small>
      )}
      {flow === "expense" && row.cents > 0 && <small>This credit reduces spending as a refund.</small>}
      {flow === "income" && row.cents < 0 && <small>This debit reduces income.</small>}
      <Field label="Merchant">
        <Input name="merchant" defaultValue={row.merchant} placeholder={row.description} maxLength={180} />
      </Field>
      <Field label="Category">
        <Input
          name="category"
          list="categories"
          required
          maxLength={180}
          value={name}
          onChange={(e) => setCategory(e.target.value)}
        />
      </Field>
      <datalist id="categories">
        {labels.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <Field label="Note for this entry">
        <textarea name="note" defaultValue={row.note} maxLength={380} rows={row.note ? 3 : 1} />
      </Field>
      {canUseRule(row) && (
        <label className="check">
          <input type="checkbox" checked={applyAll} onChange={(e) => all(e.target.checked)} />
          Use a rule for similar transactions
        </label>
      )}
      {applyAll && (
        <>
          <Field label="Description or merchant contains">
            <Input required value={contains} maxLength={180} onChange={(e) => match(e.target.value)} />
          </Field>
          <details>
            <summary>{matches.length} candidates · preview</summary>
            <p className="muted">
              Applies to past and future entries. Individual edits and more specific rules take priority.
            </p>
            <div className="options">
              {matches.map((r) => (
                <p className="line" key={r.id}>
                  {r.date} · {r.description}
                </p>
              ))}
            </div>
          </details>
        </>
      )}
      {action.error}
      <Button
        type="submit"
        disabled={action.busy || !category.trim() || (applyAll && !matches.some((r) => r.id === row.id))}
      >
        {applyAll ? "Save rule" : "Save changes"}
      </Button>
      {override && (
        <Button
          type="button"
          variant="outline"
          disabled={action.busy}
          onClick={() =>
            action.run(async () => {
              await undo(override);
              close();
            })
          }
        >
          {row.suggested ? "Undo suggestion" : "Undo individual edit"}
        </Button>
      )}
    </form>
  );
}

type Dates = Pick<Filter, "period" | "from" | "to">;
function MatchedTransfer({
  row,
  other,
  close,
  range,
}: {
  row: Entry;
  other: Entry;
  close: () => void;
  range?: Dates;
}) {
  const { from, to, title, kind } = transferInfo(row, other);
  const { book, save } = useBook();
  const action = useAction();
  const isTopUp = kind === "top-up";
  const payment = kind === "payment";
  const purchases = isTopUp || payment ? to : undefined;
  const text = isTopUp
    ? "You moved money to " + to.account + ". Only purchases made there count as spending."
    : payment
      ? "Paying the card settles your balance. The individual purchases already count as spending."
      : "The two entries record one movement between accounts. It changes neither income nor spending.";
  return (
    <Modal title="Transfer" sheet close={close}>
      <div className="transfer-sheet">
        <div className="mark-route">
          <Mark name={from.account} category="Account" size={36} />
          <ArrowRight />
          <Mark name={to.account} category="Account" size={36} />
        </div>
        <div className="entry-heading">
          <h3>{title}</h3>
          <p>{money(Math.abs(from.cents), from.currency)}</p>
          <small>
            {shortDate(from.date, true)}
            {from.date !== to.date && " → " + shortDate(to.date, true)}
          </small>
        </div>
        <section className="statement-pair">
          <div className="split">
            <strong>Statement entries</strong>
            <span className="with-icon">
              <Link2 />
              Matched
            </span>
          </div>
          {[from, to].map((r, i) => (
            <details key={r.id}>
              <summary className="posting">
                <Mark name={r.account} category="Account" size={28} />
                <span className="grow">
                  <strong>{r.account}</strong>
                  <small>
                    {isTopUp
                      ? i
                        ? "Wallet top-up"
                        : r.kind === "card"
                          ? "Card charge"
                          : "Bank charge"
                      : payment
                        ? i
                          ? "Payment received"
                          : "Bank payment"
                        : i
                          ? "Received"
                          : "Sent"}
                  </small>
                </span>
                <span className="num">
                  {i ? "+" : ""}
                  {money(r.cents, r.currency).replace(
                    from.currency === to.currency ? from.currency + " " : "",
                    "",
                  )}
                </span>
                <ChevronDown />
              </summary>
              <div className="proof-entry">
                <p>{r.description}</p>
                <p className="muted">
                  {shortDate(r.date, true)} {r.time} · {money(r.cents, r.currency)}
                  {r.currency !== "CHF" && " · " + money(r.chf)}
                </p>
                {r.originalAmount && (
                  <p>Original amount · {money(r.originalAmount.cents, r.originalAmount.currency)}</p>
                )}
                {r.note && <p>{r.note}</p>}
                {book.documents
                  .filter((d) => r.sources.includes(d.id))
                  .map((d) => (
                    <Link
                      className="filename text-link py-1"
                      key={d.id}
                      to={link({ document: d.id })}
                      onClick={close}
                    >
                      {d.filename}
                    </Link>
                  ))}
              </div>
            </details>
          ))}
        </section>
        <div className="split">
          <span>Counted as spending</span>
          <strong>CHF 0.00</strong>
        </div>
        <p className="muted">{text}</p>
        {purchases && (
          <Link
            className="transfer-action"
            onClick={close}
            to={link({ ...range, account: purchases.account, scope: "purchases" })}
          >
            See {purchases.account} purchases <ArrowRight />
          </Link>
        )}
        <details className="why">
          <summary>
            <AssistantIcon />
            Why is this excluded?
            <ChevronDown />
          </summary>
          <p className="muted">
            {row.manual
              ? "A household member linked these two entries."
              : kind === "exchange"
                ? "The wallet exports match on time and target currency."
                : from.originalAmount
                  ? "The card statement lists " +
                    money(from.originalAmount.cents, from.originalAmount.currency) +
                    " before conversion. It matches the wallet deposit."
                  : "The statements show opposite amounts with matching transfer details and a unique nearest date."}
          </p>
        </details>
        <Button
          variant="ghost"
          disabled={action.busy}
          onClick={() =>
            action.run(async () => {
              await save({ type: "unpair", id: row.id });
              close();
            })
          }
        >
          <Unlink />
          Unlink entries
        </Button>
        {action.error}
      </div>
    </Modal>
  );
}

export function EntryDetail({ row, close, range }: { row: Entry; range?: Dates; close: () => void }) {
  const { ledger, book, save, undo } = useBook();
  const action = useAction();
  const [mode, setMode] = useState<"detail" | "pair" | "edit" | "cash">("detail");
  const other = row.pair ? ledger.byId.get(row.pair) : undefined;
  const rate = rateOn(book.rates, row.currency, row.date);
  const blocked = book.changes.find((c) => c.type === "unpair" && c.id === row.id);
  const suggestion = row.suggested && book.changes.find((c) => c.type === "label" && c.id === row.id);
  const original = book.documents.filter((d) => row.sources.includes(d.id));
  const transfer = row.flow === "transfer";
  const cash = original.find((d) => d.statement.manual);
  if (other && !row.ignored) return <MatchedTransfer row={row} other={other} close={close} range={range} />;
  if (cash && mode === "cash") return <Manual source={cash} close={close} />;
  return (
    <Modal
      sheet
      title={mode === "edit" ? "Edit entry" : mode === "pair" ? "Match a transfer" : "Transaction"}
      close={close}
    >
      <div className="stack">
        <div className="entry-heading break-words">
          <Mark name={row.merchant || row.description} category={row.category} size={36} />
          <h3>{row.merchant || row.description}</h3>
          <p>{money(row.cents, row.currency)}</p>
          <small>
            {row.account} · {row.product && row.product + " · "}
            {shortDate(row.date, true)} {row.time}
          </small>
        </div>
        {row.originalAmount && (
          <p className="muted">
            Original amount · {money(row.originalAmount.cents, row.originalAmount.currency)}
          </p>
        )}
        {row.currency !== "CHF" && (
          <p className="muted">
            {rate
              ? money(row.chf) + " · 1 " + row.currency + " = " + rate.rate + " CHF · " + rate.date
              : "Missing rate. This amount is outside the CHF totals."}
          </p>
        )}
        {mode === "edit" ? (
          <CategoryEdit row={row} close={close} />
        ) : mode === "pair" ? (
          <PairPicker row={row} close={close} />
        ) : (
          <>
            {row.note && <p className="note">{row.note}</p>}
            {suggestion && suggestion.type === "label" && suggestion.research && (
              <MerchantSource item={suggestion.research} />
            )}
            {row.suggested && (
              <p className="muted">Suggested category. Choose Edit entry to confirm or undo it.</p>
            )}
            {row.category === "Between own accounts" && (
              <p className="muted">
                The payee matches a full account-holder name on an imported statement. Edit the entry if it
                was a purchase or income.
              </p>
            )}
            {row.merchant && row.merchant !== row.description && (
              <p className="muted break-words">{row.description}</p>
            )}
            <p>
              {row.ignored
                ? "Excluded"
                : row.flow === "expense" && row.cents > 0
                  ? "Refund"
                  : flowNames[row.flow]}{" "}
              · {row.category}
            </p>
            {row.ignored ? (
              <Button
                variant="outline"
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await undo({ type: "exclude", id: row.id });
                    close();
                  })
                }
              >
                Restore entry
              </Button>
            ) : (
              <>
                {transfer && (
                  <p className="note">
                    {row.ambiguous ? "More than one possible match." : "No confirmed counterpart."} Excluded
                    from spending and income. {transferHint(row, ledger)}
                  </p>
                )}
                {cash && (
                  <Button variant="outline" onClick={() => setMode("cash")}>
                    Correct cash transaction
                  </Button>
                )}
                <div className="pair">
                  <Button onClick={() => setMode("edit")}>Edit entry</Button>
                  <Button variant="outline" onClick={() => setMode("pair")}>
                    Match transfer
                  </Button>
                </div>
                {blocked && (
                  <Button
                    disabled={action.busy}
                    variant="link"
                    onClick={() =>
                      action.run(async () => {
                        await undo(blocked);
                        close();
                      })
                    }
                  >
                    Allow automatic matching
                  </Button>
                )}
              </>
            )}
            <details>
              <summary>
                {original.length} source{original.length === 1 ? "" : "s"} ·{" "}
                {row.ignored ? "excluded" : row.flow === "transfer" ? "one transfer entry" : "counted once"}
              </summary>
              {original.map((d) => (
                <Link
                  className="filename text-link py-1"
                  key={d.id}
                  to={link({ document: d.id })}
                  onClick={close}
                >
                  {d.filename}
                </Link>
              ))}
            </details>
            {!row.ignored && (
              <details>
                <summary>Exclude from reports</summary>
                <p className="muted">Restore this entry using the Excluded filter.</p>
                <div className="actions mt-2">
                  {(["duplicate", "ignore"] as const).map((reason) => (
                    <Button
                      key={reason}
                      variant="outline"
                      disabled={action.busy}
                      onClick={() =>
                        action.run(async () => {
                          await save({ type: "exclude", id: row.id, reason });
                          close();
                        })
                      }
                    >
                      {reason === "duplicate" ? "Mark duplicate" : "Ignore"}
                    </Button>
                  ))}
                </div>
              </details>
            )}
            {action.error}
          </>
        )}
        {mode !== "detail" && (
          <Button variant="ghost" onClick={() => setMode("detail")}>
            Back
          </Button>
        )}
      </div>
    </Modal>
  );
}
