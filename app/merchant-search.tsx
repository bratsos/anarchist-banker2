import { useEffect, useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { Button } from "~/components/ui/button";
import type { Decision } from "../core/ai.ts";
import { merchantQuery, searchBatchSize } from "../core/merchants.ts";
import type { MerchantResult, SearchMode, SearchResponse } from "../core/merchants.ts";
import type { MerchantMatch } from "../core/model.ts";
import type { PayeeGroup } from "../core/review.ts";
import { api, errorText } from "./api.ts";
import { Modal, useAction } from "./ui.tsx";

export function merchantTerms(groups: PayeeGroup[]) {
  const terms = new Map<string, { id: string; query: string; suggested: boolean; names: string[] }>();
  for (const { name, rows, previous } of groups) {
    if (previous.length) continue;
    const term = merchantQuery(rows);
    if (!term) continue;
    const prior = terms.get(term.query);
    if (prior) prior.names.push(name);
    else terms.set(term.query, { ...term, id: rows[0].id, names: [name] });
  }
  return [...terms.values()].sort((a, b) => Number(b.suggested) - Number(a.suggested));
}

export function MerchantSource({ item }: { item: MerchantMatch }) {
  return (
    <div className="merchant-source">
      <a className="text-link" href={item.url} rel="noreferrer" target="_blank">
        {item.title}
        {"\u00a0"}
        <ArrowUpRight size={13} className="inline" />
      </a>
      <small className="block">{new URL(item.url).hostname}</small>
      {item.description && <p>{item.description}</p>}
    </div>
  );
}

function waitForLimit(seconds: number, signal: AbortSignal, show: (n: number) => void) {
  signal.throwIfAborted();
  return new Promise<void>((resolve) => {
    const end = Date.now() + seconds * 1000;
    show(seconds);
    const timer = setInterval(() => {
      const left = Math.ceil((end - Date.now()) / 1000);
      if (left > 0) show(left);
      else finish();
    }, 1000);
    function finish() {
      clearInterval(timer);
      signal.removeEventListener("abort", finish);
      show(0);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

export function SearchPreview({
  terms,
  mode,
  model,
  back,
  done,
}: {
  terms: ReturnType<typeof merchantTerms>;
  mode: SearchMode;
  model?: Decision | null;
  back: () => void;
  done: (results: Map<string, MerchantResult>, notice: string, categorize: boolean) => void;
}) {
  const suggested = terms.filter((t) => t.suggested).map((t) => t.query);
  const [checked, select] = useState(() => new Set(suggested));
  const [classify, enable] = useState(!!model);
  const [count, setCount] = useState(0);
  const [waiting, setWaiting] = useState(0);
  const action = useAction();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const selected = terms.filter((t) => checked.has(t.query));
  const onlySuggested = selected.length === suggested.length && selected.every((term) => term.suggested);

  async function search() {
    const controller = new AbortController();
    pending.current = controller;
    const found = new Map<string, MerchantResult>();
    let credits: number | undefined = 0;
    let count = 0;
    let reused = 0;
    let pauses = 0;
    let error = "";
    setCount(0);
    try {
      while (count < selected.length) {
        controller.signal.throwIfAborted();
        const batch = selected.slice(count, count + searchBatchSize);
        const result = await api<SearchResponse>(
          "firecrawl",
          {
            intent: "search",
            mode,
            terms: batch.map(({ id, query }) => ({ id, query })),
          },
          controller.signal,
        );
        for (const item of result.results) {
          const term = batch.find((t) => t.query === item.query);
          if (term) for (const name of term.names) found.set(name, item);
          if (item.cached) reused++;
        }
        count += result.results.length;
        setCount(count);
        credits =
          credits === undefined || result.credits === undefined ? undefined : credits + result.credits;
        if (result.results.length) pauses = 0;
        if (result.retryAfter && result.retryAfter <= 120 && pauses < 2) {
          // Retry only a rejected search, never a timeout or a completed merchant.
          pauses++;
          await waitForLimit(result.retryAfter, controller.signal, setWaiting);
          if (controller.signal.aborted) {
            error = "Stopped. Completed searches are saved.";
            break;
          }
        } else if (result.error || !result.results.length) {
          error = result.error || "No response from Firecrawl.";
          break;
        }
      }
    } catch (e) {
      error = controller.signal.aborted ? "Stopped. Requests already sent may use credits." : errorText(e);
      credits = undefined;
    } finally {
      pending.current = null;
      setWaiting(0);
    }
    if (!count && error && !controller.signal.aborted) throw new Error(error);
    const summary = [
      count - reused + " searched",
      reused && reused + " reused",
      credits !== undefined && credits + " Firecrawl credits",
    ]
      .filter(Boolean)
      .join(" · ");
    done(
      found,
      [summary, error].filter(Boolean).join(". "),
      classify && !error && !controller.signal.aborted,
    );
  }
  return (
    <Modal title="Search with Firecrawl" close={() => (action.busy ? pending.current?.abort() : back())} wide>
      <p className="text-sm">
        {mode === "standard"
          ? "Firecrawl and its providers may retain checked terms."
          : "Only checked terms go to Firecrawl with Enterprise ZDR."}{" "}
        {suggested.length < terms.length && "Selecting all may include personal names."}
      </p>
      <div className="split">
        <strong aria-live="polite">
          {checked.size} of {terms.length} selected
        </strong>
        <div className="flex w-full items-center justify-between gap-3 text-[13px] sm:w-auto sm:gap-4 sm:text-sm [&>button]:min-h-8 [&>button:disabled]:opacity-50">
          <button
            className="text-link"
            disabled={action.busy || checked.size === terms.length}
            onClick={() => select(new Set(terms.map((t) => t.query)))}
          >
            Select all
          </button>
          {suggested.length > 0 && suggested.length < terms.length && (
            <button
              className="text-link"
              disabled={action.busy || onlySuggested}
              onClick={() => select(new Set(suggested))}
            >
              Likely businesses
            </button>
          )}
          <button
            className="text-link"
            disabled={action.busy || !checked.size}
            onClick={() => select(new Set())}
          >
            Clear all
          </button>
        </div>
      </div>
      <div className="choice-rows">
        {terms.map(({ query }) => (
          <div key={query} className="line">
            <label>
              <input
                type="checkbox"
                checked={checked.has(query)}
                disabled={action.busy}
                onChange={(e) => {
                  const next = new Set(checked);
                  if (e.target.checked) next.add(query);
                  else next.delete(query);
                  select(next);
                }}
              />
              <span>{query}</span>
            </label>
          </div>
        ))}
      </div>
      {model && (
        <label className="check text-sm">
          <input
            type="checkbox"
            checked={classify}
            disabled={action.busy}
            onChange={(e) => enable(e.target.checked)}
          />
          <span>
            Auto-categorize web matches
            <small className="block">
              Shares terms, public results and category options with OpenRouter · ZDR only
            </small>
          </span>
        </label>
      )}
      {action.error}
      <div className="split">
        {!action.busy && (
          <small>
            Uses Firecrawl{model && classify ? " and OpenRouter" : ""} credits · New searches only
          </small>
        )}
        <div
          className={action.busy ? "flex w-full items-center justify-between gap-3" : "actions max-sm:w-full"}
        >
          {action.busy ? (
            <>
              <span role="status" className="text-sm">
                {count} of {checked.size} searched
                {waiting ? (
                  <span className="block text-xs tabular-nums">Rate limit · Resuming in {waiting}s</span>
                ) : (
                  "…"
                )}
              </span>
              <Button variant="outline" onClick={() => pending.current?.abort()}>
                Stop
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={back}>
                Back
              </Button>
              <Button disabled={!checked.size} onClick={() => action.run(search)}>
                {checked.size
                  ? "Search " + checked.size + (checked.size === 1 ? " merchant" : " merchants")
                  : "Search selected"}
              </Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
