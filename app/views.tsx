import { createContext, useContext, useMemo, useState } from "react";
import { Link } from "react-router";
import {
  Bookmark,
  BookmarkCheck,
  ChartNoAxesColumn,
  ChevronDown,
  ChevronRight,
  Expand,
  ShoppingBasket,
  Table2,
  Wallet,
} from "lucide-react";
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { defineRegistry, JSONUIProvider, Renderer } from "@json-render/react";
import { z } from "zod";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { digest } from "../core/ledger.ts";
import type { Entry } from "../core/ledger.ts";
import { lastDay, money, monthShift, periodName, shortDate, today } from "../core/money.ts";
import {
  breakdown,
  displayName,
  isMarkets,
  latestRange,
  rangeName,
  readView,
  sourceNotice,
  viewName,
  viewSchema,
} from "../core/views.ts";
import type { Block, Breakdown, Bucket, View, ViewData } from "../core/views.ts";
import { useBook } from "./book.tsx";
import { EntryDetail } from "./entry.tsx";
import { Mark } from "./marks.tsx";
import { scale, tick } from "./plot.ts";
import { Field, Modal, useAction } from "./ui.tsx";
import "./views.css";

const Context = createContext<{
  view: View;
  data: ViewData;
  open: (title: string, bucket: Bucket) => void;
  inspect: (row: Entry, shown: number) => void;
} | null>(null);
function useView() {
  const ctx = useContext(Context);
  if (!ctx) throw new Error("View data unavailable.");
  return ctx;
}

const figures = (n: number) => money(n).replace("CHF ", "");
const count = (n: number, word: string) =>
  n + " " + (n === 1 ? word : word.endsWith("entry") ? word.slice(0, -1) + "ies" : word + "s");
const color = (i: number) => "var(--series-" + Math.min(5, i) + ")";

type Resume = { id: string; shown: number };
function ViewRows({ rows, resume }: { rows: Entry[]; resume?: Resume }) {
  const { inspect, view } = useView();
  const [shown, show] = useState(resume?.shown ?? 8);
  return (
    <div className="view-rows">
      {rows.slice(0, shown).map((row) => (
        <button key={row.id} autoFocus={row.id === resume?.id} onClick={() => inspect(row, shown)}>
          <Mark name={row.merchant || row.description} category={row.category} size={27} />
          <span className="grow">
            <strong>{row.merchant || row.description}</strong>
            <small>
              {shortDate(row.date, true)} · {row.account}
            </small>
          </span>
          <span className="num">
            {money(row.cents, row.currency)}
            {row.currency !== "CHF" && !view.currency && <small>{money(row.chf)}</small>}
          </span>
        </button>
      ))}
      {rows.length > shown && (
        <Button type="button" variant="ghost" onClick={() => show(shown + 40)}>
          Show more · {rows.length - shown} left
        </Button>
      )}
    </div>
  );
}

function seriesName(view: View, second = false) {
  return displayName((second ? view.versus : view.subject) || view.measure);
}

