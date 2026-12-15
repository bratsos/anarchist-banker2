import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Check, ChevronDown, Globe, Undo2, Wand2 } from "lucide-react";
import { Link, useLocation } from "react-router";
import { Button, buttonVariants } from "~/components/ui/button";
import type { Decision } from "../core/ai.ts";
import type { Entry, Filter, Ledger } from "../core/ledger.ts";
import type { Book, MerchantMatch } from "../core/model.ts";
import type { CategoryAnswer, SavedReview } from "../core/merchants.ts";
import { money } from "../core/money.ts";
import { categoryBatchSize, categoryChoices, categoryGroups, reviewSize } from "../core/review.ts";
import type { CategorySuggestion, PayeeGroup } from "../core/review.ts";
import { AiHandoffBar, buildPromptForFlow, providerLabel } from "./ai-connect.tsx";
import { api, createAiJob, getAiJob } from "./api.ts";
import type { AiJob } from "./api.ts";
import { createReviewStore } from "./review-state.ts";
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
      dates: g.rows
        .map((r) => r.date)
        .sort()
        .slice(-6),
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

type CategorySession = {
  job: AiJob | null;
  fingerprint: string;
  preparing: boolean;
  failed: boolean;
  waitingFor?: string;
  batchDone?: { saved: number; remaining: number; suggestedAt?: number };
  launchedIds?: Set<string>;
};

export function createCategorySession() {
  return createReviewStore<CategorySession>({ job: null, fingerprint: "", preparing: false, failed: false });
}

type CategoryProps = {
  filter?: Filter;
  step?: number;
  session?: ReturnType<typeof createCategorySession>;
} & ({ rows: Entry[]; groups?: never } | { rows?: never; groups: PayeeGroup[] });

