import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import type { View } from "../core/views.ts";
import { useSearchParams } from "react-router";
import { makeLedger, preferredYear } from "../core/ledger.ts";
import type { Filter, Ledger } from "../core/ledger.ts";
import { months, monthShift, missingRateYears, today } from "../core/money.ts";
import type { Book, Change, Quotes, Statement } from "../core/model.ts";
import { api, errorText } from "./api.ts";
import type { User, Session } from "./api.ts";
import { Brand, Busy, ErrorNotice } from "./ui.tsx";
import { Button } from "~/components/ui/button";

type Saved = { id: string; view: View };
type State = {
  saved: Saved[] | undefined;
  updateViews: (action: { save: View } | { remove: string }) => Promise<void>;
  user: User;
  ai: Session["ai"];
  setAi: (value: Session["ai"]) => void;
  firecrawl: Session["firecrawl"];
  setFirecrawl: (mode: Session["firecrawl"]) => void;
  book: Book;
  ledger: Ledger;
  quotes: Quotes;
  quoteIssue: string;
  refresh: () => Promise<void>;
  refreshQuotes: () => Promise<void>;
  save: (change: Change) => Promise<void>;
  undo: (change: Pick<Change, "type" | "id">) => Promise<void>;
  act: (action: string, body: object) => Promise<void>;
};
const Context = createContext<State | null>(null);
export function useBook() {
  const state = useContext(Context);
  if (!state) throw new Error("Household data unavailable.");
  return state;
}

export function BookProvider({
  user,
  ai: initial,
  firecrawl: initialSearch,
  children,
}: {
  user: User;
  ai: Session["ai"];
  firecrawl: Session["firecrawl"];
  children: ReactNode;
}) {
  const [ai, setAi] = useState(initial);
  const [firecrawl, setFirecrawl] = useState(initialSearch);
  const [saved, setSaved] = useState<Saved[]>();
  const viewVersion = useRef(0);
  const updateViews = useCallback(async (action?: { save: View } | { remove: string }) => {
    const id = ++viewVersion.current;
    const result = await api<Saved[]>("views", action);
    if (id === viewVersion.current) setSaved(result);
  }, []);
  const [book, setBook] = useState<Book>();
  const [problem, setProblem] = useState("");
  const [quotes, setQuotes] = useState<Quotes>({});
  const [quoteIssue, setQuoteIssue] = useState("");
  const version = useRef(0);
  const reload = useCallback(async () => {
    const id = ++version.current;
    const data = await api<Book>("book");
    if (version.current === id) {
      setBook(data);
      setProblem("");
    }
  }, []);
  const refreshQuotes = useCallback(async () => {
    try {
      setQuotes(await api<Quotes>("quotes"));
      setQuoteIssue("");
    } catch {
      setQuoteIssue("Current rates unavailable. Check the dates below.");
    }
  }, []);
  useEffect(() => {
    const channel = new BroadcastChannel("household");
    function sync() {
      if (!document.hidden) reload().catch((error) => setProblem(errorText(error)));
    }
    function resume() {
      if (!document.hidden) {
        sync();
        void updateViews().catch(() => setSaved((previous) => previous ?? []));
        void refreshQuotes();
      }
    }
    channel.onmessage = sync;
    document.addEventListener("visibilitychange", resume);
    const timer = setInterval(() => {
      if (document.hidden) return;
      api<Session>("session")
        .then(({ user: current, ai: settings, firecrawl: mode }) => {
          setAi(settings);
          setFirecrawl(mode);
          if (current?.id !== user.id || !current?.verified || !current.role) location.replace("/");
        })
        .catch(() => setProblem("Could not verify access. Reconnect and try again."));
    }, 60_000);
    resume();
    return () => {
      clearInterval(timer);
      channel.close();
      document.removeEventListener("visibilitychange", resume);
    };
  }, [user.id, refreshQuotes, reload, updateViews]);
  const ledger = useMemo(() => book && makeLedger(book), [book]);
  if (problem || !book || !ledger)
    return (
      <main className="welcome">
        <section>
          <Brand />
          {problem ? (
            <>
              <ErrorNotice message={problem} />
              <Button onClick={() => location.reload()}>Try again</Button>
            </>
          ) : (
            <Busy>Reading statements…</Busy>
          )}
        </section>
      </main>
    );
  async function refresh() {
    const channel = new BroadcastChannel("household");
    channel.postMessage("refresh");
    channel.close();
    await reload();
  }
  async function act(action: string, body: object) {
    await api(action, body);
    await refresh();
  }
  return (
    <Context
      value={{
        user,
        ai,
        setAi,
        firecrawl,
        setFirecrawl,
        saved,
        updateViews,
        book,
        ledger,
        quotes,
        quoteIssue,
        refresh,
        refreshQuotes,
        act,
        save: (c) => act("change", c),
        undo: ({ type, id }) => act("undo", { type, id }),
      }}
    >
      {children}
    </Context>
  );
}