function Trend() {
  const { view, data, open } = useView();
  const { months, other } = data;
  const by = view.blocks.find((b) => b === "Accounts" || b === "Merchants" || b === "Categories");
  const ranks =
    by && !other && !data.rows.some((r) => (view.measure === "spending" ? r.cents > 0 : r.cents < 0))
      ? breakdown(data.rows, view, by)
      : [];
  const values = [...months, ...(other?.months || [])].map((m) => m.total);
  const { min, span, ticks } = scale(values);
  const zero = (100 * -min) / span;
  const columns = months.map((m, i) => {
    const comparison = other?.months[i];
    const parts = by && ranks.length ? breakdown(m.rows, view, by) : [];
    const distribution = ranks.map((r) => parts.find((p) => p.name === r.name)?.total || 0);
    const label = periodName(m.date);
    function bar(s: Bucket, secondary: boolean) {
      const caption =
        label +
        " · " +
        seriesName(view, secondary) +
        " · " +
        (s.rows.length ? money(s.total, view.currency) : m.recorded ? "No matches" : "No records");
      return (
        <button
          type="button"
          className="view-column"
          aria-label={caption}
          title={caption}
          disabled={!s.rows.length}
          onClick={() => open(other ? label + " · " + seriesName(view, secondary) : label, s)}
        >
          <span
            className="view-bar"
            style={{
              height: (100 * Math.abs(s.total)) / span + "%",
              bottom: (s.total < 0 ? zero + (100 * s.total) / span : zero) + "%",
              background: color(secondary ? 1 : 0),
            }}
          >
            {!secondary &&
              distribution.map(
                (total, j) => total > 0 && <i key={j} style={{ flexGrow: total, background: color(j) }} />,
              )}
          </span>
        </button>
      );
    }
    return (
      <div key={m.date} className="view-month">
        {bar(m, false)}
        {comparison && bar(comparison, true)}
        <span title={label}>
          {months.length > 7 && months.length <= 12 ? label.slice(0, 1) : label.slice(0, 3)}
          {months.length > 12 && m.date.endsWith("-01") && " ’" + m.date.slice(2, 4)}
        </span>
      </div>
    );
  });
  return (
    <section className="view-trend">
      <div className="view-plot" style={{ minWidth: months.length > 12 ? months.length * 40 : 0 }}>
        {ticks.map((t) => (
          <div className="view-grid" key={t} style={{ bottom: ((t - min) / span) * 100 + "%" }}>
            <span>{tick(t)}</span>
          </div>
        ))}
        {columns}
      </div>
    </section>
  );
}

