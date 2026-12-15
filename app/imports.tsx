import { parseFile } from "./read-file.ts";
import { Mark } from "./marks.tsx";
import { Toolbar } from "./toolbar.tsx";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CategoryReview, createCategorySession } from "./review.tsx";
import { buildColumnsJobPayload, LayoutReview, parseAiColumnResult } from "./layout-review.tsx";
import type { AiColumnResolution, PendingFile, ReviewedFiles } from "./layout-review.tsx";
import { createReviewStore } from "./review-state.ts";
import { categoryGroups } from "../core/review.ts";
import { Manual } from "./cash.tsx";
import { Link } from "react-router";
import { ArrowRight, Check, ChevronDown, CloudUpload, FileText, Plus, Trash2 } from "lucide-react";
import { Button, buttonVariants } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { AiHandoffBar, buildPromptForFlow, providerLabel } from "./ai-connect.tsx";
import type { HandoffProvider } from "./ai-connect.tsx";
import { api, createAiJob, download, errorText, getAiJob } from "./api.ts";
import type { AiJob } from "./api.ts";
import { useBook, link, loadRates } from "./book.tsx";
import { Modal, Busy, useAction } from "./ui.tsx";
import type { BankTable } from "../core/layout.ts";
import { accountName } from "../core/model.ts";
import type { Document, Statement } from "../core/model.ts";
import { shortDate, money, periodName } from "../core/money.ts";

type Result = {
  pending?: PendingFile;
  name: string;
  size: number;
  reading?: boolean;
  issue?: string;
  entries?: number;
  id?: string;
  added?: boolean;
  skipped?: number;
};

type ColumnsJobState = {
  job: AiJob | null;
  polling?: boolean;
  waiting: boolean;
  client: string;
  resolution?: AiColumnResolution;
  error?: string;
};

type ReviewModalState = {
  files: PendingFile[];
  autoOpenRouter?: boolean;
};

type ImportState = {
  results: Result[];
  columnJobs: Record<string, ColumnsJobState>;
  categories: ReturnType<typeof createCategorySession>;
  holder?: string;
  progress: string;
  warning: string;
  current: number;
  total: number;
  autoReview?: string;
};

function newSession() {
  return createReviewStore<ImportState>({
    results: [],
    columnJobs: {},
    categories: createCategorySession(),
    progress: "",
    warning: "",
    current: 0,
    total: 0,
  });
}

// Files and job ids stay in this tab for the lifetime of the signed-in household.
type ImportSession = ReturnType<typeof newSession>;
const sessions = new WeakMap<AbortSignal, ImportSession>();
function sessionFor(scope: AbortSignal) {
  const existing = sessions.get(scope);
  if (existing) return existing;
  const session = newSession();
  sessions.set(scope, session);
  scope.addEventListener("abort", () => sessions.delete(scope), { once: true });
  return session;
}

function prepareColumns(session: ImportSession, files: PendingFile[]) {
  const id = files[0].table.id;
  const preparing = { job: null, waiting: false, client: "" };
  session.update({ columnJobs: { ...session.read().columnJobs, [id]: preparing } });
  function finish(job: AiJob | null, error?: string) {
    const { columnJobs } = session.read();
    if (columnJobs[id] !== preparing) return;
    session.update({ columnJobs: { ...columnJobs, [id]: { ...preparing, job, error } } });
  }
  void createAiJob({
    kind: "columns",
    payload: buildColumnsJobPayload(files, files[0].delimiterHint),
    returnPath: "/#/files",
  }).then(
    (job) => finish(job),
    (error) => finish(null, errorText(error)),
  );
}

async function pollColumns(session: ImportSession, id: string, file: PendingFile) {
  const initial = session.read().columnJobs[id];
  if (!initial?.job || initial.resolution || initial.polling) return;
  const jobId = initial.job.id;
  const current = () => session.read().columnJobs[id];
  function update(patch: Partial<ColumnsJobState>) {
    const { columnJobs } = session.read();
    if (columnJobs[id]?.job?.id !== jobId) return;
    session.update({ columnJobs: { ...columnJobs, [id]: { ...columnJobs[id], ...patch } } });
  }
  update({ polling: true });
  try {
    const job = await getAiJob(jobId);
    if (current()?.job?.id !== jobId) return;
    if (job.status !== "completed") return;
    const resolution = parseAiColumnResult(file.table, job.result, jobId);
    if (!resolution) {
      update({ job: null, waiting: false, error: "Check the mapping manually or retry." });
      return;
    }
    if (current().waiting) session.update({ autoReview: id });
    update({ job, resolution, waiting: false });
  } catch {
    // Retry transient failures on the next tick or focus.
  } finally {
    update({ polling: false });
  }
}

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

