import { Mark } from "./marks.tsx";
import { Toolbar } from "./toolbar.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CategoryReview } from "./review.tsx";
import {
  buildColumnsJobPayload,
  LayoutReview,
  parseAiColumnResult,
} from "./layout-review.tsx";
import type { AiColumnResolution, PendingFile, ReviewedFiles } from "./layout-review.tsx";
import { Manual } from "./cash.tsx";
import { Link } from "react-router";
import { ArrowRight, Check, CloudUpload, Plus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { AiHandoffBar, buildPromptForFlow, providerLabel } from "./ai-connect.tsx";
import { api, createAiJob, download, errorText, getAiJob } from "./api.ts";
import type { AiJob, AiProvider } from "./api.ts";
import { useBook, link, loadRates } from "./book.tsx";
import { Modal, Busy, useAction } from "./ui.tsx";
import type { BankTable } from "../core/layout.ts";
import { accountName } from "../core/model.ts";
import type { Document, Statement } from "../core/model.ts";
import { shortDate, money, periodName } from "../core/money.ts";
import { parseFile } from "./read-file.ts";

type Result = {
  pending?: PendingFile;
  name: string;
  issue?: string;
  entries?: number;
  id?: string;
  added?: boolean;
  skipped?: number;
};

type ColumnsJobState = {
  job: AiJob | null;
  creating: boolean;
  waiting: boolean;
  client: string;
  resolution?: AiColumnResolution;
  error?: string;
};

type ReviewModalState = {
  files: PendingFile[];
  autoOpenRouter?: boolean;
};

async function detectDelimiterHint(file: File, table: BankTable): Promise<string> {
  if (table.source === "pdf") return "pdf";
  if (file.name.toLowerCase().endsWith(".xlsx")) return "xlsx";
  try {
    const firstLine = (await file.slice(0, 4096).text()).replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "";
    if (firstLine.includes(";")) return ";";
    if (firstLine.includes("\t")) return "\t";
    return ",";
  } catch {
    return ",";
  }
}
const template =
  "Date,Description,Account,Amount,Currency,Type,Reference,Category\n2025-04-01,Rent,Current,750.00,EUR,Income,example-1,Rent\n2025-04-02,Grocer,Current,-35.70,EUR,Expense,example-2,Groceries\n";

function Sources() {
  const { book, ledger, user, act } = useBook();
  const [selected, select] = useState<Document>();
  const action = useAction();
  const only = new Map<string, number>();
  for (const r of ledger.allRows)
    if (r.sources.length === 1) only.set(r.sources[0], (only.get(r.sources[0]) ?? 0) + 1);
  if (!book.documents.length) return null;
  return (
    <section className="panel">
      <div className="section-title">
        <h2>Sources</h2>
        <span className="muted">{book.documents.length} saved</span>
      </div>
      {book.documents.map((d) => {
        const file = d.statement;
        const dates = file.entries.map((r) => r.date).sort();
        const to = file.flex ? file.balance?.date : (dates.at(-1) ?? file.balance?.date);
        const start = file.flex?.history[0]?.from ?? file.flex?.history[0]?.date ?? dates[0];
        const range = start && start !== to ? shortDate(start, true) + " – " : "";
        const target = file.entries.length ? link({ document: d.id }) : "/wealth";
        return (
          <div className="line" key={d.id}>
            <Link className="flex min-w-0 flex-1 items-center gap-3" to={target}>
              <Mark name={accountName(file)} category="Account" size={28} />
              <div className="min-w-0 flex-1">
                <strong className="filename">{d.filename}</strong>
                <small>
                  {accountName(file)} · {range}
                  {to && shortDate(to, true)}
                </small>
                {file.skipped > 0 && <small className="block">{file.skipped} unsettled or reversed</small>}
              </div>
              <span className="num">
                {file.entries.length ? file.entries.length.toLocaleString("en") : "Balance"}
              </span>
            </Link>
            {user.role === "owner" && (
              <Button
                size="icon"
                variant="ghost"
                aria-label={"Remove " + d.filename}
                onClick={() => select(d)}
              >
                <Trash2 />
              </Button>
            )}
          </div>
        );
      })}
      {selected && (
        <Modal title="Remove this source?" close={() => select(undefined)}>
          <p className="filename">{selected.filename}</p>
          <p>
            {selected.statement.account} · {selected.statement.holder || "Shared"}
          </p>
          {selected.statement.manual ? (
            <p>
              {money(selected.statement.entries[0].cents, selected.statement.currency)} ·{" "}
              {shortDate(selected.statement.entries[0].date, true)}
            </p>
          ) : (
            <p>
              {only.get(selected.id) === 1
                ? "One entry relies"
                : (only.get(selected.id) ?? 0) + " entries rely"}{" "}
              on this file alone. Other copies stay in the household. Your original file is untouched.
            </p>
          )}
          {action.error}
          <div className="actions">
            <Button variant="outline" onClick={() => select(undefined)}>
              Keep
            </Button>
            <Button
              disabled={action.busy}
              variant="destructive"
              onClick={() =>
                action.run(async () => {
                  await act("forget", { id: selected.id });
                  select(undefined);
                })
              }
            >
              Remove
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}

export default function Imports() {
  const { book, ledger, refresh, user, ai } = useBook();
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [manual, setManual] = useState(false);
  const [holder, setHolder] = useState(user.role === "member" ? user.name : "");
  const [progress, setProgress] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [review, setReview] = useState<ReviewModalState>();
  const [columnJobs, setColumnJobs] = useState<Record<string, ColumnsJobState>>({});
  const [warning, setWarning] = useState("");
  const [current, setCurrent] = useState(0);
  const [total, setTotal] = useState(0);
  const active = useRef(false);
  const startedJobIds = useRef(new Set<string>());
  const pollingInFlight = useRef(new Set<string>());
  const columnJobsRef = useRef(columnJobs);
  const reviewRef = useRef(review);
  useEffect(() => {
    columnJobsRef.current = columnJobs;
  }, [columnJobs]);
  useEffect(() => {
    reviewRef.current = review;
  }, [review]);

  async function importFiles(files: File[], prepared?: ReviewedFiles) {
    if (active.current || !files.length) return;
    active.current = true;
    if (!prepared) setResults([]);
    setTotal(files.length);
    setCurrent(0);
    setWarning("");
    const parsed: Statement[] = [];
    try {
      for (const [i, file] of files.entries()) {
        const step = (s: string) => setProgress(`${i + 1} of ${files.length} · ${s}`);
        step("Reading " + file.name);
        const result: Result = { name: file.name };
        try {
          const item = prepared?.statements.get(file) ?? (await parseFile(file, step));
          if ("source" in item) {
            const delimiterHint = await detectDelimiterHint(file, item);
            result.pending = { file, table: item, delimiterHint };
          } else {
            const selected = holder.trim();
            if (selected && selected.toLowerCase() !== "shared")
              item.holder = names.find((n) => n.toLowerCase() === selected.toLowerCase()) ?? selected;
            step("Saving " + file.name);
            const { added, id } = await api<{ added: boolean; id: string }>("import", {
              statement: item,
              filename: file.name,
            });
            parsed.push(item);
            Object.assign(result, { id, added, skipped: item.skipped, entries: item.entries.length });
          }
        } catch (error) {
          result.issue = errorText(error);
        }
        setCurrent(i + 1);
        setResults((prev) => [...prev.filter((r) => r.pending?.file !== file), result]);
      }
      if (parsed.length) {
        if (
          prepared &&
          !book.changes.some(
            (c) => c.type === "layout" && JSON.stringify(c) === JSON.stringify(prepared.layout),
          )
        ) {
          try {
            await api("change", prepared.layout);
          } catch (error) {
            setWarning("Statements imported. Could not save this layout. " + errorText(error));
          }
        }
        const failed = await loadRates(parsed, book.rates, setProgress);
        if (failed.length)
          setWarning(
            (message) =>
              (message && message + " ") + "Missing rates for " + failed.join(", ") + ". Retry in Settings.",
          );
        setProgress("Checking overlaps and transfers…");
        await refresh();
      }
    } catch (error) {
      setWarning(errorText(error));
    } finally {
      active.current = false;
      setProgress("");
    }
  }
  const busy = !!progress;
  const pending = useMemo(() => results.flatMap((r) => (r.pending ? [r.pending] : [])), [results]);
  const groups = useMemo(() => {
    const map = new Map<string, PendingFile[]>();
    for (const item of pending) {
      const group = map.get(item.table.id) ?? [];
      group.push(item);
      map.set(item.table.id, group);
    }
    return map;
  }, [pending]);
  const layouts = useMemo(
    () => new Map(book.changes.filter((c) => c.type === "layout").map((c) => [c.id, c])),
    [book.changes],
  );
  const unknownGroupEntries = useMemo(
    () => [...groups.entries()].filter(([id]) => !layouts.has(id)),
    [groups, layouts],
  );
  const groupsRef = useRef(groups);
  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);

  const createColumnsJob = useCallback((tableId: string, files: PendingFile[]) => {
    startedJobIds.current.add(tableId);
    setColumnJobs((prev) => ({
      ...prev,
      [tableId]: {
        job: prev[tableId]?.job ?? null,
        creating: true,
        waiting: false,
        client: prev[tableId]?.client ?? "Claude",
        error: undefined,
      },
    }));
    void createAiJob({
      kind: "columns",
      payload: buildColumnsJobPayload(files, files[0].delimiterHint),
      returnPath: "/#/files",
    })
      .then((job) => {
        setColumnJobs((prev) => ({
          ...prev,
          [tableId]: {
            job,
            creating: false,
            waiting: false,
            client: prev[tableId]?.client ?? "Claude",
            resolution: prev[tableId]?.resolution,
            error: undefined,
          },
        }));
      })
      .catch((err) => {
        setColumnJobs((prev) => ({
          ...prev,
          [tableId]: {
            job: prev[tableId]?.job ?? null,
            creating: false,
            waiting: false,
            client: prev[tableId]?.client ?? "Claude",
            error: errorText(err),
          },
        }));
      });
  }, []);

  // Eagerly create a pending columns job as soon as an unknown file group is parsed so
  // clicking "Open in Claude" is a synchronous <a target="_blank"> click (popup-blocker safe).
  useEffect(() => {
    for (const [id, files] of unknownGroupEntries) {
      if (!startedJobIds.current.has(id)) {
        createColumnsJob(id, files);
      }
    }
    // Clean up only once the pending file group has been imported/cleared from groups
    // (not when save_layout saves a layout decision to D1 while we're awaiting the job result).
    for (const id of [...startedJobIds.current]) {
      if (!groups.has(id)) {
        startedJobIds.current.delete(id);
        setColumnJobs((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    }
  }, [unknownGroupEntries, groups, createColumnsJob]);

  const pollColumnsJob = useCallback(async (tableId: string) => {
    const currentState = columnJobsRef.current[tableId];
    const jobId = currentState?.job?.id;
    if (!jobId || currentState.resolution || pollingInFlight.current.has(tableId)) return;
    const files = groupsRef.current.get(tableId);
    if (!files?.length) return;
    pollingInFlight.current.add(tableId);
    try {
      const updated = await getAiJob(jobId);
      const resolution =
        updated.status === "completed"
          ? parseAiColumnResult(files[0].table, updated.result, updated.id)
          : null;
      if (resolution) {
        const wasWaiting = Boolean(columnJobsRef.current[tableId]?.waiting);
        setColumnJobs((prev) => {
          const existing = prev[tableId];
          if (!existing || existing.job?.id !== jobId) return prev;
          return {
            ...prev,
            [tableId]: { ...existing, job: updated, waiting: false, resolution, error: undefined },
          };
        });
        if (!reviewRef.current && wasWaiting) {
          setReview({ files });
        }
      } else {
        setColumnJobs((prev) => {
          const existing = prev[tableId];
          if (!existing || existing.job?.id !== jobId) return prev;
          return { ...prev, [tableId]: { ...existing, job: updated } };
        });
      }
    } catch {
      // Keep polling silently on transient network hiccups.
    } finally {
      pollingInFlight.current.delete(tableId);
    }
  }, []);

  const hasActiveColumnsJobs = Object.values(columnJobs).some(
    (s) => Boolean(s.job) && !s.resolution && s.job?.status !== "completed",
  );
  const hasWaitingColumnsJobs = Object.values(columnJobs).some(
    (s) => s.waiting && Boolean(s.job) && !s.resolution,
  );

  useEffect(() => {
    if (!hasActiveColumnsJobs) return;
    function pollAll() {
      if (document.hidden) return;
      for (const [id, state] of Object.entries(columnJobsRef.current)) {
        if (state.job && !state.resolution && state.job.status !== "completed") {
          void pollColumnsJob(id);
        }
      }
    }
    window.addEventListener("focus", pollAll);
    document.addEventListener("visibilitychange", pollAll);
    const timer = hasWaitingColumnsJobs
      ? window.setInterval(() => {
          if (document.hidden) return;
          for (const [id, state] of Object.entries(columnJobsRef.current)) {
            if (state.waiting && state.job && !state.resolution) {
              void pollColumnsJob(id);
            }
          }
        }, 2000)
      : undefined;
    return () => {
      window.removeEventListener("focus", pollAll);
      document.removeEventListener("visibilitychange", pollAll);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [hasActiveColumnsJobs, hasWaitingColumnsJobs, pollColumnsJob]);

  function markColumnsLaunched(tableId: string, provider: AiProvider | "copy") {
    const client = provider === "copy" ? "your AI" : providerLabel(provider);
    setColumnJobs((prev) => {
      const existing = prev[tableId];
      return {
        ...prev,
        [tableId]: {
          job: existing?.job ?? null,
          creating: existing?.creating ?? false,
          waiting: true,
          client,
          resolution: existing?.resolution,
          error: existing?.error,
        },
      };
    });
  }

  function cancelColumnsWaiting(tableId: string) {
    setColumnJobs((prev) => {
      const existing = prev[tableId];
      if (!existing) return prev;
      return { ...prev, [tableId]: { ...existing, waiting: false } };
    });
  }

  const rejected = results.filter((r) => r.issue).length;
  const added = results.filter((r) => r.added).length;
  const imported = new Set(results.map((r) => r.id));
  const overlaps = ledger.allRows.reduce((n, r) => n + r.sources.length - 1, 0);
  const names = book.documents.flatMap((d) => (d.statement.holder ? [d.statement.holder] : []));
  const activeReviewId = review?.files[0]?.table.id;
  const activeReviewJob = activeReviewId ? columnJobs[activeReviewId] : undefined;
  return (
    <div className="stack statements">
      <Toolbar title={book.documents.length ? "Statements" : "Import your statements"}>
        <Button variant="outline" onClick={() => setManual(true)} disabled={busy}>
          <Plus />
          Add cash
        </Button>
      </Toolbar>
      <section className="panel stack">
        <div className="split">
          <p className="muted">Add bank, card and wallet statements together, in any order.</p>
          <label className="holder">
            Owner
            <Input
              disabled={busy}
              placeholder="Shared"
              aria-label="Statement owner"
              autoComplete="off"
              maxLength={60}
              list="holders"
              value={holder}
              onChange={(e) => setHolder(e.target.value)}
            />
            <datalist id="holders">
              {[...new Set(["Shared", user.name, ...names])].map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </label>
        </div>
        <input
          hidden
          ref={input}
          type="file"
          multiple
          accept=".csv,.xlsx,.pdf,.xml"
          aria-label="Statement files"
          disabled={busy}
          onChange={(e) => {
            void importFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <button
          id="import"
          className="drop"
          disabled={busy}
          data-drag={drag}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            void importFiles(Array.from(e.dataTransfer.files));
          }}
          onClick={() => input.current?.click()}
        >
          {busy ? (
            <>
              <Busy>{progress}</Busy>
              <progress max={total} value={current} />
            </>
          ) : (
            <>
              <CloudUpload aria-hidden />
              <strong>
                Choose files<span className="hidden sm:inline"> or drop them here</span>
              </strong>
              <small>PDF, CSV, XLSX or XML · up to 25 MB each</small>
            </>
          )}
        </button>
        <details>
          <summary>Supported statements</summary>
          <div className="muted stack">
            <p>
              Use a Swisscard PDF, XLSX or CSV, a Revolut PDF or CSV per currency (keep the times and balances
              in CSV), a Cembra bill PDF, a detailed ABS CHF account PDF or XLSX, or an English IBKR Activity
              Statement (PDF or CSV) with Net Asset Value and Open Positions. You can also import an IBKR
              Activity Flex XML report.
            </p>
            <p>
              For NBG, keep both sheets in the EUR account workbook. You can also use NBG transfer receipts
              and mortgage notices, Neon annual balances and DEGIRO portfolio overviews in CHF as PDFs.
            </p>
            <p>
              Other banks can use a CSV, XLSX or text PDF with headings and one account and currency per file.
              Review a new layout once, with AI or by hand. Use one signed amount or separate money in and
              out. A PDF needs a table on each page. If it has no totals, check the entries yourself.{" "}
              <button
                className="text-link"
                onClick={() => download("bank-example.csv", template, "text/csv")}
              >
                Download example
              </button>
            </p>
            <p>
              Choose a consistent owner across a person’s files. Leave it blank for shared accounts. Both
              members see everything.
            </p>
            <p>
              Your device reads the files. Banker saves entries, balances and filenames in the household
              database. The original files stay on your device.
            </p>
          </div>
        </details>
        {warning && (
          <p className="note" role="alert">
            {warning}
          </p>
        )}
        {results.length > 0 && !busy && (
          <div aria-live="polite">
            {pending.length > 0 && (
              <p className="stat">
                {pending.length === 1 ? "1 file needs review" : pending.length + " files need review"}
              </p>
            )}
            {results.length !== pending.length && (
              <p className="stat">
                {added} added · {results.length - pending.length - rejected - added} already saved ·{" "}
                {rejected} rejected
              </p>
            )}
            {[...groups].map(([id, files]) => {
              const state = columnJobs[id];
              if (layouts.has(id) && !state) {
                return (
                  <div className="line" key={id}>
                    <span className="min-w-0 flex-1">
                      <strong>Saved layout</strong>
                      <small className="block truncate">
                        {files.length === 1
                          ? files[0].file.name
                          : files.length + " statements · " + files[0].file.name}
                      </small>
                    </span>
                    <Button variant="outline" size="sm" onClick={() => setReview({ files })}>
                      Review layout
                    </Button>
                  </div>
                );
              }
              const table = files[0].table;
              const prompt = buildPromptForFlow("columns", { jobId: state?.job?.id });
              return (
                <div className="review-line stack my-3" key={id}>
                  <div className="split">
                    <div className="min-w-0 flex-1">
                      <strong className="with-icon">
                        <Sparkles className="size-4 text-[var(--link)]" />
                        New bank format detected — map columns with AI
                      </strong>
                      <small className="mt-0.5 block truncate">
                        {files.length === 1
                          ? files[0].file.name
                          : files.length + " statements · " + files[0].file.name}{" "}
                        · {table.headers.length} columns · {table.rows.length.toLocaleString("en")} rows ·
                        remembered once saved
                      </small>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => setReview({ files })}>
                      Review layout
                    </Button>
                  </div>
                  {state?.resolution ? (
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--positive)]/35 bg-[var(--positive)]/10 px-3 py-2 text-sm"
                      role="status"
                    >
                      <span className="with-icon text-[var(--positive)]">
                        <Check className="size-4" />
                        <strong>Column mapping received from AI — ready to import</strong>
                      </span>
                      <Button size="sm" onClick={() => setReview({ files })}>
                        Review &amp; import
                      </Button>
                    </div>
                  ) : (
                    <>
                      {state?.waiting && (
                        <div className="split rounded-lg border bg-background px-3 py-2" role="status">
                          <Busy>
                            Waiting for {state.client || "Claude"} to send the column mapping back…
                          </Busy>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              type="button"
                              onClick={() => void pollColumnsJob(id)}
                            >
                              <RefreshCw /> Check now
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              type="button"
                              onClick={() => createColumnsJob(id, files)}
                            >
                              Retry
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              type="button"
                              onClick={() => cancelColumnsWaiting(id)}
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                      )}
                      <AiHandoffBar
                        flow="columns"
                        prompt={prompt}
                        jobId={state?.job?.id}
                        onLaunched={(provider) => markColumnsLaunched(id, provider)}
                        hasOpenRouter={Boolean(ai?.columns)}
                        onRunOpenRouter={
                          ai?.columns ? () => setReview({ files, autoOpenRouter: true }) : undefined
                        }
                        openRouterLabel="Use OpenRouter API key"
                      />
                      {state?.error && (
                        <small className="block">
                          Could not prepare AI handoff ({state.error}). You can still use{" "}
                          <button
                            type="button"
                            className="text-link"
                            onClick={() => createColumnsJob(id, files)}
                          >
                            retry
                          </button>{" "}
                          or map columns manually.
                        </small>
                      )}
                    </>
                  )}
                </div>
              );
            })}
            {results
              .filter((r) => r.issue)
              .map((r, i) => (
                <div className="error my-2" key={i}>
                  <strong>{r.name}</strong>
                  <p>{r.issue}</p>
                </div>
              ))}
            {results.length > rejected + pending.length && (
              <CategoryReview
                rows={ledger.rows.filter((row) => row.sources.some((id) => imported.has(id)))}
              />
            )}
            {results.length > rejected + pending.length && (
              <details>
                <summary>Import details</summary>
                {results
                  .filter((r) => r.id)
                  .map((r, i) => (
                    <div className="line" key={i}>
                      <Check className="subicon" />
                      <span className="filename grow">{r.name}</span>
                      <small>
                        {r.added
                          ? (r.entries ?? 0) > 0
                            ? r.entries + " entries"
                            : "Balance"
                          : "Already saved"}
                        {r.skipped ? " · " + r.skipped + " skipped" : ""}
                      </small>
                    </div>
                  ))}
              </details>
            )}
          </div>
        )}
      </section>
      {book.documents.length > 0 && (
        <div className="panel split">
          <div>
            <h2>
              {ledger.rows.length.toLocaleString("en")} entries · {ledger.pairs.length} transfer pairs
            </h2>
            {ledger.start && (
              <Link className="text-link" to="/settings#data">
                Reports from {periodName(ledger.start.slice(0, 7))} ·{" "}
                {(ledger.allRows.length - ledger.rows.length).toLocaleString("en")} earlier entries
              </Link>
            )}
            <p className="muted">{overlaps.toLocaleString("en")} overlapping copies counted once</p>
          </div>
          <Link to="/" className="action primary">
            Overview <ArrowRight />
          </Link>
        </div>
      )}
      <Sources />
      {review && (
        <LayoutReview
          files={review.files}
          saved={layouts.get(review.files[0].table.id)}
          aiResolution={activeReviewJob?.resolution}
          aiJob={activeReviewJob?.job ?? null}
          aiWaiting={activeReviewJob?.waiting ?? false}
          aiClient={activeReviewJob?.client}
          autoOpenRouter={review.autoOpenRouter}
          onAiLaunched={
            activeReviewId ? (provider) => markColumnsLaunched(activeReviewId, provider) : undefined
          }
          onAiCancel={activeReviewId ? () => cancelColumnsWaiting(activeReviewId) : undefined}
          onAiRetry={activeReviewId ? () => createColumnsJob(activeReviewId, review.files) : undefined}
          onAiCheckNow={activeReviewId ? () => void pollColumnsJob(activeReviewId) : undefined}
          close={() => setReview(undefined)}
          onImport={(batch) => {
            setReview(undefined);
            void importFiles([...batch.statements.keys()], batch);
          }}
        />
      )}
      {manual && <Manual close={() => setManual(false)} holder={holder.trim()} />}
    </div>
  );
}
