import { Mark } from "./marks.tsx";
import { Toolbar } from "./toolbar.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowRight, Check, Plus, Undo2, X } from "lucide-react";
import { Link } from "react-router";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { reviewSize } from "../core/review.ts";
import type { RecurringCheck } from "../core/review.ts";
import { decisions } from "../core/ai.ts";
import { AiHandoffBar, buildPromptForFlow, providerLabel } from "./ai-connect.tsx";
import type { HandoffProvider } from "./ai-connect.tsx";
import { api, createAiJob, getAiJob } from "./api.ts";
import type { AiJob } from "./api.ts";
import { useBook, link, usePeriod } from "./book.tsx";
import { Field, Modal, Busy, useAction, formValue } from "./ui.tsx";
import type { Book, Change, Plan } from "../core/model.ts";
import { schedule } from "../core/model.ts";
import { budgetProgress, occurrences, plans, recurring } from "../core/finance.ts";
import { categoryRule, normalized } from "../core/ledger.ts";
import type { Entry, Ledger } from "../core/ledger.ts";
import { convert, lastDay, money, shortDate, today, toCents } from "../core/money.ts";

function normalizePayeeKey(value: string): string {
  const norm = normalized(value);
  return norm || value.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}

function entryPayeeName(row: Entry): string {
  return (row.merchant || row.description).normalize("NFC").trim().replace(/\s+/g, " ");
}

function anonymizeRecurringText(text: string): string {
  return text
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,}\b/gi, "[IBAN]")
    .replace(/\S+@\S+\.\S+/g, "[EMAIL]")
    .replace(/\b\d{10,}\b/g, "[ID]")
    .trim()
    .slice(0, 140);
}

type RecurringCandidateItem = {
  payee: string;
  count: number;
  currency: string;
  amounts: number[];
  formattedAmounts: string[];
  minAmount: number;
  maxAmount: number;
  isFixedAmount: boolean;
  dates: string[];
  intervalsDays: number[];
  detectedCadence: string;
  direction: "expense" | "income";
  currentCategory: string;
  accounts: string[];
  sampleDescriptions: string[];
  firstDate: string;
  coreRecurringId?: string;
  typicalCents: number;
};

