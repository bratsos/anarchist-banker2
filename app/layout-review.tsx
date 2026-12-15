import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Check, RefreshCw, Wand2 } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { decisions } from "../core/ai.ts";
import {
  amountCurrency,
  applyLayout,
  bankExtras,
  knownColumns,
  layoutInput,
  learnLayout,
  mappingFor,
  suggestedColumns,
} from "../core/layout.ts";
import type { BankTable, Mapping, Role } from "../core/layout.ts";
import { documentId } from "../core/ledger.ts";
import { columnFields, totalFields } from "../core/model.ts";
import type { Layout, Statement } from "../core/model.ts";
import { money, shortDate } from "../core/money.ts";
import { bankHeading } from "../core/statements.ts";
import { AiHandoffBar, buildPromptForFlow } from "./ai-connect.tsx";
import { api, errorText } from "./api.ts";
import type { AiJob, AiProvider } from "./api.ts";
import { useBook } from "./book.tsx";
import { Busy, Field, Modal, useAction } from "./ui.tsx";

export type PendingFile = { file: File; table: BankTable; delimiterHint?: string };
export type ReviewedFiles = { statements: Map<File, Statement>; layout: Layout };
export type AiColumnResolution = {
  mapping: Mapping;
  dateOrder?: Layout["dateOrder"];
  note?: string;
  jobId?: string;
};
type Preview =
  (ReviewedFiles & { ok: true; duplicates: number }) | { ok: false; issue: string; edit: boolean };
const entryCount = (n: number) => (n === 1 ? "1 entry" : n.toLocaleString() + " entries");

const roleAliases: Record<string, Role> = {
  date: "Date",
  bookingdate: "Date",
  booking_date: "Date",
  postingdate: "Date",
  posting_date: "Date",
  description: "Description",
  memo: "Description",
  payee: "Description",
  amount: "Amount",
  signedamount: "Amount",
  signed_amount: "Amount",
  debit: "Debit",
  moneyout: "Debit",
  money_out: "Debit",
  credit: "Credit",
  moneyin: "Credit",
  money_in: "Credit",
  account: "Account",
  currency: "Currency",
  status: "Status",
  state: "Status",
  reference: "Reference",
  balance: "Balance",
  runningbalance: "Balance",
  running_balance: "Balance",
  opening: "Opening",
  openingbalance: "Opening",
  opening_balance: "Opening",
  closing: "Closing",
  closingbalance: "Closing",
  closing_balance: "Closing",
  totalin: "TotalIn",
  total_in: "TotalIn",
  totalout: "TotalOut",
  total_out: "TotalOut",
};

const totalRoleSet = new Set<string>(totalFields);

export function anonymizeSampleCell(raw: string): string {
  return raw
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/gi, "[IBAN]")
    .replace(/\S+@\S+\.\S+/g, "[EMAIL]")
    .replace(/\b\d{10,}\b/g, "[ACCOUNT]")
    .slice(0, 80);
}

export function buildColumnsJobPayload(
  files: PendingFile[],
  delimiterHint?: string,
): Record<string, unknown> {
  const primary = files[0];
  const table = primary.table;
  const info = layoutInput(
    table,
    files.map((f) => f.table),
  );
  const sampleRows = table.rows
    .filter((row) => row.some((cell) => cell.trim()))
    .slice(0, 5)
    .map((row) => row.map((cell) => anonymizeSampleCell(cell)));
  const availableFields = [...columnFields, ...(table.totals.length ? totalFields : [])];
  const inferredDelimiter =
    delimiterHint ??
    primary.delimiterHint ??
    (table.source === "pdf"
      ? "pdf"
      : primary.file.name.toLowerCase().endsWith(".xlsx")
        ? "xlsx"
        : ",");
  return {
    tableId: table.id,
    fileName: primary.file.name,
    fileCount: files.length,
    source: table.source,
    headers: table.headers,
    shapes: info.shapes,
    totals: table.totals.map((t) => ({ label: t.label, value: anonymizeSampleCell(t.value) })),
    sampleRows,
    delimiterHint: inferredDelimiter,
    availableFields,
  };
}

function parseDateOrderHint(raw: unknown): Layout["dateOrder"] | undefined {
  if (typeof raw !== "string") return undefined;
  const upper = raw.trim().toUpperCase();
  if (!upper) return undefined;
  if (upper === "DMY" || /^D{1,2}[./-]M{1,2}[./-]Y{2,4}$/.test(upper)) return "dmy";
  if (upper === "MDY" || /^M{1,2}[./-]D{1,2}[./-]Y{2,4}$/.test(upper)) return "mdy";
  if (upper === "YMD" || /^Y{2,4}[./-]M{1,2}[./-]D{1,2}$/.test(upper)) return "ymd";
  return undefined;
}