function Ranking({ by, rows }: { by: Breakdown; rows: Entry[] }) {
  const { view, open } = useView();
  const [expanded, expand] = useState(false);
  const ranks = breakdown(rows, view, by);
  return (
    <section className="view-ranks">
      <div className="split">
        <h3>{by === "Merchants" && !view.versus && isMarkets(view.subject) ? "Stores" : by}</h3>
        <small>{view.currency || "CHF"}</small>
      </div>
      {ranks.slice(0, expanded ? undefined : 5).map((r, i) => (
        <button key={r.name} className="view-rank" onClick={() => open(r.name, r)}>
          <i style={{ background: color(i) }} />
          <Mark size={24} name={r.name} category={by === "Accounts" ? "Account" : r.rows[0].category} />
          <span className="grow" title={r.name}>
            {r.name}
          </span>
          <span className="num">{figures(r.total)}</span>
        </button>
      ))}
      {ranks.length > 5 && (
        <button className="rank-more" onClick={() => expand(!expanded)}>
          {expanded ? "Show fewer" : "Show all " + ranks.length}
          <ChevronDown />
        </button>
      )}
    </section>
  );
}
function MonthlyTable() {
  const { view, data, open } = useView();
  return (
    <div className="view-table">
      <table>
        <thead>
          <tr>
            <th>Month</th>
            {!data.other && <th>Entries</th>}
            <th>{data.other ? seriesName(view) : view.currency || "CHF"}</th>
            {data.other && <th>{seriesName(view, true)}</th>}
          </tr>
        </thead>
        <tbody>
          {data.months.map(({ date, recorded }, i) => (
            <tr key={date}>
              <td>
                {periodName(date).slice(0, 3)} {date.slice(0, 4)}
              </td>
              {!data.other && <td>{recorded ? data.months[i].rows.length : "—"}</td>}
              {[data.months[i], data.other?.months[i]].map(
                (s, k) =>
                  s && (
                    <td key={k}>
                      <button
                        disabled={!s.rows.length}
                        onClick={() =>
                          open(periodName(date) + (data.other ? " · " + seriesName(view, k === 1) : ""), s)
                        }
                      >
                        {s.rows.length ? figures(s.total) : "—"}
                      </button>
                    </td>
                  ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// The model may select and order these components. It cannot supply props, actions or code.
const leaf = { props: z.strictObject({}) };
const catalog = defineCatalog(schema, {
  components: {
    Layout: { ...leaf, slots: ["default"] },
    Trend: leaf,
    Merchants: leaf,
    Categories: leaf,
    Accounts: leaf,
    Table: leaf,
    Entries: leaf,
  },
  actions: {},
});
function List({ by }: { by?: Breakdown }) {
  const { view, data } = useView();
  const [second, choose] = useState(!data.rows.length && !!data.other?.rows.length);
  const { rows } = second && data.other ? data.other : data;
  const list = by ? <Ranking by={by} rows={rows} /> : <ViewRows rows={rows} />;
  if (!data.other) return list;
  return (
    <div className="view-group">
      <div className="segmented">
        {[false, true].map((other) => (
          <button key={String(other)} aria-pressed={other === second} onClick={() => choose(other)}>
            {seriesName(view, other)}
          </button>
        ))}
      </div>
      <div key={String(second)}>{rows.length ? list : <p className="muted">No matching entries</p>}</div>
    </div>
  );
}
const { registry } = defineRegistry(catalog, {
  components: {
    Layout: ({ children }) => <div className="view-blocks">{children}</div>,
    Trend,
    Merchants: () => <List by="Merchants" />,
    Categories: () => <List by="Categories" />,
    Accounts: () => <List by="Accounts" />,
    Table: MonthlyTable,
    Entries: () => <List />,
  },
});

function Layout({ blocks }: { blocks: Block[] }) {
  const { view } = useView();
  const [ranked, showRanks] = useState(blocks[0] !== "Trend");
  const ranks = blocks.find((b) => b === "Merchants" || b === "Accounts" || b === "Categories");
  const paired = !view.versus && blocks.length === 2 && blocks.includes("Trend") && ranks;
  const spec = {
    root: "layout",
    elements: {
      layout: { type: "Layout", props: {}, children: blocks },
      ...Object.fromEntries(blocks.map((type) => [type, { type, props: {}, children: [] }])),
    },
  };
  return (
    <div className="view-body" data-tab={paired ? (ranked ? "ranks" : "trend") : undefined}>
      {paired && (
        <div className="view-select">
          <button aria-pressed={!ranked} onClick={() => showRanks(false)}>
            Monthly
          </button>
          <button aria-pressed={ranked} onClick={() => showRanks(true)}>
            {paired === "Merchants" && isMarkets(view.subject) ? "Stores" : paired}
          </button>
        </div>
      )}
      <JSONUIProvider registry={registry}>
        <Renderer spec={spec} registry={registry} />
      </JSONUIProvider>
    </div>
  );
}

function Dates({ view, change, close }: { view: View; change: (v: View) => void; close: () => void }) {
  const [from, start] = useState(view.from),
    [to, end] = useState(view.to);
  const checked = viewSchema.safeParse({ ...view, from, to });
  return (
    <Modal title="Date range" close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (checked.success) {
            close();
            change(checked.data);
          }
        }}
      >
        <div className="segmented">
          {[3, 6, 12].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => {
                start(monthShift(today(), -n) + "-01");
                end(lastDay(monthShift(today(), -1)));
              }}
            >
              {n} months
            </button>
          ))}
        </div>
        <div className="pair">
          <Field label="From">
            <Input required type="date" value={from} onChange={(e) => start(e.target.value)} />
          </Field>
          <Field label="Through">
            <Input required type="date" value={to} onChange={(e) => end(e.target.value)} />
          </Field>
        </div>
        {!checked.success && <p className="error">Choose a valid range of up to 60 months.</p>}
        <Button type="submit" disabled={!checked.success}>
          Apply dates
        </Button>
      </form>
    </Modal>
  );
}
type Props = {
  view: View;
  requested?: Pick<View, "from" | "to">;
  disabled?: boolean;
  change: (next: View) => void;
  expand?: () => void;
  unpin?: () => void;
};
export default function GeneratedView({ view, requested, disabled, change, expand, unpin }: Props) {
  const { ledger, saved, updateViews } = useBook();
  const action = useAction();
  const [dates, edit] = useState(false);
  const [drill, select] = useState<{ title: string; ids: string[]; resume?: Resume } | null>(null);
  const [receipt, inspect] = useState("");
  const data = useMemo(() => readView(ledger, view), [ledger, view]);
  const selected = ledger.byId.get(receipt);
  const pinned = saved?.find((s) => s.id === digest(view));
  const alternative = useMemo(() => latestRange(ledger, view, data), [ledger, view, data]);
  const nowRecorded = useMemo(
    () => requested && readView(ledger, { ...view, ...requested }).months.some((month) => month.recorded),
    [ledger, view, requested],
  );
  const table = view.blocks.includes("Table");
  const refunds = view.measure === "spending" ? data.rows.filter((r) => r.cents > 0).length : 0;
  const unrecorded = data.months.filter((m) => !m.recorded).length;
  const missing = [...new Set([...data.missing, ...(data.other?.missing || [])])];
  const available = data.rows.length > 0 || !!data.other?.rows.length;
  const title = viewName(view);
  const showRows = (title: string, rows: Entry[]) => select({ title, ids: rows.map((r) => r.id) });
  const open = (title: string, bucket: Bucket) => showRows(title, bucket.rows);
  const rows = drill?.ids.flatMap((id) => ledger.byId.get(id) ?? []) || [];
  const plus =
    data.months.length > 1 &&
    !unrecorded &&
    !missing.length &&
    view.from.endsWith("-01") &&
    view.to === lastDay(view.to.slice(0, 7));
  const stores = isMarkets(view.subject);
  const caption =
    view.measure === "spending"
      ? count(data.rows.length - refunds, "purchase") + (refunds ? " · " + count(refunds, "refund") : "")
      : count(data.rows.length, "entry");
  const excludedGroceries = data.otherGroceries.length > 0 && (
    <button className="with-icon text-link" onClick={() => showRows("Other groceries", data.otherGroceries)}>
      Review {count(data.otherGroceries.length, "other grocery entry")} <ChevronRight className="subicon" />
    </button>
  );
  const coverage = sourceNotice(data);
  const caveat = !!coverage || unrecorded > 0 || missing.length > 0 || data.unpaired.length > 0;
  const suggestion = alternative && (
    <button
      className="view-alternative"
      disabled={disabled}
      onClick={() => change({ ...view, ...alternative })}
    >
      <span className="with-icon text-link">
        Use {rangeName({ ...view, ...alternative })}
        <ChevronRight className="subicon" />
      </span>
      {coverage && (
        <small>{displayName(new Intl.ListFormat("en-GB").format(data.sources))} entries in every month</small>
      )}
    </button>
  );
  return (
    <Context
      value={{
        view,
        data,
        open,
        inspect: (r, shown) => {
          if (drill) select({ ...drill, resume: { id: r.id, shown } });
          inspect(r.id);
        },
      }}
    >
      <section className="generated" aria-label={title}>
        <header className="view-heading">
          {stores ? <ShoppingBasket /> : <Wallet />}
          <div className="view-label">
            <h2>{title}</h2>
            {data.other && available && caveat && <span className="partial">Partial</span>}
            <button
              disabled={disabled}
              onClick={() => edit(true)}
              aria-label={"Change dates, " + rangeName(view)}
            >
              {rangeName(view)}
              <ChevronDown />
            </button>
          </div>
          {available && (
            <button
              className="mini"
              disabled={disabled}
              title={table ? "Show chart" : "Show table"}
              aria-label={table ? "Show chart" : "Show table"}
              onClick={() =>
                change({
                  ...view,
                  blocks: table
                    ? view.versus
                      ? ["Trend"]
                      : ["Trend", view.subject ? "Merchants" : "Categories"]
                    : ["Table"],
                })
              }
            >
              {table ? <ChartNoAxesColumn /> : <Table2 />}
            </button>
          )}
          <button
            className="mini pin"
            aria-pressed={!!pinned}
            title={pinned ? "Unpin view" : "Pin view"}
            aria-label={pinned ? "Unpin view" : "Pin view"}
            disabled={action.busy}
            onClick={() =>
              action.run(async () => {
                await updateViews(pinned ? { remove: pinned.id } : { save: view });
                if (pinned) unpin?.();
              })
            }
          >
            {pinned ? <BookmarkCheck /> : <Bookmark />}
          </button>
          {expand && (
            <button className="mini" title="Expand view" aria-label="Expand view" onClick={expand}>
              <Expand />
            </button>
          )}
        </header>
        {action.error}
        {data.reportingStart && (
          <Link className="view-warning" to="/settings#data">
            Reports start in {periodName(data.reportingStart.slice(0, 7))}. Change start date
          </Link>
        )}
        {requested &&
          (nowRecorded ? (
            <button
              className="view-warning"
              disabled={disabled}
              onClick={() => change({ ...view, ...requested })}
            >
              New records · Show {rangeName(requested)} <ChevronRight className="subicon" />
            </button>
          ) : (
            <p className="view-warning">No records for {rangeName(requested)}. Showing earlier dates.</p>
          ))}
        {available ? (
          <>
            {data.other ? (
              <div className="view-comparison">
                {[data, data.other].map((series, i) => {
                  const name = seriesName(view, i === 1);
                  return (
                    <button key={i} disabled={!series.rows.length} onClick={() => open(name, series)}>
                      <small>
                        <i style={{ background: color(i) }} />
                        {name}
                      </small>
                      {series.rows.length ? (
                        <span className="figure">
                          <span>{view.currency || "CHF"}</span> {figures(series.total)}
                        </span>
                      ) : (
                        "No matches"
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="view-total">
                <button
                  className="figure"
                  onClick={() => open(title, data)}
                  aria-label={money(data.total, view.currency)}
                >
                  <span>{view.currency || "CHF"}</span> {figures(data.total)}
                </button>
                {caveat ? (
                  <span className="partial">Partial</span>
                ) : (
                  plus && (
                    <span>{money(Math.round(data.total / data.months.length), view.currency)} / month</span>
                  )
                )}
              </div>
            )}
            <Layout blocks={view.blocks} />
            <footer>
              {!data.other && (
                <button className="receipts-link" onClick={() => open(title, data)}>
                  {caption}
                  <ChevronRight />
                </button>
              )}
              <details
                onToggle={(event) => {
                  if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: "nearest" });
                }}
              >
                <summary>
                  How it’s counted
                  <ChevronDown />
                </summary>
                <div>
                  <p>
                    {shortDate(view.from, true)} – {shortDate(view.to, true)}.{" "}
                    {view.currency
                      ? "Only original " + view.currency + " entries."
                      : "Converted at saved rates for each transaction date."}
                  </p>
                  <p>
                    {view.measure === "spending" ? "Purchases less refunds. " : ""}Transfers, card payments
                    and top-ups stay out.
                  </p>
                  {stores && (
                    <p>
                      Recognised supermarket names, including Coop and Migros. Convenience stores, fuel,
                      pharmacies and restaurants are excluded where identified. A store name can’t tell us
                      what was in the basket.
                    </p>
                  )}
                  {excludedGroceries}
                </div>
              </details>
            </footer>
          </>
        ) : (
          <div className="view-empty">
            <strong>
              {missing.length
                ? "No converted amounts"
                : unrecorded === data.months.length
                  ? "No records for these dates"
                  : "No matching entries"}
            </strong>
            {excludedGroceries}
            {suggestion ||
              (!data.reportingStart && (
                <Link className="text-link" to="/files">
                  Check statements
                </Link>
              ))}
          </div>
        )}
        {coverage &&
          (data.sourceGaps.length === 1 ? (
            <p className="view-warning">{coverage}</p>
          ) : (
            <details className="view-warning">
              <summary>{coverage}</summary>
              {data.sourceGaps.map((gap) => (
                <p key={gap}>{gap}</p>
              ))}
            </details>
          ))}
        {available && suggestion}
        {data.unpaired.length > 0 && (
          <button className="view-warning" onClick={() => showRows("Unpaired transfers", data.unpaired)}>
            {count(data.unpaired.length, "unpaired transfer entry")} excluded{" "}
            <ChevronRight className="subicon" />
          </button>
        )}
        {available && !!unrecorded && (
          <p className="view-warning">{count(unrecorded, "month")} without records. Gaps are unknown.</p>
        )}
        {missing.length > 0 && (
          <button className="view-warning" onClick={() => showRows("Missing exchange rates", missing)}>
            {missing.length} excluded for missing exchange rates <ChevronRight className="subicon" />
          </button>
        )}
      </section>
      {dates && <Dates view={view} change={change} close={() => edit(false)} />}
      {selected ? (
        <EntryDetail
          range={{ from: view.from, to: view.to }}
          key={selected.id}
          row={selected}
          close={() => inspect("")}
        />
      ) : (
        drill && (
          <Modal title={drill.title} sheet close={() => select(null)}>
            <ViewRows rows={rows} resume={drill.resume} />
          </Modal>
        )
      )}
    </Context>
  );
}