export function link(filters: Filter = {}) {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) query.set(k, v);
  return "/activity" + (query.size ? "?" + query.toString() : "");
}

export function usePeriod(defaultMonth = false, fallback?: string) {
  const { ledger, book } = useBook();
  const [search, setSearch] = useSearchParams();
  const first = ledger.start?.slice(0, 7) ?? "";
  const fallbackDate = defaultMonth ? today() : preferredYear(ledger) || today();
  const param = search.get("period") ?? fallback;
  const requested =
    param && /^\d{4}(-(0[1-9]|1[0-2]))?$/.test(param) ? param : fallbackDate.slice(0, defaultMonth ? 7 : 4);
  const period = (requested.length === 4 ? requested + "-01" : requested) < first ? first : requested;
  const year = period.slice(0, 4);
  const years = new Set([year, today().slice(0, 4), ...ledger.rows.map((r) => r.date.slice(0, 4))]);
  if (first) years.add(first.slice(0, 4));
  if (defaultMonth) {
    years.add(String(Number(year) + 1));
    years.add(String(Number(year) - 1));
    for (const c of book.changes) if (c.type === "plan") years.add(c.first.slice(0, 4));
  }
  function setPeriod(value: string) {
    const next = new URLSearchParams(search);
    next.set("period", value);
    setSearch(next);
  }
  const annual = period.length === 4;
  const ordered = [...years]
    .filter((y) => y >= first.slice(0, 4))
    .sort()
    .reverse();
  const step = (n: number) => (annual ? String(Number(year) + n) : monthShift(period, n));
  const month = months[Number(period.slice(5)) - 1];
  const picker = (
    <div className="date-controls">
      <button
        className="mini"
        aria-label={annual ? "Previous year" : "Previous month"}
        disabled={period === first || step(-1).slice(0, 4) < ordered[ordered.length - 1]}
        onClick={() => setPeriod(step(-1))}
      >
        <ChevronLeft />
      </button>
      <label>
        <span aria-hidden>
          {annual ? "Full year" : month} {year}
        </span>
        <span className="short" aria-hidden>
          {annual ? "Year" : month.slice(0, 3)} {year}
        </span>
        <ChevronDown />
        <select aria-label="Reporting period" value={period} onChange={(e) => setPeriod(e.target.value)}>
          {ordered.map((y) => (
            <optgroup key={y} label={y}>
              {y + "-01" >= first && <option value={y}>Full year {y}</option>}
              {months.map((m, i) => {
                const value = y + "-" + String(i + 1).padStart(2, "0");
                return (
                  value >= first && (
                    <option key={value} value={value}>
                      {m} {y}
                    </option>
                  )
                );
              })}
            </optgroup>
          ))}
        </select>
      </label>
      <button
        className="mini"
        aria-label={annual ? "Next year" : "Next month"}
        disabled={step(1).slice(0, 4) > ordered[0]}
        onClick={() => setPeriod(step(1))}
      >
        <ChevronRight />
      </button>
    </div>
  );
  return { period, year, picker, setPeriod };
}

export async function loadRates(items: Statement[], rates: Book["rates"], progress: (s: string) => void) {
  const failures: string[] = [];
  for (const { base, year } of missingRateYears(items, rates)) {
    progress(`Getting ${year} ${base} rates…`);
    try {
      await api("rates", { base, year });
    } catch {
      failures.push(base + " " + year);
    }
  }
  return failures;
}