function findColumnIndex(labels: string[], value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value < labels.length) {
    return value;
  }
  if (typeof value !== "string") return undefined;
  const needle = value.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!needle) return undefined;
  if (/^\d+$/.test(needle)) {
    const idx = Number(needle);
    if (idx >= 0 && idx < labels.length) return idx;
  }
  const exact = labels.indexOf(needle);
  if (exact >= 0) return exact;
  const lower = needle.toLowerCase();
  const ci = labels.findIndex((h) => h.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase() === lower);
  if (ci >= 0) return ci;
  const mapped = bankHeading(needle).toLowerCase();
  const byHeading = labels.findIndex((h) => bankHeading(h).toLowerCase() === mapped);
  return byHeading >= 0 ? byHeading : undefined;
}

export function parseAiColumnResult(
  table: BankTable,
  result: unknown,
  jobId?: string,
): AiColumnResolution | null {
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  const record = result as Record<string, unknown>;
  const rawMapping =
    record.mapping && typeof record.mapping === "object" && !Array.isArray(record.mapping)
      ? (record.mapping as Record<string, unknown>)
      : record.fields && typeof record.fields === "object" && !Array.isArray(record.fields)
        ? (record.fields as Record<string, unknown>)
        : record;
  const resolved: Mapping = {};
  const totalLabels = table.totals.map((t) => t.label);
  for (const [key, value] of Object.entries(rawMapping)) {
    if (value == null || value === "") continue;
    const role = roleAliases[key.trim().toLowerCase().replace(/\s+/g, "_")];
    if (!role) continue;
    const targets = totalRoleSet.has(role) ? totalLabels : table.headers;
    const idx = findColumnIndex(targets, value);
    if (idx !== undefined) resolved[role] = idx;
  }
  if (!Object.keys(resolved).length) return null;
  const mapping = suggestedColumns(table, resolved);
  if (!Object.keys(mapping).length) return null;
  const dateOrder =
    parseDateOrderHint(record.dateOrder) ??
    parseDateOrderHint(record.date_order) ??
    parseDateOrderHint(record.dateFormat) ??
    parseDateOrderHint(record.date_format);
  const note = typeof record.note === "string" && record.note.trim() ? record.note.trim() : undefined;
  return { mapping, dateOrder, note, jobId };
}

const names: Record<Role, string> = {
  Date: "Booking date",
  Description: "Description",
  Amount: "Signed amount",
  Debit: "Money out",
  Credit: "Money in",
  Account: "Account",
  Currency: "Currency",
  Status: "Status",
  Reference: "Reference",
  Balance: "Balance",
  Opening: "Opening balance",
  Closing: "Closing balance",
  TotalIn: "Total in",
  TotalOut: "Total out",
};

function Payments({ statement, limit }: { statement: Statement; limit?: number }) {
  return statement.entries.slice(0, limit).map((r, i) => (
    <div key={i} className="line">
      <span className="min-w-0 flex-1">
        {r.description}
        <small className="block">
          {shortDate(r.date, true)} · {statement.account}
        </small>
      </span>
      <span className="num">{money(r.cents, statement.currency)}</span>
    </div>
  ));
}

function CheckPayments({
  file,
  statement,
  checked,
  onCheck,
}: {
  file: File;
  statement: Statement;
  checked: boolean;
  onCheck: (checked: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className="review-line" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {checked ? "Checked" : "Check"} {entryCount(statement.entries.length)} · {file.name}
      </summary>
      {open && (
        <>
          <div className="max-h-60 overflow-auto">
            <Payments statement={statement} />
          </div>
          <label className="line">
            <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} />I checked
            these entries and their signs against the PDF.
          </label>
        </>
      )}
    </details>
  );
}