function buildRecurringCandidates(book: Book, ledger: Ledger): RecurringCandidateItem[] {
  const coreDetected = recurring(ledger, book.changes, undefined, 2);
  const dismissedIds = new Set(book.changes.filter((c) => c.type === "dismiss").map((c) => c.id));
  const plannedPayees = new Set(
    plans(book.changes).flatMap((c) => [
      normalizePayeeKey(c.name),
      ...(c.match ? [normalizePayeeKey(c.match)] : []),
    ]),
  );

  const byKey = new Map<string, Entry[]>();
  for (const row of ledger.rows) {
    if (
      row.ignored ||
      row.pair ||
      (row.flow !== "expense" && row.flow !== "income") ||
      !row.cents ||
      row.cents < 0 !== (row.flow === "expense")
    ) {
      continue;
    }
    const name = entryPayeeName(row);
    if (!name || name.length > 180) continue;
    const key = normalizePayeeKey(name);
    const bucket = byKey.get(key) ?? [];
    bucket.push(row);
    byKey.set(key, bucket);
  }

  const items: RecurringCandidateItem[] = [];
  const addedKeys = new Set<string>();

  function toCandidate(
    payeeName: string,
    rows: Entry[],
    coreHit?: (typeof coreDetected)[number],
  ): RecurringCandidateItem {
    const sorted = rows.slice().sort((a, b) => a.date.localeCompare(b.date));
    const currency = coreHit?.currency ?? sorted[0].currency;
    const amounts = sorted.map((r) => Number((Math.abs(r.cents) / 100).toFixed(2)));
    const formattedAmounts = sorted.map((r) => money(Math.abs(r.cents), r.currency));
    const minAmount = Math.min(...amounts);
    const maxAmount = Math.max(...amounts);
    const dates = sorted.map((r) => r.date);
    const intervalsDays: number[] = [];
    for (let i = 1; i < dates.length; i++) {
      intervalsDays.push(Math.round((Date.parse(dates[i]) - Date.parse(dates[i - 1])) / 86400000));
    }
    const latest = sorted[sorted.length - 1];
    return {
      payee: payeeName,
      count: coreHit?.count ?? sorted.length,
      currency,
      amounts: amounts.slice(-12),
      formattedAmounts: formattedAmounts.slice(-12),
      minAmount,
      maxAmount,
      isFixedAmount: minAmount === maxAmount,
      dates: dates.slice(-12),
      intervalsDays: intervalsDays.slice(-11),
      detectedCadence: coreHit && coreHit.frequency !== "once" ? coreHit.frequency : "irregular",
      direction: (coreHit ? coreHit.cents : latest.cents) > 0 ? "income" : "expense",
      currentCategory: latest.category,
      accounts: [...new Set(sorted.map((r) => r.account))].slice(0, 4),
      sampleDescriptions: [...new Set(sorted.map((r) => anonymizeRecurringText(r.description)))].slice(0, 3),
      firstDate: coreHit?.first ?? dates[0],
      ...(coreHit
        ? { coreRecurringId: coreHit.id, typicalCents: coreHit.cents }
        : { typicalCents: latest.cents }),
    };
  }

  for (const hit of coreDetected) {
    if (dismissedIds.has(hit.id)) continue;
    const key = normalizePayeeKey(hit.name);
    if (addedKeys.has(key) || plannedPayees.has(key)) continue;
    const rows = (byKey.get(key) ?? []).filter((r) => r.currency === hit.currency && r.cents === hit.cents);
    if (!rows.length) continue;
    addedKeys.add(key);
    items.push(toCandidate(hit.name, rows, hit));
    if (items.length >= 60) return items;
  }

  const extraPayees = [...byKey.entries()]
    .filter(([key, rows]) => {
      if (addedKeys.has(key) || plannedPayees.has(key)) return false;
      const expenses = rows.filter((r) => r.flow === "expense");
      if (expenses.length < 3) return false;
      const distinctMonths = new Set(expenses.map((r) => r.date.slice(0, 7)));
      return distinctMonths.size >= 2;
    })
    .sort((a, b) => b[1].length - a[1].length);

  for (const [key, rows] of extraPayees) {
    if (items.length >= 60) break;
    addedKeys.add(key);
    const expenses = rows.filter((r) => r.flow === "expense");
    items.push(toCandidate(entryPayeeName(expenses[0]), expenses));
  }

  return items;
}

type UndoTarget = Pick<Change, "type" | "id">;

function recurringDecisionKeys(changes: Change[]): Set<string> {
  return new Set(
    changes.filter((c) => c.type === "plan" || c.type === "dismiss").map((c) => `${c.type}:${c.id}`),
  );
}

function appliedDecisionKeys(applied: unknown[] | number | undefined) {
  if (!Array.isArray(applied)) return;
  const keys = new Set<string>();
  for (const result of applied) {
    if (!result || typeof result !== "object") continue;
    if ("plan_id" in result && typeof result.plan_id === "string") keys.add(`plan:${result.plan_id}`);
    if ("dismiss_id" in result && typeof result.dismiss_id === "string")
      keys.add(`dismiss:${result.dismiss_id}`);
  }
  return keys;
}

const frequencies = {
  once: "Once",
  weekly: "Weekly",
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
};

