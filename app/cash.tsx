import { useState, type FormEvent } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { api } from "./api.ts";
import { useBook, loadRates } from "./book.tsx";
import { Field, Modal, useAction, formValue } from "./ui.tsx";
import { statement, type Document } from "../core/model.ts";
import { money, today, toCents } from "../core/money.ts";

export function Manual({ close, holder, source }: { close: () => void; holder?: string; source?: Document }) {
  const { book, refresh } = useBook();
  const existing = source?.statement;
  const row = existing?.entries[0];
  const [kind, setKind] = useState<"income" | "expense">(row?.flow === "income" ? "income" : "expense");
  const action = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (k: string) => formValue(form, k).trim();
    void action.run(async () => {
      const value = toCents(text("amount"));
      if (value <= 0) throw new Error("Use a positive amount.");
      const data = statement.parse({
        kind: "bank",
        manual: existing?.manual ?? crypto.randomUUID(),
        account: text("account"),
        holder: existing?.holder || holder || undefined,
        currency: text("currency").toUpperCase(),
        entries: [
          {
            description: text("description"),
            date: text("date"),
            category: text("category") || "Uncategorised",
            flow: kind,
            cents: kind === "expense" ? -value : value,
          },
        ],
      });
      const filename = [
        "Cash",
        text("description"),
        text("date"),
        money(data.entries[0].cents, data.currency),
      ].join(" · ");
      await api(source ? "cash" : "import", { statement: data, filename, replace: source?.id });
      await loadRates([data], book.rates, () => undefined);
      await refresh();
      close();
    });
  }
  return (
    <Modal title={source ? "Correct cash transaction" : "Add a cash transaction"} close={close}>
      <form className="stack" onSubmit={submit}>
        <p className="muted">Use this for money outside your statements. For expected payments, use Plan.</p>
        <div className="segmented">
          {(["expense", "income"] as const).map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k === "expense" ? "Expense" : "Income"}
            </button>
          ))}
        </div>
        <Field label="Description">
          <Input name="description" defaultValue={row?.description} required maxLength={140} />
        </Field>
        <div className="pair">
          <Field label="Amount">
            <Input
              name="amount"
              required
              inputMode="decimal"
              defaultValue={row ? (Math.abs(row.cents) / 100).toFixed(2) : undefined}
            />
          </Field>
          <Field label="Currency">
            <Input name="currency" required maxLength={3} defaultValue={existing?.currency ?? "CHF"} />
          </Field>
        </div>
        <Field label="Account">
          <Input name="account" required defaultValue={existing?.account ?? "Cash"} />
        </Field>
        <Field label="Category">
          <Input name="category" defaultValue={row?.category} />
        </Field>
        <Field label="Date">
          <Input name="date" type="date" required defaultValue={row?.date ?? today()} max={today()} />
        </Field>
        {action.error}
        <Button type="submit" disabled={action.busy}>
          Save transaction
        </Button>
      </form>
    </Modal>
  );
}