export function LayoutReview({
  files,
  saved,
  aiResolution,
  aiJob,
  aiWaiting = false,
  aiClient,
  autoOpenRouter = false,
  onAiLaunched,
  onAiCancel,
  onAiRetry,
  onAiCheckNow,
  close,
  onImport,
}: {
  files: PendingFile[];
  saved?: Layout;
  aiResolution?: AiColumnResolution;
  aiJob?: AiJob | null;
  aiWaiting?: boolean;
  aiClient?: string;
  autoOpenRouter?: boolean;
  onAiLaunched?: (provider: AiProvider | "copy") => void;
  onAiCancel?: () => void;
  onAiRetry?: () => void;
  onAiCheckNow?: () => void;
  close: () => void;
  onImport: (batch: ReviewedFiles) => void;
}) {
  const { ai, undo, book } = useBook();
  const model = ai?.columns;
  const action = useAction();
  const table = files[0].table;
  const known = knownColumns(table.headers, true);
  const [mapping, setMapping] = useState<Mapping>(() => {
    if (aiResolution) return suggestedColumns(table, aiResolution.mapping);
    try {
      return saved ? mappingFor(table, saved) : knownColumns(table.headers);
    } catch {
      // An obsolete layout can be corrected or forgotten from this dialog.
      return knownColumns(table.headers);
    }
  });
  const [order, setOrder] = useState<Layout["dateOrder"] | undefined>(
    aiResolution?.dateOrder ?? (saved?.dateOrder === "ymd" ? undefined : saved?.dateOrder),
  );
  const [receivedFromAi, setReceivedFromAi] = useState(Boolean(aiResolution));
  const [account, setAccount] = useState("");
  const [currency, setCurrency] = useState<string>();
  const code = currency ?? amountCurrency(table, mapping) ?? "";
  const [excluded, setExcluded] = useState<File[]>([]);
  const [checked, setChecked] = useState<Statement[]>([]);
  const [step, setStep] = useState<"saved" | "choose" | "manual" | "suggested">(
    aiResolution ? "suggested" : saved ? "saved" : model ? "choose" : "manual",
  );
  const appliedAiRef = useRef<AiColumnResolution | undefined>(aiResolution);
  const autoRanRef = useRef(false);
  const selected = useMemo(() => files.filter(({ file }) => !excluded.includes(file)), [files, excluded]);
  const input = useMemo(
    () =>
      layoutInput(
        table,
        selected.map((f) => f.table),
      ),
    [table, selected],
  );
  const preview = useMemo<Preview>(() => {
    if (!selected.length) return { ok: false, issue: "Choose at least one file.", edit: false };
    let current: File | undefined;
    try {
      const layout = learnLayout(
        table,
        mapping,
        order,
        selected.map((f) => f.table),
      );
      const statements = new Map<File, Statement>();
      const ids = new Set(book.documents.map((d) => d.id));
      let duplicates = 0;
      for (const item of selected) {
        current = item.file;
        const statement = applyLayout(item.table, layout, { account, currency: code });
        const id = documentId(statement);
        if (ids.has(id)) duplicates++;
        ids.add(id);
        statements.set(item.file, statement);
      }
      return { ok: true, layout, statements, duplicates };
    } catch (error) {
      const prefix = files.length > 1 && current ? current.name + " — " : "";
      return { ok: false, issue: prefix + errorText(error), edit: !current };
    }
  }, [table, mapping, order, files, selected, account, code, book.documents]);

  useEffect(() => {
    if (!aiResolution || aiResolution === appliedAiRef.current) return;
    appliedAiRef.current = aiResolution;
    setMapping(suggestedColumns(table, aiResolution.mapping));
    if (aiResolution.dateOrder) setOrder(aiResolution.dateOrder);
    setStep("suggested");
    setReceivedFromAi(true);
  }, [aiResolution, table]);

  async function suggest() {
    const result = await api<Mapping>("ai/review", { ...input, model });
    setMapping(suggestedColumns(table, result));
    setReceivedFromAi(false);
    setStep("suggested");
  }

  const runAutoOpenRouter = useEffectEvent(() => {
    void action.run(suggest);
  });

  useEffect(() => {
    if (!autoOpenRouter || !model || saved || aiResolution || autoRanRef.current) return;
    autoRanRef.current = true;
    runAutoOpenRouter();
  }, [autoOpenRouter, model, saved, aiResolution]);

  const handoffPrompt = useMemo(
    () => buildPromptForFlow("columns", { jobId: aiJob?.id }),
    [aiJob?.id],
  );

  function column(label: string, i: number, roles: readonly Role[], sample: string) {
    const assignments = roles.filter((role) => mapping[role] === i);
    const assigned = assignments.length > 1 ? undefined : assignments[0];
    return (
      <label className="line layout-column" key={roles[0] + i}>
        <span className="min-w-0 flex-1">
          {label}
          <small className="block truncate">{sample || "Empty"}</small>
        </span>
        <select
          aria-label={label}
          value={assigned ?? (assignments.length ? "conflict" : "")}
          disabled={assigned && known[assigned] != null}
          onChange={(e) => {
            const next = { ...mapping };
            for (const role of roles) if (next[role] === i) delete next[role];
            const role = roles.find((r) => r === e.target.value);
            if (role) next[role] = i;
            setMapping(next);
          }}
        >
          {assignments.length > 1 && (
            <option disabled value="conflict">
              Choose one role
            </option>
          )}
          <option value="">{roles === columnFields && bankExtras.includes(label) ? label : "Unused"}</option>
          {roles.map((role) => (
            <option key={role} value={role} disabled={known[role] != null}>
              {names[role]}
            </option>
          ))}
        </select>
      </label>
    );
  }

  const chosen = selected.length;
  const items = preview.ok ? [...preview.statements.values()] : [];
  const first = items[0];
  const skipped = items.reduce((n, s) => n + s.skipped, 0);
  const unchecked =
    table.source === "pdf" && !table.totals.length && preview.ok
      ? [...preview.statements].filter(([, s]) => !s.balance || s.entries.length < 2)
      : [];
  const ready = preview.ok && unchecked.every(([, s]) => checked.includes(s));
  const sample = selected[0]?.table ?? table;
  return (
    <Modal title={step === "choose" ? "New statement layout" : "Review statement layout"} close={close} wide>
      {files.length === 1 ? (
        <strong className="filename">{files[0].file.name}</strong>
      ) : (
        <details>
          <summary>
            {chosen} of {files.length} statements selected
          </summary>
          {files.map(({ file }, i) => (
            <label key={i} className="line">
              <input
                type="checkbox"
                disabled={action.busy}
                checked={!excluded.includes(file)}
                onChange={(e) =>
                  setExcluded(e.target.checked ? excluded.filter((f) => f !== file) : [...excluded, file])
                }
              />
              <span className="filename">{file.name}</span>
            </label>
          ))}
        </details>
      )}
      {receivedFromAi && (
        <div
          className="review-line flex items-start gap-2.5 border border-[var(--positive)]/35 bg-[var(--positive)]/10"
          role="status"
        >
          <Check className="mt-0.5 size-4 shrink-0 text-[var(--positive)]" />
          <div className="min-w-0 flex-1">
            <strong className="text-[var(--positive)]">
              Column mapping received from AI — ready to import
            </strong>
            {aiResolution?.note && <small className="mt-0.5 block">{aiResolution.note}</small>}
          </div>
        </div>
      )}
      {!saved && aiWaiting && !receivedFromAi && (
        <div className="review-line stack" role="status">
          <div className="split">
            <Busy>Waiting for {aiClient || "Claude"} to send the column mapping back…</Busy>
            <div className="flex flex-wrap items-center gap-2">
              {onAiCheckNow && (
                <Button variant="outline" size="sm" type="button" onClick={onAiCheckNow}>
                  <RefreshCw /> Check now
                </Button>
              )}
              {onAiRetry && (
                <Button variant="ghost" size="sm" type="button" onClick={onAiRetry}>
                  Retry
                </Button>
              )}
              {onAiCancel && (
                <Button variant="ghost" size="sm" type="button" onClick={onAiCancel}>
                  Cancel
                </Button>
              )}
            </div>
          </div>
          <small>
            Once your AI calls <code>save_layout</code>, the columns fill in here automatically.
          </small>
        </div>
      )}
      {step === "choose" && model ? (
        <>
          <p>
            Match the columns once for {files.length > 1 ? "these files" : "this file"}. Banker remembers the
            layout when you import.
          </p>
          <section className="review-line stack">
            <strong>Map columns with your AI subscription</strong>
            <small>
              Sends only headings and 5 anonymized sample rows via your connected AI — no API key needed.
            </small>
            <AiHandoffBar
              flow="columns"
              prompt={handoffPrompt}
              jobId={aiJob?.id}
              onLaunched={onAiLaunched}
              compact
            />
          </section>
          <section className="review-line stack">
            <strong>Or use OpenRouter ({decisions[model].name})</strong>
            <p>{input.headers.map((name, i) => name + " (" + input.shapes[i] + ")").join(" · ")}</p>
            {!!input.totals.length && <p>{input.totals.join(" · ")}</p>}
            <small>
              Only these labels and data types go to OpenRouter. Uses credits · Zero data retention
            </small>
          </section>
          {action.error}
          <div className="actions">
            <Button variant="outline" disabled={action.busy} onClick={() => setStep("manual")}>
              Match by hand
            </Button>
            <Button disabled={action.busy || !chosen} onClick={() => action.run(suggest)}>
              {action.busy ? (
                <Busy>Matching…</Busy>
              ) : (
                <>
                  <Wand2 /> Match with AI
                </>
              )}
            </Button>
          </div>
        </>
      ) : (
        <>
          {!saved && !receivedFromAi && (
            <section className="review-line stack">
              <div className="split">
                <strong>New bank format — map columns with AI</strong>
                <small>{table.headers.length} columns detected</small>
              </div>
              <AiHandoffBar
                flow="columns"
                prompt={handoffPrompt}
                jobId={aiJob?.id}
                onLaunched={onAiLaunched}
                hasOpenRouter={Boolean(model)}
                onRunOpenRouter={model ? () => void action.run(suggest) : undefined}
                openRouterLabel={model ? "Match with AI" : undefined}
                openRouterBusy={action.busy}
                compact
              />
            </section>
          )}
          {step === "saved" && saved && (
            <div className="split">
              <span className="muted">Saved household layout</span>
              <button
                className="text-link"
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    await undo(saved);
                    close();
                  })
                }
              >
                Forget layout
              </button>
            </div>
          )}
          {(mapping.Account == null || mapping.Currency == null) && (
            <div className="pair items-end layout-account">
              {mapping.Account == null && (
                <Field label={chosen > 1 ? "Account for all files" : "Account"}>
                  <Input
                    value={account}
                    placeholder="Account name"
                    list="bank-accounts"
                    maxLength={180}
                    onChange={(e) => setAccount(e.target.value)}
                  />
                  <datalist id="bank-accounts">
                    {[
                      ...new Set(
                        book.documents
                          .filter((d) => d.statement.kind === "bank")
                          .map((d) => d.statement.account),
                      ),
                    ].map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </datalist>
                </Field>
              )}
              {mapping.Currency == null && (
                <Field label="Currency">
                  <Input
                    value={code}
                    placeholder="CHF"
                    maxLength={3}
                    onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                  />
                </Field>
              )}
            </div>
          )}
          {!preview.ok ? (
            <p className="muted" role="status">
              {preview.issue}
            </p>
          ) : unchecked.length ? (
            <>
              <p>No totals to verify these payments. Check each file before importing.</p>
              {unchecked.map(([file, statement], i) => (
                <CheckPayments
                  key={i}
                  file={file}
                  statement={statement}
                  checked={checked.includes(statement)}
                  onCheck={(ok) =>
                    setChecked(items.filter((s) => (s === statement ? ok : checked.includes(s))))
                  }
                />
              ))}
            </>
          ) : (
            <section className="review-line">
              <strong>
                {entryCount(items.reduce((n, s) => n + s.entries.length, 0))} read
                {skipped > 0 && " · " + skipped + " skipped"}
                {preview.duplicates > 0 &&
                  " · " +
                    preview.duplicates +
                    (preview.duplicates === 1 ? " duplicate statement" : " duplicate statements")}
              </strong>
              <Payments statement={first} limit={2} />
              <small>
                {items.every((s) => s.balance && s.entries.length > 1)
                  ? "Running balances match."
                  : table.totals.length
                    ? "Printed totals match."
                    : "No running balance to check. Verify the amounts and signs."}
              </small>
            </section>
          )}
          <details open={step === "manual" || (!preview.ok && preview.edit)}>
            <summary>{step === "suggested" ? "Check the suggested columns" : "Column mapping"}</summary>
            {table.headers.map((h, i) =>
              column(
                h,
                i,
                columnFields,
                sample.rows[0][sample.headers.findIndex((v) => v.toLowerCase() === h.toLowerCase())],
              ),
            )}
            {table.totals.map(({ label }, i) =>
              column(
                label,
                i,
                totalFields,
                sample.totals.find((t) => t.label.toLowerCase() === label.toLowerCase())?.value ?? "",
              ),
            )}
            <Field label="Date order">
              <select value={order ?? ""} onChange={(e) => setOrder(layoutOrder(e.target.value))}>
                <option value="">Detect from dates</option>
                <option value="dmy">Day first</option>
                <option value="mdy">Month first</option>
                <option value="ymd">Year first</option>
              </select>
            </Field>
          </details>
          {action.error}
          <div className="actions">
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button
              disabled={!ready || action.busy}
              onClick={() => {
                if (ready) onImport(preview);
              }}
            >
              {step === "saved" ? "Import" : "Save layout & import"}
              {chosen > 1 && " " + chosen}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

function layoutOrder(value: string) {
  return value === "dmy" || value === "mdy" || value === "ymd" ? value : undefined;
}