export default function Imports({ scope }: { scope: AbortSignal }) {
  const { book, ledger, refresh, user, ai } = useBook();
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [manual, setManual] = useState(false);
  const [session] = useState(() => sessionFor(scope));
  const {
    results,
    columnJobs,
    categories,
    warning,
    progress,
    current,
    total,
    holder: selectedHolder,
    autoReview,
  } = useSyncExternalStore(session.subscribe, session.read);
  const holder = selectedHolder ?? (user.role === "member" ? user.name : "");
  const [review, setReview] = useState<ReviewModalState>();
  const [clearing, setClearing] = useState(false);

  async function importFiles(files: File[], prepared?: ReviewedFiles) {
    if (session.read().progress || !files.length) return;
    const previous = session.read();
    const queued = files.map((file) => ({ name: file.name, size: file.size, reading: true }));
    // Keep pending layouts when another batch is dropped. Replace rows in place on save,
    // including files with identical names and partially selected groups.
    const retained = prepared ? previous.results : previous.results.filter((r) => r.pending);
    const batch = prepared ? retained : [...retained, ...queued];
    session.update({
      results: batch,
      current: 0,
      total: files.length,
      warning: "",
      progress: "Reading statements…",
      categories: prepared ? previous.categories : createCategorySession(),
    });
    const setProgress = (progress: string) => session.update({ progress });
    const parsed: Statement[] = [];
    try {
      for (const [i, file] of files.entries()) {
        if (scope.aborted) return;
        const step = (s: string) => setProgress(`${i + 1} of ${files.length} · ${s}`);
        step("Reading " + file.name);
        const result: Result = { name: file.name, size: file.size };
        try {
          const item = prepared?.statements.get(file) ?? (await parseFile(file, step));
          if (scope.aborted) return;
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
        session.update({
          current: i + 1,
          results: session
            .read()
            .results.map((r) => ((prepared ? r.pending?.file === file : r === queued[i]) ? result : r)),
        });
      }
      if (parsed.length && !scope.aborted) {
        if (
          prepared &&
          !book.changes.some(
            (c) => c.type === "layout" && JSON.stringify(c) === JSON.stringify(prepared.layout),
          )
        ) {
          try {
            await api("change", prepared.layout);
          } catch (error) {
            session.update({
              warning: "Statements imported. Could not save this layout. " + errorText(error),
            });
          }
        }
        const failed = await loadRates(parsed, book.rates, setProgress);
        if (failed.length) {
          const { warning } = session.read();
          session.update({
            warning:
              (warning && warning + " ") + "Missing rates for " + failed.join(", ") + ". Retry in Settings.",
          });
        }
        setProgress("Checking overlaps and transfers…");
        await refresh();
      }
    } catch (error) {
      session.update({ warning: errorText(error) });
    } finally {
      session.update({ progress: "" });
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
  useEffect(() => {
    // Group the complete batch before preparing each prompt, including same-layout files.
    if (busy) return;
    const jobs = session.read().columnJobs;
    if (Object.keys(jobs).some((id) => !groups.has(id))) {
      session.update({
        columnJobs: Object.fromEntries(Object.entries(jobs).filter(([id]) => groups.has(id))),
      });
    }
    for (const [id, files] of groups) {
      if (!layouts.has(id) && !session.read().columnJobs[id]) prepareColumns(session, files);
    }
  }, [busy, groups, layouts, session]);

  const active = Object.values(columnJobs).some((state) => state.job && !state.resolution);
  const waiting = Object.values(columnJobs).some((state) => state.waiting);
  useEffect(() => {
    if (!active) return;
    function poll(waitingOnly = false) {
      if (document.hidden) return;
      for (const [id, files] of groups) {
        if (!waitingOnly || session.read().columnJobs[id]?.waiting) void pollColumns(session, id, files[0]);
      }
    }
    const resume = () => poll();
    resume();
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    const timer = waiting ? window.setInterval(() => poll(true), 2000) : undefined;
    return () => {
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
      window.clearInterval(timer);
    };
  }, [session, groups, active, waiting]);

  useEffect(() => {
    if (!autoReview || busy) return;
    const files = groups.get(autoReview);
    if (review && review.files[0].table.id !== autoReview) return;
    if (files && !review) setReview({ files });
    session.update({ autoReview: undefined });
  }, [autoReview, busy, groups, review, session]);

  function jobActions(files: PendingFile[]) {
    const id = files[0].table.id;
    const state = columnJobs[id];
    function setWaiting(client: string) {
      const jobs = session.read().columnJobs;
      if (!jobs[id]?.job) return;
      session.update({ columnJobs: { ...jobs, [id]: { ...jobs[id], waiting: !!client, client } } });
    }
    return {
      jobId: state?.job?.id,
      waitingFor: state?.waiting ? state.client : undefined,
      failed: !!state?.error,
      onLaunched: (provider: HandoffProvider) => setWaiting(providerLabel(provider)),
      onCheck: () => void pollColumns(session, id, files[0]),
      onCancel: () => setWaiting(""),
      onRetry: () => prepareColumns(session, files),
    };
  }

  const rejected = results.filter((r) => r.issue).length;
  const added = results.filter((r) => r.added).length;
  const payees = useMemo(() => {
    const imported = new Set(results.map((r) => r.id));
    return categoryGroups(
      ledger,
      ledger.rows.filter((row) => row.sources.some((id) => imported.has(id))),
    );
  }, [ledger, results]);
  const steps = [...groups.keys()];
  const needsReview = busy || steps.length > 0 || payees.length > 0;
  const reading = results.filter((r) => r.reading).length;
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
              onChange={(e) => session.update({ holder: e.target.value })}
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
        <details className="statement-help">
          <summary>
            <ChevronDown /> Supported statements
          </summary>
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
        {results.length > 0 && (
          <div className="import-batch">
            <div className="split">
              <h2>
                {results.length} {results.length === 1 ? "file" : "files"}
                {pending.length ? ` · ${pending.length} to review` : ""}
              </h2>
              <small>
                {reading
                  ? `${reading} to process`
                  : `${added} added · ${results.length - pending.length - rejected - added} already saved · ${rejected} rejected`}
              </small>
              <button
                type="button"
                className="ai-alternate"
                disabled={busy}
                onClick={() => setClearing(true)}
              >
                Clear list
              </button>
            </div>
            <ul aria-label="Import status" aria-live="polite">
              {results.map((result, i) => {
                const table = result.pending?.table;
                const step = table ? steps.indexOf(table.id) + 1 : 0;
                const mapped = table && (columnJobs[table.id]?.resolution || layouts.has(table.id));
                const status = result.reading
                  ? "Queued"
                  : result.issue
                    ? "Rejected"
                    : table
                      ? "review"
                      : result.added
                        ? "Imported"
                        : "Already saved";
                return (
                  <li key={i}>
                    <FileText aria-hidden />
                    <div>
                      <strong className="filename">{result.name}</strong>
                      <small>
                        {table
                          ? `${table.headers.length} columns · ${table.rows.length.toLocaleString("en")} rows`
                          : result.size < 1024
                            ? result.size + " B"
                            : (result.size / 1024).toLocaleString("en", { maximumFractionDigits: 1 }) + " KB"}
                        {result.skipped ? " · " + result.skipped + " skipped" : ""}
                      </small>
                      {result.issue && <small className="block text-destructive">{result.issue}</small>}
                    </div>
                    <span className="file-status" data-state={status}>
                      {table
                        ? (mapped ? "Review layout" : "Needs column mapping") + " · Step " + step
                        : status}
                      {result.added &&
                        (result.entries
                          ? result.entries === 1
                            ? " · 1 entry"
                            : ` · ${result.entries.toLocaleString("en")} entries`
                          : " · Balance")}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {!busy &&
          [...groups].map(([id, files], index) => {
            const state = columnJobs[id];
            const mapped = state?.resolution || layouts.has(id);
            return (
              <section className="review-step" key={id} data-queued={index > 0}>
                <span className="step-label">Step {index + 1}</span>
                <div className="stack">
                  <div>
                    <h2>{mapped ? "Review the column mapping" : "Map statement columns"}</h2>
                    <p>
                      {files[0].file.name}
                      {files.length > 1 && ` and ${files.length - 1} more`} ·{" "}
                      {mapped ? "Check the entries before importing." : "Banker will remember this layout."}
                    </p>
                  </div>
                  <div className="review-actions">
                    {mapped ? (
                      <>
                        {state?.resolution && (
                          <span className="ai-confirm" role="status">
                            <Check /> Mapping received
                          </span>
                        )}
                        <Button
                          variant={index === 0 ? "default" : "outline"}
                          onClick={() => setReview({ files })}
                        >
                          {state?.resolution ? "Review & import" : "Review layout"}
                        </Button>
                      </>
                    ) : (
                      <>
                        <AiHandoffBar
                          flow="columns"
                          {...jobActions(files)}
                          emphasis={index === 0 ? "primary" : "secondary"}
                          prompt={buildPromptForFlow("columns", { jobId: state?.job?.id })}
                          hasOpenRouter={!!ai?.columns}
                          openRouterLabel="Map with OpenRouter"
                          onRunOpenRouter={
                            ai?.columns ? () => setReview({ files, autoOpenRouter: true }) : undefined
                          }
                        />
                        <Button variant="ghost" size="sm" onClick={() => setReview({ files })}>
                          Review layout
                        </Button>
                      </>
                    )}
                  </div>
                  {state?.error && <small role="alert">Couldn’t prepare the mapping. {state.error}</small>}
                </div>
              </section>
            );
          })}
        {!busy && results.some((r) => r.id) && (
          <CategoryReview groups={payees} step={steps.length + 1} session={categories} />
        )}
        {clearing && (
          <Modal title="Clear this import list?" close={() => setClearing(false)}>
            <p>Saved statements stay in the household. You’ll need to drop any unfinished files again.</p>
            <div className="actions">
              <Button variant="outline" onClick={() => setClearing(false)}>
                Cancel
              </Button>
              <Button
                onClick={() => {
                  session.update({ ...newSession().read(), autoReview: undefined });
                  setClearing(false);
                }}
              >
                Clear list
              </Button>
            </div>
          </Modal>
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
          <Link
            to="/"
            data-slot="button"
            className={buttonVariants({ variant: needsReview ? "outline" : "default" })}
          >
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
          handoff={jobActions(review.files)}
          autoOpenRouter={review.autoOpenRouter}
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