export function CategoryReview({ rows, groups: imported, filter, step, session: existing }: CategoryProps) {
  const { book, ledger, ai, firecrawl, refresh } = useBook();
  const location = useLocation();
  const model = ai?.categories;
  const opening = useAction();
  const undoing = useAction();
  const [review, open] = useState<{ groups: PayeeGroup[]; saved: SavedReview[] }>();
  const [notice, setNotice] = useState("");
  const [local] = useState(createCategorySession);
  const session = existing ?? local;
  const { job, fingerprint, preparing, failed, waitingFor, batchDone, launchedIds } = useSyncExternalStore(
    session.subscribe,
    session.read,
  );
  const groups = useMemo(() => imported ?? categoryGroups(ledger, rows), [imported, ledger, rows]);
  const editable = useMemo(() => groups.filter((g) => g.previous.length <= 1), [groups]);
  const conflicts = useMemo(() => groups.filter((g) => g.previous.length > 1), [groups]);
  const mixed = conflicts.reduce((n, group) => n + group.rows.length, 0);
  const count = groups.reduce((n, group) => n + group.rows.length, 0);
  const queued = !!step && step > 1;
  const manualOnly = !editable.length && !waitingFor;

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

  const pollingRef = useRef(false);
  const inputs = useRef({ book, ledger, editable });
  useEffect(() => {
    inputs.current = { book, ledger, editable };
  }, [book, ledger, editable]);

  // The household may receive suggestions from another review while this tab is away.
  const batchTime = batchDone?.suggestedAt ?? job?.result?.lastSuggestedAt;
  const latestSuggested = useMemo(() => {
    let latest = 0;
    const ids: string[] = [];
    for (const c of book.changes) {
      if (c.type !== "label" || !c.suggested || !c.suggestedAt) continue;
      if (typeof batchTime === "number" ? c.suggestedAt !== batchTime : !launchedIds?.has(c.id)) continue;
      if (c.suggestedAt > latest) {
        latest = c.suggestedAt;
        ids.length = 0;
      }
      if (c.suggestedAt === latest) ids.push(c.id);
    }
    return ids.length ? { suggestedAt: latest, ids } : null;
  }, [book.changes, batchTime, launchedIds]);

  const prepareJob = useCallback(async () => {
    const { book, ledger, editable } = inputs.current;
    if (!editable.length) return;
    session.update({ fingerprint: queueFingerprint, job: null, preparing: true, failed: false });
    try {
      const created = await createAiJob({
        kind: "categories",
        payload: buildCategoriesJobPayload(book, ledger, editable),
        returnPath,
      });
      if (session.read().fingerprint === queueFingerprint) session.update({ job: created, preparing: false });
    } catch {
      if (session.read().fingerprint === queueFingerprint) session.update({ failed: true, preparing: false });
    }
  }, [session, returnPath, queueFingerprint]);

  useEffect(() => {
    if (!editable.length || waitingFor || fingerprint === queueFingerprint) return;
    const timer = window.setTimeout(() => void prepareJob(), 250);
    return () => window.clearTimeout(timer);
  }, [editable.length, waitingFor, fingerprint, queueFingerprint, prepareJob]);

  const pollJob = useCallback(async () => {
    const active = session.read().job;
    if (!active || active.status === "completed" || pollingRef.current) return;
    pollingRef.current = true;
    try {
      const updated = await getAiJob(active.id);
      if (session.read().job !== active) return;
      const done =
        updated.status === "completed" ||
        (updated.processedItems >= AI_CATEGORY_SESSION_CAP && updated.remainingItems > 0);
      if (done || updated.processedItems > active.processedItems) await refresh();
      if (session.read().job !== active) return;
      if (done) {
        session.update({
          job: null,
          waitingFor: undefined,
          fingerprint: "",
          batchDone: {
            saved: updated.processedItems,
            remaining: updated.remainingItems,
            suggestedAt:
              typeof updated.result?.lastSuggestedAt === "number"
                ? updated.result.lastSuggestedAt
                : undefined,
          },
        });
      } else {
        session.update({ job: updated });
      }
    } catch {
      // A transient interruption is retried at the next poll or focus.
    } finally {
      pollingRef.current = false;
    }
  }, [refresh, session]);

  useEffect(() => {
    if (!job?.id) return;
    function onReturn() {
      if (!document.hidden) void pollJob();
    }
    if (waitingFor) onReturn();
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    const timer = waitingFor ? window.setInterval(onReturn, 2000) : undefined;
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
      window.clearInterval(timer);
    };
  }, [job?.id, waitingFor, pollJob]);

  function openEnrichModal() {
    void opening.run(async () => {
      const saved = model || firecrawl ? await api<SavedReview[]>("ai/review", { feature: "saved" }) : [];
      open({ groups: editable, saved });
    });
  }

  const prepared = queueFingerprint === fingerprint && !preparing ? job : null;
  const savedCount = batchDone?.saved ?? job?.processedItems ?? 0;
  const target = Math.min(AI_CATEGORY_SESSION_CAP, job?.totalItems ?? editable.length);
  const done = (batchDone || (waitingFor && savedCount > 0)) && (
    <div className="review-confirmation" role="status">
      <span className="ai-confirm">
        <Check />
        {batchDone && !batchDone.remaining ? "Categorization complete · " : ""}
        {savedCount} {savedCount === 1 ? "payee" : "payees"} saved
      </span>
      <Link className="text-link" to={link({ scope: "suggested" })}>
        Review suggestions
      </Link>
      {latestSuggested && (
        <Button
          variant="ghost"
          size="sm"
          disabled={undoing.busy}
          onClick={() =>
            undoing.run(async () => {
              const { ids, suggestedAt } = latestSuggested;
              for (let i = 0; i < ids.length; i += categoryBatchSize) {
                await api("undo-categories", { suggestedAt, ids: ids.slice(i, i + categoryBatchSize) });
              }
              await refresh();
              session.update({
                batchDone: undefined,
                launchedIds: undefined,
                waitingFor: undefined,
                job: null,
                fingerprint: "",
              });
            })
          }
        >
          <Undo2 />
          {undoing.busy ? "Undoing…" : "Undo latest batch"}
        </Button>
      )}
    </div>
  );

  return (
    <>
      {groups.length || waitingFor ? (
        <section className="review-step" data-queued={queued}>
          {step && <span className="step-label">Step {step}</span>}
          <div className="stack">
            <div>
              <h2>
                {count === 1 ? "1 expense to review" : count.toLocaleString("en") + " expenses to review"} ·{" "}
                {groups.length === 1 ? "1 payee" : groups.length.toLocaleString("en") + " payees"}
              </h2>
              {!!editable.length && (
                <p>
                  {editable.length > AI_CATEGORY_BATCH_LIMIT
                    ? `Review up to ${AI_CATEGORY_BATCH_LIMIT} payees per batch, two batches per chat.`
                    : "Group expenses by payee. You can undo the latest batch."}
                </p>
              )}
            </div>
            {done}
            {!manualOnly && (
              <div className="review-actions">
                <AiHandoffBar
                  flow="categories"
                  emphasis={queued ? "secondary" : "primary"}
                  primaryLabel={batchDone?.remaining ? "Continue next batch" : undefined}
                  prompt={buildPromptForFlow("categories", {
                    jobId: prepared?.id,
                    batchLimit: AI_CATEGORY_BATCH_LIMIT,
                  })}
                  jobId={prepared?.id}
                  waitingFor={waitingFor}
                  onCheck={() => void pollJob()}
                  onCancel={() => session.update({ waitingFor: undefined })}
                  failed={failed}
                  onRetry={() => void prepareJob()}
                  onLaunched={(provider) =>
                    session.update({
                      batchDone: undefined,
                      waitingFor: providerLabel(provider),
                      launchedIds: new Set(editable.flatMap((group) => group.rows.map((row) => row.id))),
                    })
                  }
                  hasOpenRouter={!!model}
                  onRunOpenRouter={model ? openEnrichModal : undefined}
                  openRouterLabel="Review with OpenRouter"
                  showInlineRun={false}
                  openRouterBusy={opening.busy}
                />
                {!waitingFor && (
                  <Button variant="ghost" size="sm" disabled={opening.busy} onClick={openEnrichModal}>
                    {opening.busy ? (
                      <Busy>Loading…</Busy>
                    ) : model || firecrawl ? (
                      "Enrich categories"
                    ) : (
                      "Review manually"
                    )}
                  </Button>
                )}
              </div>
            )}
            {waitingFor && target > 0 && (
              <progress
                aria-label="AI categorization progress"
                max={target}
                value={Math.min(target, savedCount)}
              />
            )}
            {!!mixed && (
              <details className="basis-full">
                <summary
                  data-slot={manualOnly ? "button" : undefined}
                  className={
                    manualOnly ? buttonVariants({ variant: queued ? "outline" : "default" }) : undefined
                  }
                >
                  {mixed === 1 ? "1 expense has" : mixed + " expenses have"} mixed past categories
                  {manualOnly && <ChevronDown aria-hidden />}
                </summary>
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
        </section>
      ) : (
        done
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
    <Modal
      title={model || firecrawl ? "Enrich categories" : "Review categories"}
      close={() => !saving && close()}
      wide
    >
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
                <Button
                  variant={selected.length ? "outline" : "default"}
                  size="sm"
                  disabled={saving}
                  onClick={() => action.run(() => suggest(remaining))}
                >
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
        <Button
          variant={selected.length || !model || !remaining.length ? "default" : "outline"}
          disabled={!selected.length || action.busy}
          onClick={() => action.run(apply)}
        >
          {saving ? <Busy>Saving…</Busy> : selected.length ? "Apply " + selected.length : "Apply"}
        </Button>
      </div>
    </Modal>
  );
}
