import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Globe, RefreshCw, Sparkles, Undo2, Wand2 } from "lucide-react";
import { Link, useLocation } from "react-router";
import { Button } from "~/components/ui/button";
import type { Decision } from "../core/ai.ts";
import type { Entry, Filter, Ledger } from "../core/ledger.ts";
import type { Book, MerchantMatch } from "../core/model.ts";
import type { CategoryAnswer, SavedReview } from "../core/merchants.ts";
import { money } from "../core/money.ts";
import {
  categoryBatchSize,
  categoryChoices,
  categoryGroups,
  reviewSize,
} from "../core/review.ts";
import type { CategorySuggestion, PayeeGroup } from "../core/review.ts";
import { AiHandoffBar, buildPromptForFlow, providerLabel } from "./ai-connect.tsx";
import { api, createAiJob, getAiJob } from "./api.ts";
import type { AiJob, AiProvider } from "./api.ts";
import { link, useBook } from "./book.tsx";
import { merchantTerms, MerchantSource, SearchPreview } from "./merchant-search.tsx";
import { Busy, Modal, useAction } from "./ui.tsx";

const AI_CATEGORY_BATCH_LIMIT = 20;
const AI_CATEGORY_SESSION_CAP = 40;

function anonymizeDescription(text: string): string {
  return text
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,}\b/gi, "[IBAN]")
    .replace(/\S+@\S+\.\S+/g, "[EMAIL]")
    .replace(/\b\d{10,}\b/g, "[ID]")
    .trim()
    .slice(0, 140);
}

function buildCategoriesJobPayload(
  book: Book,
  ledger: Ledger,
  groups: PayeeGroup[],
): Record<string, unknown> {
  const scored = groups.map((g) => {
    const currency = g.rows[0].currency;
    const totalCents = g.rows.reduce((sum, r) => sum + Math.abs(r.cents), 0);
    const totalChfCents = g.rows.reduce((sum, r) => sum + Math.abs(r.chf ?? r.cents), 0);
    return { g, currency, totalCents, totalChfCents };
  });
  scored.sort(
    (a, b) =>
      b.totalChfCents - a.totalChfCents ||
      b.g.rows.length - a.g.rows.length ||
      a.g.name.localeCompare(b.g.name),
  );
  const totalRows = scored.reduce((n, s) => n + s.g.rows.length, 0);
  const includeEntries = totalRows <= 5000;
  const items = scored.slice(0, 2000).map(({ g, currency, totalCents, totalChfCents }) => {
    const descs = [...new Set(g.rows.map((r) => anonymizeDescription(r.description)))].slice(0, 3);
    return {
      payee: g.name,
      count: g.rows.length,
      totalAmount: money(totalCents, currency),
      totalChf: money(totalChfCents, "CHF"),
      totalCents,
      currency,
      ...(descs[0] ? { sampleDescription: descs[0] } : {}),
      ...(descs.length ? { sampleDescriptions: descs } : {}),
      sampleAmounts: g.rows.slice(0, 4).map((r) => money(Math.abs(r.cents), r.currency)),
      dates: g.rows.map((r) => r.date).sort().slice(-6),
      accounts: [...new Set(g.rows.map((r) => r.account))].slice(0, 4),
      previousCategories: g.previous,
      ...(includeEntries
        ? {
            entries: g.rows.map((r) =>
              r.cashSource ? { id: r.id, cashSource: r.cashSource } : { id: r.id },
            ),
          }
        : {}),
    };
  });
  const existingRulesSummary = book.changes
    .filter((c) => c.type === "rule")
    .slice(0, 50)
    .map((r) => ({ contains: r.contains, category: r.category, flow: r.flow }));
  return {
    items,
    categories: categoryChoices(ledger).sort(),
    existingRulesSummary,
  };
}