function PlanEditor({ value, close }: { value?: Plan; close: () => void }) {
  const { book, save, undo, act } = useBook();
  const suggestion = value && "last" in value;
  const existing = book.changes.find((c) => c.type === "plan" && c.id === value?.id);
  const [income, isIncome] = useState((value?.cents ?? 0) > 0);
  const [remove, confirm] = useState(false);
  const action = useAction();
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const field = (name: string) => formValue(form, name).trim();
    void action.run(async () => {
      const amount = toCents(field("amount"));
      if (amount <= 0) throw new Error("Use a positive amount.");
      const plan = schedule.safeParse({
        type: "plan",
        id: value?.id ?? crypto.randomUUID(),
        cents: income ? amount : -amount,
        name: field("name"),
        currency: field("currency").toUpperCase(),
        first: field("first"),
        end: field("end") || undefined,
        match: field("match") || undefined,
        note: field("note") || undefined,
        frequency: field("frequency"),
      });
      if (!plan.success) throw new Error("Check the dates, amount and three-letter currency.");
      if (suggestion) await act("schedule", plan.data);
      else await save(plan.data);
      close();
    });
  }
  return (
    <Modal
      title={
        value?.proposed || suggestion ? "Review schedule" : existing ? "Edit schedule" : "Plan a payment"
      }
      close={close}
    >
      <form className="stack" onSubmit={submit}>
        <div className="segmented">
          <button type="button" aria-pressed={!income} onClick={() => isIncome(false)}>
            Bill
          </button>
          <button type="button" aria-pressed={income} onClick={() => isIncome(true)}>
            Income
          </button>
        </div>
        <Field label="Name">
          <Input
            name="name"
            defaultValue={value?.name}
            placeholder={income ? "Athens rent" : "Insurance"}
            required
            maxLength={180}
          />
        </Field>
        <div className="pair">
          <Field label="Amount">
            <Input
              name="amount"
              inputMode="decimal"
              defaultValue={value ? Math.abs(value.cents) / 100 : undefined}
              required
            />
          </Field>
          <Field label="Currency">
            <Input name="currency" defaultValue={value?.currency ?? "CHF"} required maxLength={3} />
          </Field>
        </div>
        <Field label="Repeat">
          <select name="frequency" defaultValue={value?.frequency ?? "monthly"}>
            {Object.entries(frequencies).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <div className="pair">
          <Field label="First date">
            <Input type="date" name="first" required defaultValue={value?.first || today()} />
          </Field>
          <Field label="End date (optional)">
            <Input type="date" name="end" defaultValue={value?.end} />
          </Field>
        </div>
        <Field label="Text on the statement">
          <Input
            name="match"
            maxLength={180}
            defaultValue={value?.match}
            placeholder="Defaults to the schedule name"
          />
        </Field>
        <Field label="Note (optional)">
          <textarea name="note" defaultValue={value?.note} rows={3} maxLength={380} />
        </Field>
        <small>
          The name or text, amount and currency must match a single entry within five days. A schedule never
          adds a transaction.
        </small>
        {action.error}
        <Button type="submit" disabled={action.busy}>
          Save schedule
        </Button>
        {existing && !suggestion && (
          <Button
            type="button"
            variant={remove ? "destructive" : "ghost"}
            disabled={action.busy}
            onClick={() => {
              if (!remove) confirm(true);
              else
                void action.run(async () => {
                  await undo(existing);
                  close();
                });
            }}
          >
            {remove ? "Confirm removal" : "Remove schedule"}
          </Button>
        )}
      </form>
    </Modal>
  );
}

function Budget({ period }: { period: string }) {
  const { book, ledger, save, undo } = useBook();
  const [editing, setEditing] = useState<string>();
  const action = useAction();
  const { available, budgets } = budgetProgress(ledger, book.changes, period);
  const categories = [
    ...new Set(ledger.rows.filter((r) => r.flow === "expense").flatMap((r) => [r.group, r.category])),
  ].sort();
  const selected = budgets.find((b) => b.id === editing);
  const annual = period.length === 4;
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void action.run(async () => {
      const cents = toCents(formValue(f, "amount"));
      if (cents <= 0) throw new Error("Enter a positive monthly budget.");
      const name = formValue(f, "category").trim();
      const id =
        selected?.id ??
        budgets.find((b) => b.name.toLowerCase() === name.toLowerCase())?.id ??
        categoryRule(book.changes, name)?.id ??
        categories.find((c) => c.toLowerCase() === name.toLowerCase()) ??
        name;
      await save({ type: "budget", id, cents });
      setEditing(undefined);
    });
  }
  return (
    <section className="panel stack">
      <div className="split">
        <h2>Budgets</h2>
        <Button size="sm" variant="outline" onClick={() => setEditing("")}>
          <Plus />
          Budget
        </Button>
      </div>
      <small>
        {annual ? "Yearly limits use twelve monthly budgets." : "Monthly limits in CHF."} Spending includes
        refunds.
      </small>
      {budgets.map((b) => {
        const { spent, cap } = b;
        return (
          <div key={b.id} className="budget">
            <button className="split w-full" onClick={() => setEditing(b.id)}>
              <strong>{b.name}</strong>
              <span className="muted">{money(cap)}</span>
            </button>
            {b.missing ? (
              <Link className="with-icon text-link" to={link({ ...b.filter, scope: "missing" })}>
                {b.missing} missing exchange rates <ArrowRight />
              </Link>
            ) : (
              <>
                {" "}
                <span className="track" data-exceeded={spent > cap}>
                  <i style={{ width: Math.min(100, Math.max(0, (spent * 100) / cap)) + "%" }} />
                </span>
                <Link className="split" to={link(b.filter)}>
                  <small>{available ? money(spent) + " spent" : "No entries"}</small>
                  {available && (
                    <small>
                      {money(Math.abs(cap - spent))}
                      {spent > cap ? " over" : " left"}
                    </small>
                  )}
                </Link>
              </>
            )}
          </div>
        );
      })}
      {editing !== undefined && (
        <Modal title={selected ? "Edit budget" : "Monthly budget"} close={() => setEditing(undefined)}>
          <form className="stack" onSubmit={submit}>
            <Field label="Category">
              <Input
                name="category"
                maxLength={100}
                required
                readOnly={!!selected}
                defaultValue={selected?.name}
                list="budget-categories"
              />
            </Field>
            <datalist id="budget-categories">
              {categories.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            <Field label="CHF per month">
              <Input
                name="amount"
                required
                inputMode="decimal"
                defaultValue={selected ? selected.cents / 100 : undefined}
              />
            </Field>
            {action.error}
            <Button disabled={action.busy} type="submit">
              Save budget
            </Button>
            {selected && (
              <Button
                variant="ghost"
                type="button"
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await undo(selected);
                    setEditing(undefined);
                  })
                }
              >
                Remove budget
              </Button>
            )}
          </form>
        </Modal>
      )}
    </section>
  );
}

export default function Planning() {
  const { book, ledger, quotes, save, refresh, ai } = useBook();
  const { period, picker, setPeriod } = usePeriod(true);
  const [editing, setEditing] = useState<Plan | null>();
  const [showAll, expand] = useState(false);
  const action = useAction();
  const undoAction = useAction();
  const defined = plans(book.changes);
  const drafts = book.changes.filter((c) => c.type === "plan").filter((p) => p.proposed);
  const model = ai?.recurring;
  const [checks, setChecks] = useState<RecurringCheck[]>();
  const series = useMemo(
    () => recurring(ledger, book.changes, undefined, model ? 2 : 3),
    [ledger, book.changes, model],
  );
  const aiCandidates = useMemo(() => buildRecurringCandidates(book, ledger), [book, ledger]);
  const [recurringJob, setRecurringJob] = useState<AiJob | null>(null);
  const [failed, setFailed] = useState(false);
  const [aiWaiting, setAiWaiting] = useState(false);
  const [aiClient, setAiClient] = useState("Claude");
  const [aiCompleted, setAiCompleted] = useState<{
    tracked?: number;
    ignored?: number;
    processed: number;
    keys?: Set<string>;
  } | null>(null);
  const [beforeLaunchKeys, setBeforeLaunchKeys] = useState<Set<string> | null>(null);

  const candidatesFingerprint = useMemo(() => {
    if (!aiCandidates.length) return "";
    return `${aiCandidates.length}:${aiCandidates
      .slice(0, 4)
      .map((c) => c.payee)
      .join("|")}:${aiCandidates
      .slice(-2)
      .map((c) => c.payee)
      .join("|")}`;
  }, [aiCandidates]);

  const createdFpRef = useRef("");
  const lastProcessedRef = useRef(0);
  const pollingRef = useRef(false);
  const jobRef = useRef<AiJob | null>(recurringJob);
  const candidatesRef = useRef(aiCandidates);
  useEffect(() => {
    jobRef.current = recurringJob;
  }, [recurringJob]);
  useEffect(() => {
    candidatesRef.current = aiCandidates;
  }, [aiCandidates]);

  const prepareRecurringJob = useCallback(async (fp: string) => {
    const items = candidatesRef.current;
    if (!items.length) return;
    createdFpRef.current = fp;
    setRecurringJob(null);
    setFailed(false);
    try {
      const created = await createAiJob({
        kind: "recurring",
        payload: { items },
        returnPath: "/#/plan",
      });
      if (createdFpRef.current !== fp) return;
      lastProcessedRef.current = created.processedItems;
      setRecurringJob(created);
    } catch {
      if (createdFpRef.current === fp) setFailed(true);
    }
  }, []);

  useEffect(() => {
    if (!aiCandidates.length || aiWaiting) return;
    if (createdFpRef.current === candidatesFingerprint && jobRef.current) return;
    const timer = window.setTimeout(() => {
      void prepareRecurringJob(candidatesFingerprint);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [aiCandidates.length, aiWaiting, candidatesFingerprint, prepareRecurringJob]);

  const pollRecurringJob = useCallback(async () => {
    const activeJob = jobRef.current;
    if (!activeJob || activeJob.status === "completed" || pollingRef.current) return;
    pollingRef.current = true;
    try {
      const updated = await getAiJob(activeJob.id);
      if (jobRef.current?.id !== activeJob.id) return;
      setRecurringJob(updated);
      const advanced = updated.processedItems > lastProcessedRef.current;
      if (advanced) {
        lastProcessedRef.current = updated.processedItems;
        await refresh();
      }
      if (updated.status === "completed") {
        setAiWaiting(false);
        const res = updated.result;
        const tracked = typeof res?.tracked === "number" ? res.tracked : undefined;
        const ignored = typeof res?.ignored === "number" ? res.ignored : undefined;
        setAiCompleted({
          tracked,
          ignored,
          processed: updated.processedItems,
          keys: appliedDecisionKeys(res?.applied),
        });
        createdFpRef.current = "";
        if (!advanced) await refresh();
      }
    } catch {
      // Keep polling on transient network hiccups.
    } finally {
      pollingRef.current = false;
    }
  }, [refresh]);

  const hasActiveRecurringJob = Boolean(recurringJob && recurringJob.status !== "completed");

  useEffect(() => {
    if (!hasActiveRecurringJob) return;
    function onReturn() {
      if (!document.hidden) void pollRecurringJob();
    }
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    const timer = aiWaiting
      ? window.setInterval(() => {
          if (!document.hidden) void pollRecurringJob();
        }, 2000)
      : undefined;
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [hasActiveRecurringJob, aiWaiting, pollRecurringJob]);

  const aiAddedChanges = useMemo<UndoTarget[]>(() => {
    if (!beforeLaunchKeys || !aiCompleted) return [];
    return book.changes
      .filter((c) => {
        if (c.type !== "plan" && c.type !== "dismiss") return false;
        const key = `${c.type}:${c.id}`;
        return !beforeLaunchKeys.has(key) && (!aiCompleted.keys || aiCompleted.keys.has(key));
      })
      .map((c) => ({ type: c.type, id: c.id }));
  }, [book.changes, beforeLaunchKeys, aiCompleted]);

  function handleRecurringLaunched(provider: HandoffProvider) {
    setAiCompleted(null);
    setBeforeLaunchKeys(recurringDecisionKeys(book.changes));
    setAiClient(providerLabel(provider));
    setAiWaiting(true);
  }

  const preparedId =
    createdFpRef.current === candidatesFingerprint && recurringJob?.status !== "completed"
      ? recurringJob?.id
      : undefined;
  const verdicts = new Map(checks?.map((c) => [c.id, c]));
  const candidates = series.map((s) => {
    const check = model && verdicts.get(s.id);
    const verdict =
      check && check.count === s.count && check.last === s.last && check.frequency === s.frequency
        ? check.verdict
        : undefined;
    return { ...s, verdict };
  });
  const remaining = candidates.filter((c) => !c.verdict);
  const batch = remaining.slice(0, reviewSize);
  const reviewed = candidates.length - remaining.length;
  const checkWithRouter =
    model && batch.length
      ? () =>
          void action.run(async () => {
            const result = await api<RecurringCheck[]>("ai/review", {
              feature: "recurring",
              ids: batch.map((s) => s.id),
            });
            setChecks((all) => [...(all ?? []), ...result]);
          })
      : undefined;
  const routerLabel = reviewed ? "Check next " + batch.length : "Check recurring payments";
  const suggestions = candidates
    .filter((s) => s.count >= 3 || s.verdict === "likely")
    .sort(
      (a, b) =>
        Number(b.verdict === "likely") - Number(a.verdict === "likely") ||
        Number(a.verdict === "ordinary") - Number(b.verdict === "ordinary"),
    );
  const descriptions = {
    likely: "Likely recurring",
    ordinary: "Possibly everyday spending",
    uncertain: "Unclear",
  };
  const annual = period.length === 4;
  const due = occurrences(
    defined,
    ledger,
    period + (annual ? "-01-01" : "-01"),
    annual ? period + "-12-31" : lastDay(period),
  );
  let bills = 0,
    income = 0,
    missing = 0;
  for (const { plan } of due) {
    const amount = convert(plan.cents, plan.currency === "CHF" ? 1 : quotes[plan.currency]?.value);
    if (amount === null) missing++;
    else if (amount > 0) income += amount;
    else bills -= amount;
  }
  return (
    <div className="stack">
      <Toolbar title="Plan">{picker}</Toolbar>
      <div className="columns plan-columns">
        <div className="stack">
          <section className="panel stack">
            <div className="split">
              <h2>Recurring bills & income</h2>
              <Button
                variant={aiCandidates.length || aiWaiting ? "outline" : "default"}
                onClick={() => setEditing(null)}
              >
                <Plus />
                Schedule
              </Button>
            </div>
            {due.length > 0 ? (
              <>
                <div className="breakdown">
                  <div>
                    <small>Planned income</small>
                    <strong>{money(income)}</strong>
                  </div>
                  <div>
                    <small>Planned bills</small>
                    <strong>{money(bills)}</strong>
                  </div>
                  <div>
                    <small>Difference</small>
                    <strong>{money(income - bills)}</strong>
                  </div>
                </div>
                {missing > 0 && <p className="note">{missing} without a current quote excluded.</p>}
                {due.some((d) => d.plan.currency !== "CHF") && (
                  <small>Estimates use current exchange rates.</small>
                )}
                <div>
                  {due.map(({ plan, date, entry, uncertain }) => (
                    <div key={plan.id + date} className="line">
                      <Mark name={plan.name} />
                      <button className="min-w-0 grow text-left" onClick={() => setEditing(plan)}>
                        <strong>{plan.name}</strong>
                        <small className="block">
                          {shortDate(date)} · {frequencies[plan.frequency]}
                        </small>
                      </button>
                      <div className="num" data-flow={plan.cents > 0 ? "income" : "expense"}>
                        {money(plan.cents, plan.currency)}
                        {entry ? (
                          <Link className="with-icon text-link flex justify-end" to={link({ id: entry.id })}>
                            <Check />
                            {plan.cents > 0 ? "Received" : "Paid"}
                          </Link>
                        ) : (
                          <small className="block">
                            {uncertain ? "Multiple matches" : date < today() ? "Not confirmed" : "Expected"}
                          </small>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <p className="muted">
                No payments scheduled here. Add rent, insurance or a regular deposit to track what’s due.
              </p>
            )}
          </section>
          {!!drafts.length && (
            <section className="panel stack">
              <h2>Needs confirmation</h2>
              {drafts.map((plan) => (
                <button className="text-left stack" key={plan.id} onClick={() => setEditing(plan)}>
                  <div className="split">
                    <strong>{plan.name}</strong>
                    <span className="num">{money(plan.cents, plan.currency)}</span>
                  </div>
                  <small>{plan.note}</small>
                  <span className="with-icon text-link">
                    Review schedule <ArrowRight />
                  </span>
                </button>
              ))}
              <small>Excluded from planned totals until you save.</small>
            </section>
          )}
          {!!defined.length && (
            <section className="panel">
              <h2>All schedules</h2>
              {defined.map((plan) => (
                <div className="line" key={plan.id}>
                  <button className="grow text-left" onClick={() => setEditing(plan)}>
                    {plan.name}
                    <small className="block">
                      {frequencies[plan.frequency]} · from {shortDate(plan.first, true)}
                    </small>
                  </button>
                  <Button size="sm" variant="ghost" onClick={() => setPeriod(plan.first.slice(0, 7))}>
                    First month
                    <ArrowRight />
                  </Button>
                </div>
              ))}
            </section>
          )}
          <Budget period={period} />
        </div>
        <section className="panel">
          <h2>Possible recurring payments</h2>
          <p className="muted my-3">
            {reviewed
              ? "Review before adding. Suggestions don’t affect totals."
              : "Based on repeating payees and fixed-amount series."}
          </p>
          {aiCompleted && (
            <div className="review-confirmation mb-3" role="status">
              <div className="split">
                <span className="with-icon text-[var(--positive)]">
                  <Check className="size-4" />
                  <strong>
                    Recurring bills updated
                    {aiCompleted.tracked !== undefined || aiCompleted.ignored !== undefined
                      ? ` (${aiCompleted.tracked ?? 0} tracked, ${aiCompleted.ignored ?? 0} ignored)`
                      : aiCompleted.processed > 0
                        ? ` (${aiCompleted.processed} checked)`
                        : ""}
                  </strong>
                </span>
                {aiAddedChanges.length > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled={undoAction.busy}
                    onClick={() =>
                      undoAction.run(async () => {
                        for (const target of aiAddedChanges) {
                          await api("undo", target);
                        }
                        await refresh();
                        setAiCompleted(null);
                        setBeforeLaunchKeys(null);
                      })
                    }
                  >
                    <Undo2 />
                    {undoAction.busy ? "Undoing…" : `Undo ${aiAddedChanges.length}`}
                  </Button>
                )}
              </div>
              <small>
                New recurring schedules appear under Recurring bills &amp; income or Needs confirmation.
              </small>
            </div>
          )}
          {undoAction.error}
          {(aiCandidates.length > 0 || aiWaiting || checkWithRouter) && (
            <div className="plan-review stack">
              <div>
                <h3>
                  {aiCandidates.length === 1
                    ? "1 repeating payee"
                    : `${aiCandidates.length || series.length} repeating payees`}
                </h3>
                <small>
                  {model && reviewed
                    ? `${decisions[model].name} · ${reviewed} checked · ${remaining.length} left`
                    : "Track regular bills and subscriptions. Ignore everyday spending."}
                </small>
              </div>
              {aiCandidates.length > 0 || aiWaiting ? (
                <AiHandoffBar
                  flow="recurring"
                  prompt={buildPromptForFlow("recurring", { jobId: preparedId })}
                  jobId={preparedId}
                  onLaunched={handleRecurringLaunched}
                  waitingFor={aiWaiting ? aiClient : undefined}
                  onCheck={() => void pollRecurringJob()}
                  onCancel={() => setAiWaiting(false)}
                  failed={failed}
                  onRetry={() => void prepareRecurringJob(candidatesFingerprint)}
                  hasOpenRouter={!!model}
                  onRunOpenRouter={checkWithRouter}
                  openRouterLabel={routerLabel}
                  openRouterBusy={action.busy}
                />
              ) : (
                <Button variant="outline" disabled={action.busy} onClick={checkWithRouter}>
                  {action.busy ? <Busy>Checking…</Busy> : routerLabel}
                </Button>
              )}
            </div>
          )}
          {action.error}
          {suggestions.length === 0 ? (
            <p className="muted">No new patterns found.</p>
          ) : (
            suggestions.slice(0, showAll ? undefined : 7).map((s) => (
              <div className="line" key={s.id}>
                <Mark name={s.name} size={26} />
                <button className="grow text-left" onClick={() => setEditing(s)}>
                  <strong>{s.name}</strong>
                  <small className="block">
                    {s.count} entries · last {shortDate(s.last, true)}
                  </small>
                  {s.verdict && model && (
                    <small data-verdict={s.verdict}>
                      {decisions[model].name} · {descriptions[s.verdict]}
                    </small>
                  )}
                </button>
                <button className="num" onClick={() => setEditing(s)}>
                  {money(s.cents, s.currency)}
                  <small className="block">{frequencies[s.frequency]}</small>
                </button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={"Dismiss " + s.name}
                  disabled={action.busy}
                  onClick={() => action.run(() => save({ type: "dismiss", id: s.id }))}
                >
                  <X />
                </Button>
              </div>
            ))
          )}
          {suggestions.length > 7 && (
            <button className="text-link py-2" onClick={() => expand(!showAll)}>
              {showAll ? "Show fewer" : "Show all " + suggestions.length}
            </button>
          )}
        </section>
      </div>
      {editing !== undefined && (
        <PlanEditor value={editing ?? undefined} close={() => setEditing(undefined)} />
      )}
    </div>
  );
}