export function SuggestedCategories({ rows }: { rows: Entry[] }) {
  const { book, act } = useBook();
  const action = useAction();
  const [review, setReview] = useState<{ suggestedAt: number; ids: string[] }>();
  const visible = new Set(rows.map((row) => row.id));
  let latest = 0;
  const ids: string[] = [];
  for (const c of book.changes) {
    if (c.type !== "label" || !c.suggested || !c.suggestedAt || !visible.has(c.id)) continue;
    if (c.suggestedAt > latest) {
      latest = c.suggestedAt;
      ids.length = 0;
    }
    if (c.suggestedAt === latest) ids.push(c.id);
  }
  return (
    <div className="split">
      <p className="muted">Open an entry to confirm or undo a suggestion. Your rules take priority.</p>
      {!!ids.length && (
        <button className="text-link" onClick={() => setReview({ suggestedAt: latest, ids })}>
          Undo latest review
        </button>
      )}
      {review && (
        <Modal title="Undo latest review?" close={() => !action.busy && setReview(undefined)}>
          <p>
            Remove {review.ids.length === 1 ? "1 suggestion" : review.ids.length + " suggestions"} from{" "}
            {new Date(review.suggestedAt).toLocaleDateString("en-GB", { dateStyle: "medium" })} within these
            filters. Confirmed categories and later edits stay in place.
          </p>
          {action.error}
          <div className="actions">
            <Button variant="outline" disabled={action.busy} onClick={() => setReview(undefined)}>
              Cancel
            </Button>
            <Button
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  await act("undo-categories", review);
                  setReview(undefined);
                })
              }
            >
              {action.busy ? <Busy>Removing…</Busy> : "Undo suggestions"}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function CategoryReview({ rows, filter }: { rows: Entry[]; filter?: Filter }) {
  const { book, ledger, ai, firecrawl, refresh, act } = useBook();
  const location = useLocation();
  const model = ai?.categories;
  const opening = useAction();
  const undoing = useAction();
  const [review, open] = useState<{ groups: PayeeGroup[]; saved: SavedReview[] }>();
  const [notice, setNotice] = useState("");
  const [job, setJob] = useState<AiJob | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [launchedClient, setLaunchedClient] = useState("Claude");
  const [batchDone, setBatchDone] = useState<{ saved: number; remaining: number } | null>(null);
  const [liveSaved, setLiveSaved] = useState(0);

  const groups = useMemo(() => categoryGroups(ledger, rows), [ledger, rows]);
  const editable = useMemo(() => groups.filter((g) => g.previous.length <= 1), [groups]);
  const conflicts = useMemo(() => groups.filter((g) => g.previous.length > 1), [groups]);
  const mixed = conflicts.reduce((n, group) => n + group.rows.length, 0);
  const count = groups.reduce((n, group) => n + group.rows.length, 0);

  const returnPath = "/#" + (location.pathname || "/activity") + (location.search || "");
  const queueFingerprint = useMemo(() => {
    if (!editable.length) return "";
    const head = editable
      .slice(0, 3)
      .map((g) => g.name)
      .join("|");
    const tail = editable
      .slice(-3)
      .map((g) => g.name)
      .join("|");
    const rowTotal = editable.reduce((n, g) => n + g.rows.length, 0);
    return `${editable.length}:${rowTotal}:${head}:${tail}`;
  }, [editable]);

  const createdFingerprintRef = useRef("");
  const lastProcessedRef = useRef(0);
  const pollingRef = useRef(false);
  const jobRef = useRef<AiJob | null>(job);
  const bookRef = useRef(book);
  const ledgerRef = useRef(ledger);
  const editableRef = useRef(editable);
  useEffect(() => {
    jobRef.current = job;
  }, [job]);
  useEffect(() => {
    bookRef.current = book;
    ledgerRef.current = ledger;
    editableRef.current = editable;
  }, [book, ledger, editable]);

  const latestSuggested = useMemo(() => {
    let latest = 0;
    const ids: string[] = [];
    for (const c of book.changes) {
      if (c.type !== "label" || !c.suggested || !c.suggestedAt) continue;
      if (c.suggestedAt > latest) {
        latest = c.suggestedAt;
        ids.length = 0;
      }
      if (c.suggestedAt === latest) ids.push(c.id);
    }
    return ids.length ? { suggestedAt: latest, ids } : null;
  }, [book.changes]);

  const prepareJob = useCallback(
    async (fingerprint: string) => {
      const currentEditable = editableRef.current;
      if (!currentEditable.length) return;
      createdFingerprintRef.current = fingerprint;
      setPreparing(true);
      try {
        const created = await createAiJob({
          kind: "categories",
          payload: buildCategoriesJobPayload(bookRef.current, ledgerRef.current, currentEditable),
          returnPath,
        });
        lastProcessedRef.current = created.processedItems;
        setJob(created);
      } catch {
        // Non-blocking: Allow manual/OpenRouter review and fallback ledger queue in MCP.
        if (createdFingerprintRef.current === fingerprint) createdFingerprintRef.current = "";
      } finally {
        setPreparing(false);
      }
    },
    [returnPath],
  );

  // Eagerly prepare a categories job for the current uncategorized payee slice so
  // clicking "Open in Claude" is a synchronous link click (popup-blocker friendly).
  useEffect(() => {
    if (!editable.length || waiting) return;
    if (createdFingerprintRef.current === queueFingerprint && jobRef.current) return;
    const timer = window.setTimeout(() => {
      void prepareJob(queueFingerprint);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [editable.length, waiting, queueFingerprint, prepareJob]);

  const pollJob = useCallback(async () => {
    const activeJob = jobRef.current;
    if (!activeJob || activeJob.status === "completed" || pollingRef.current) return;
    pollingRef.current = true;
    try {
      const updated = await getAiJob(activeJob.id);
      if (jobRef.current?.id !== activeJob.id) return;
      setJob(updated);
      const advanced = updated.processedItems > lastProcessedRef.current;
      if (advanced) {
        lastProcessedRef.current = updated.processedItems;
        setLiveSaved(updated.processedItems);
        await refresh();
      }
      if (updated.status === "completed") {
        setWaiting(false);
        setBatchDone({ saved: updated.processedItems, remaining: 0 });
        createdFingerprintRef.current = "";
        if (!advanced) await refresh();
      } else if (updated.processedItems >= AI_CATEGORY_SESSION_CAP && updated.remainingItems > 0) {
        setWaiting(false);
        setBatchDone({ saved: updated.processedItems, remaining: updated.remainingItems });
        // Force a fresh job for the next 40-payee clean-context chat once refresh updates editable.
        createdFingerprintRef.current = "";
        setJob(null);
      }
    } catch {
      // Ignore transient polling failures and keep polling.
    } finally {
      pollingRef.current = false;
    }
  }, [refresh]);

  const hasActiveJob = Boolean(job && job.status !== "completed");

  useEffect(() => {
    if (!hasActiveJob) return;
    function onReturn() {
      if (!document.hidden) void pollJob();
    }
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    const timer = waiting
      ? window.setInterval(() => {
          if (!document.hidden) void pollJob();
        }, 2000)
      : undefined;
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [hasActiveJob, waiting, pollJob]);

  function openEnrichModal() {
    void opening.run(async () => {
      const saved =
        model || firecrawl ? await api<SavedReview[]>("ai/review", { feature: "saved" }) : [];
      open({ groups: editable, saved });
    });
  }

  function handleLaunched(provider: AiProvider | "copy") {
    setBatchDone(null);
    setLiveSaved(job?.processedItems ?? 0);
    setLaunchedClient(provider === "copy" ? "your AI" : providerLabel(provider));
    setWaiting(true);
  }

  function handlePrepareNextBatch() {
    setBatchDone(null);
    setWaiting(false);
    setLiveSaved(0);
    createdFingerprintRef.current = "";
    void prepareJob(queueFingerprint);
  }

  const remainingCount = job ? Math.max(0, job.remainingItems) : editable.length;
  const sessionTarget = Math.min(AI_CATEGORY_SESSION_CAP, Math.max(1, job?.totalItems ?? editable.length));
  const sessionProcessed = Math.min(sessionTarget, job?.processedItems ?? liveSaved);
  const handoffPrompt = useMemo(
    () =>
      buildPromptForFlow("categories", {
        jobId: job?.id,
        batchLimit: AI_CATEGORY_BATCH_LIMIT,
        remaining: remainingCount,
      }),
    [job?.id, remainingCount],
  );

  return (
    <>
      {!!groups.length && (
        <div className="review-line stack">
          <div className="split">
            <div className="min-w-0 flex-1">
              <div className="with-icon">
                <Sparkles className="size-4 text-[var(--link)]" />
                <strong>
                  {count === 1 ? "1 expense to review" : count.toLocaleString("en") + " expenses to review"} ·{" "}
                  {groups.length === 1 ? "1 payee" : groups.length.toLocaleString("en") + " payees"}
                </strong>
              </div>
              {editable.length > AI_CATEGORY_SESSION_CAP ? (
                <small className="mt-0.5 block">
                  {editable.length.toLocaleString("en")} uncategorized payees · batches of{" "}
                  {AI_CATEGORY_SESSION_CAP} per fresh chat so context stays sharp
                </small>
              ) : (
                editable.length > 0 && (
                  <small className="mt-0.5 block">
                    {editable.length === 1
                      ? "1 uncategorized payee ready for AI categorization"
                      : `${editable.length} uncategorized payees · batches of ${AI_CATEGORY_BATCH_LIMIT} with live sync & undo`}
                  </small>
                )
              )}
            </div>
            {!!editable.length && (
              <Button variant="outline" size="sm" disabled={opening.busy} onClick={openEnrichModal}>
                {opening.busy ? (
                  <Busy>Loading…</Busy>
                ) : (
                  <>
                    <Wand2 /> Enrich categories
                  </>
                )}
              </Button>
            )}
          </div>
          {!!editable.length && waiting && (
            <div className="stack rounded-lg border bg-background p-3" role="status">
              <div className="split">
                <Busy>
                  Waiting for {launchedClient}… {sessionProcessed} of {sessionTarget} payees saved in this
                  chat ({Math.max(0, editable.length)} remaining)
                </Busy>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button variant="outline" size="sm" type="button" onClick={() => void pollJob()}>
                    <RefreshCw /> Check now
                  </Button>
                  <Button variant="ghost" size="sm" type="button" onClick={() => setWaiting(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
              <progress aria-label="AI categorization progress" max={sessionTarget} value={sessionProcessed} />
              {liveSaved > 0 && latestSuggested && (
                <div className="split">
                  <small>
                    {liveSaved} {liveSaved === 1 ? "payee" : "payees"} synced live to your ledger.
                  </small>
                  <div className="flex flex-wrap items-center gap-3">
                    <Link className="text-link text-xs" to={link({ scope: "suggested" })}>
                      Review suggestions
                    </Link>
                    <button
                      type="button"
                      className="text-link with-icon text-xs"
                      disabled={undoing.busy}
                      onClick={() =>
                        undoing.run(async () => {
                          await act("undo-categories", latestSuggested);
                          setLiveSaved(0);
                        })
                      }
                    >
                      <Undo2 className="size-3.5" />
                      {undoing.busy ? "Undoing…" : "Undo latest batch"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          {batchDone && batchDone.remaining > 0 && !!editable.length && (
            <div
              className="stack rounded-lg border border-[var(--positive)]/35 bg-[var(--positive)]/10 p-3"
              role="status"
            >
              <div className="split">
                <span className="with-icon text-[var(--positive)]">
                  <Check className="size-4" />
                  <strong>
                    Batch complete ({batchDone.saved} saved, {editable.length.toLocaleString("en")}{" "}
                    remaining) — Open next fresh batch
                  </strong>
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {latestSuggested && (
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      disabled={undoing.busy}
                      onClick={() =>
                        undoing.run(async () => {
                          await act("undo-categories", latestSuggested);
                          setBatchDone(null);
                        })
                      }
                    >
                      <Undo2 />
                      {undoing.busy ? "Undoing…" : "Undo batch"}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled={preparing}
                    onClick={handlePrepareNextBatch}
                  >
                    <RefreshCw />
                    {preparing ? "Preparing…" : "Refresh batch"}
                  </Button>
                </div>
              </div>
              <small>
                Start a fresh chat below for the next {Math.min(AI_CATEGORY_SESSION_CAP, editable.length)}{" "}
                payees so AI context stays sharp.
              </small>
            </div>
          )}
          {!!editable.length && (
            <AiHandoffBar
              flow="categories"
              prompt={handoffPrompt}
              jobId={job?.id}
              onLaunched={handleLaunched}
              hasOpenRouter={Boolean(model)}
              onRunOpenRouter={model ? openEnrichModal : undefined}
              openRouterLabel={model ? "Review with OpenRouter" : undefined}
              openRouterBusy={opening.busy}
            />
          )}
          {!!mixed && (
            <details className="basis-full">
              <summary>{mixed === 1 ? "1 expense has" : mixed + " expenses have"} mixed past categories</summary>
              {conflicts.map(({ name, rows, previous }) => (
                <div key={name} className="mt-2">
                  <Link className="text-link" to={link({ ...filter, category: "Uncategorised", q: name })}>
                    {name} ({rows.length})
                  </Link>{" "}
                  <span className="muted">{previous.join(" · ")}</span>
                </div>
              ))}
            </details>
          )}
        </div>
      )}
      {batchDone && batchDone.remaining === 0 && (
        <div
          className="review-line split border border-[var(--positive)]/35 bg-[var(--positive)]/10"
          role="status"
        >
          <span className="with-icon text-[var(--positive)]">
            <Check className="size-4" />
            <strong>
              Categorization complete ({batchDone.saved} {batchDone.saved === 1 ? "payee" : "payees"} saved)
            </strong>
          </span>
          <div className="flex flex-wrap items-center gap-3">
            <Link className="text-link text-xs" to={link({ scope: "suggested" })}>
              Review suggestions
            </Link>
            {latestSuggested && (
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={undoing.busy}
                onClick={() =>
                  undoing.run(async () => {
                    await act("undo-categories", latestSuggested);
                    setBatchDone(null);
                  })
                }
              >
                <Undo2 />
                {undoing.busy ? "Undoing…" : "Undo latest batch"}
              </Button>
            )}
          </div>
        </div>
      )}
      {opening.error}
      {undoing.error}
      {notice && (
        <small role="status">
          {notice}{" "}
          <Link className="text-link" to={link({ scope: "suggested" })}>
            Review suggestions
          </Link>
        </small>
      )}
      {review && (
        <ReviewPayees
          groups={review.groups}
          saved={review.saved}
          model={model}
          close={(message) => {
            setNotice(message ?? "");
            open(undefined);
          }}
        />
      )}
    </>
  );
}

type Choice = {
  category: string;
  checked: boolean;
  kind: "past" | "manual" | "search" | "confident" | "review" | "unknown";
  edited?: boolean;
  sources?: MerchantMatch[];
};

const reasons = {
  past: "Past category",
  manual: "Your choice",
  search: "Web search",
  confident: "Suggested",
  review: "To review",
  unknown: "No category match",
};

function suggestion(answer: CategoryAnswer | null, sources?: MerchantMatch[]): Choice {
  return {
    category: answer?.category ?? "",
    checked: answer?.uncertain === false,
    kind: !answer ? "unknown" : answer.uncertain ? "review" : "confident",
    sources,
  };
}

function ReviewPayees({
  groups,
  saved,
  model,
  close,
}: {
  groups: PayeeGroup[];
  saved: SavedReview[];
  model?: Decision | null;
  close: (message?: string) => void;
}) {
  const { ledger, refresh, firecrawl } = useBook();
  const [preview, showPreview] = useState<typeof firecrawl>(null);
  const [notice, notify] = useState("");
  const options = useMemo(
    () =>
      categoryChoices(ledger)
        .sort()
        .map((c) => <option key={c}>{c}</option>),
    [ledger],
  );
  const [choices, setChoices] = useState(() => {
    const initial = new Map<string, Choice>();
    const cache = new Map(saved.map((item) => [item.name.toLowerCase(), item]));
    for (const { name, previous } of groups) {
      const item = cache.get(name.toLowerCase());
      if (previous.length === 1) initial.set(name, { category: previous[0], checked: true, kind: "past" });
      else if (item?.answer !== undefined) initial.set(name, suggestion(item.answer, item.sources));
      else if (item?.sources)
        initial.set(name, { category: "", checked: false, kind: "search", sources: item.sources });
    }
    return initial;
  });
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const pending = useRef<AbortController | null>(null);
  const action = useAction();
  useEffect(() => () => pending.current?.abort(), []);

  const remaining = groups.filter(({ name }) => {
    const item = choices.get(name);
    return !item || (item.kind === "search" && !item.edited);
  });
  const terms = firecrawl
    ? merchantTerms(
        groups.filter(({ name }) => {
          const item = choices.get(name);
          return (
            !item ||
            (!item.edited &&
              !item.checked &&
              !item.sources &&
              (item.kind === "unknown" || item.kind === "review"))
          );
        }),
      )
    : [];
  const selected = groups.flatMap(({ name, rows, previous }) => {
    const item = choices.get(name);
    if (!item?.checked) return [];
    return rows.map(({ id, cashSource }) => ({
      id,
      cashSource,
      category: item.category,
      previous: previous[0],
      research: item.sources?.[0],
    }));
  });
  const items = [...choices.values()];
  const selectable = items.some((c) => c.category);
  const confident = items.filter((c) => c.kind === "confident").length;
  const uncertain = items.filter((c) => c.kind === "review").length;
  const unknown = items.filter((c) => c.kind === "unknown").length;
  const checked = confident + uncertain + unknown;
  const researched = items.filter((c) => c.sources).length;

  async function suggest(targets: PayeeGroup[], matchesOnly?: NonNullable<typeof firecrawl>) {
    if (!matchesOnly) notify("");
    setProgress({ done: 0, total: targets.length });
    const completed = new Map<string, CategorySuggestion | null>();
    const controller = new AbortController();
    pending.current = controller;
    try {
      for (let i = 0; i < targets.length; i += reviewSize) {
        const batch = targets.slice(i, i + reviewSize);
        const answers = await api<CategorySuggestion[]>(
          "ai/review",
          { feature: "categories", model, matchesOnly, ids: batch.map((g) => g.rows[0].id) },
          controller.signal,
        );
        controller.signal.throwIfAborted();
        for (const {
          name,
          rows: [row],
        } of batch) {
          const answer = answers.find((a) => a.id === row.id && a.cashSource === row.cashSource);
          completed.set(name, answer ?? null);
        }
        setProgress({ done: i + batch.length, total: targets.length });
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      pending.current = null;
      // Keep the list still while progress advances. A stop keeps finished batches.
      setChoices((previous) => {
        const next = new Map(previous);
        for (const [name, answer] of completed)
          next.set(name, suggestion(answer, answer?.sources ?? previous.get(name)?.sources));
        return next;
      });
    }
  }
  async function apply() {
    setSaving(true);
    let applied = 0;
    try {
      for (let i = 0; i < selected.length; i += categoryBatchSize) {
        const batch = selected.slice(i, i + categoryBatchSize);
        const result = await api<{ applied: number }>("categories", batch);
        applied += result.applied;
      }
      await refresh();
      close(
        applied + " categorised." + (applied === selected.length ? "" : " Changed entries were skipped."),
      );
    } finally {
      setSaving(false);
    }
  }
  if (preview && preview === firecrawl)
    return (
      <SearchPreview
        terms={terms}
        mode={preview}
        model={model}
        back={() => showPreview(null)}
        done={(results, message, categorize) => {
          setChoices((previous) => {
            const next = new Map(previous);
            for (const [name, { sources }] of results) {
              const prior = previous.get(name);
              if (!sources.length && prior) next.set(name, { ...prior, sources });
              else
                next.set(name, { category: prior?.category ?? "", checked: false, kind: "search", sources });
            }
            return next;
          });
          notify(message);
          showPreview(null);
          const matched = groups.filter((g) => results.get(g.name)?.sources.length);
          if (categorize && matched.length) void action.run(() => suggest(matched, preview));
        }}
      />
    );
  const checking = action.busy && !saving;
  const rank = ({ name }: PayeeGroup) => {
    const item = choices.get(name);
    if (item?.kind === "past" || item?.kind === "confident") return 0;
    if (item?.kind === "review") return 1;
    return item?.sources?.length ? 2 : 3;
  };
  const displayed = groups.toSorted((a, b) => rank(a) - rank(b));
  return (
    <Modal title="Enrich categories" close={() => !saving && close()} wide>
      {checking ? (
        <div className="review-line stack">
          <div className="split">
            <strong className="select-none tabular-nums">
              {progress.done} of {progress.total} {progress.total === 1 ? "payee" : "payees"} checked
            </strong>
            <Button variant="outline" size="sm" onClick={() => pending.current?.abort()}>
              Stop
            </Button>
          </div>
          <progress aria-label="Payees checked" max={progress.total} value={progress.done} />
        </div>
      ) : (
        ((model && remaining.length > 0) || terms.length > 0) && (
          <div className="review-line stack">
            <div className="flex flex-wrap items-center gap-2 max-[400px]:[&_svg]:hidden max-[360px]:[&_button]:px-2">
              {model && !!remaining.length && (
                <Button size="sm" disabled={saving} onClick={() => action.run(() => suggest(remaining))}>
                  <Wand2 /> Auto-categorize
                </Button>
              )}
              {!!terms.length && (
                <Button variant="outline" size="sm" disabled={saving} onClick={() => showPreview(firecrawl)}>
                  <Globe /> Search web
                </Button>
              )}
            </div>
            {model && !!remaining.length ? (
              <p className="muted">
                {remaining.length} {remaining.length === 1 ? "payee" : "payees"} · Names, categories and saved
                results go to OpenRouter · ZDR only · Uses credits
              </p>
            ) : (
              <p className="muted">
                Preview {terms.length} new {terms.length === 1 ? "search" : "searches"} before using Firecrawl
                credits.
              </p>
            )}
          </div>
        )
      )}
      {notice ? (
        <small role="status">{notice}</small>
      ) : (
        !!researched && (
          <small>
            Saved searches for {researched} {researched === 1 ? "payee" : "payees"} · No repeat charge
          </small>
        )
      )}
      {!!checked && (
        <p className="text-sm tabular-nums">
          {checked} {checked === 1 ? "payee" : "payees"} checked ·{" "}
          <span className="whitespace-nowrap">{confident} confident</span>
          {" · "}
          <span className="whitespace-nowrap">{uncertain} to review</span>
          {" · "}
          <span className="whitespace-nowrap">{unknown} no match</span>
        </p>
      )}
      <div className="split">
        <span className="muted">
          {selected.length
            ? selected.length === 1
              ? "1 expense selected"
              : selected.length + " expenses selected"
            : checked
              ? "0 expenses selected"
              : "Choose categories by payee"}
        </span>
        {selectable && (
          <button
            className="text-link shrink-0"
            disabled={action.busy}
            onClick={() =>
              setChoices(
                new Map(
                  [...choices].map(([name, c]) => [
                    name,
                    { ...c, checked: !!c.category && !selected.length },
                  ]),
                ),
              )
            }
          >
            {selected.length ? "Clear all" : "Select suggestions"}
          </button>
        )}
      </div>
      <div className="choice-rows">
        {displayed.map(({ name, rows }) => {
          const item = choices.get(name);
          return (
            <div key={name} className="line">
              <label>
                <input
                  type="checkbox"
                  disabled={action.busy || !item?.category}
                  checked={!!item?.checked}
                  onChange={(e) => {
                    if (item) setChoices(new Map(choices).set(name, { ...item, checked: e.target.checked }));
                  }}
                />
                <span>
                  <strong>{name}</strong>
                  <small className="block">
                    {rows.length === 1 ? "1 expense" : rows.length + " expenses"}
                    {item &&
                      " · " +
                        (item.edited
                          ? "Your choice"
                          : item.kind === "search" && !item.sources?.length
                            ? "No web match"
                            : reasons[item.kind])}
                  </small>
                </span>
              </label>
              <label className="choice-category">
                {item?.category || "Choose"}
                <ChevronDown size={14} className="shrink-0" />
                <select
                  aria-label={"Category for " + name}
                  value={item?.category ?? ""}
                  disabled={action.busy}
                  onChange={(e) => {
                    const category = e.target.value;
                    setChoices(
                      new Map(choices).set(name, {
                        category,
                        checked: !!category,
                        kind: item?.kind ?? "manual",
                        edited: true,
                        sources: item?.sources,
                      }),
                    );
                  }}
                >
                  <option value="">Leave uncategorised</option>
                  {options}
                </select>
              </label>
              {!!item?.sources?.length && (
                <details className="group basis-full">
                  <summary>
                    <span className="group-open:hidden">{item.sources[0].title}</span>
                    <span className="hidden group-open:inline">
                      {item.sources.length === 1 ? "1 source" : item.sources.length + " sources"}
                    </span>
                  </summary>
                  {item.sources.map((hit) => (
                    <MerchantSource key={hit.url} item={hit} />
                  ))}
                </details>
              )}
            </div>
          );
        })}
      </div>
      {action.error}
      <div className="actions">
        <Button variant="outline" disabled={saving} onClick={() => close()}>
          Cancel
        </Button>
        <Button disabled={!selected.length || action.busy} onClick={() => action.run(apply)}>
          {saving ? <Busy>Saving…</Busy> : selected.length ? "Apply " + selected.length : "Apply"}
        </Button>
      </div>
    </Modal>
  );
}
