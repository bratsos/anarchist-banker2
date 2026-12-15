import { Check, Copy, LoaderCircle } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "~/components/ui/dialog";

export function Brand() {
  return (
    <div className="brand">
      <svg viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
        <use href="/mark.svg#brand" />
      </svg>
      Anarchist Banker
    </div>
  );
}

export function Busy({ children }: { children: ReactNode }) {
  return (
    <span role="status" className="inline-flex items-center justify-center gap-2">
      <LoaderCircle className="size-4 animate-spin" />
      {children}
    </span>
  );
}

export function ErrorNotice({ message }: { message: string }) {
  return message ? (
    <p role="alert" className="error">
      {message}
    </p>
  ) : null;
}

export function formValue(form: FormData, field: string) {
  const value = form.get(field);
  return typeof value === "string" ? value : "";
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      {label}
      {children}
    </label>
  );
}

export function Modal({
  title,
  close,
  children,
  wide = false,
  sheet = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
  sheet?: boolean;
}) {
  // A phone back gesture closes the dialog before it can change the filters underneath.
  const dismiss = useEffectEvent(close);
  useEffect(() => {
    const dialog = crypto.randomUUID();
    const current = (): Record<string, unknown> => (history.state as Record<string, unknown>) || {};
    if (current().dialog) history.replaceState({ ...current(), dialog }, "", location.href);
    else history.pushState({ ...current(), dialog }, "", location.href);
    function back() {
      dismiss();
    }
    window.addEventListener("popstate", back, { once: true });
    return () => {
      window.removeEventListener("popstate", back);
      queueMicrotask(() => {
        if (current().dialog === dialog) history.back();
      });
    };
  }, []);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent sheet={sheet} className={wide ? "sm:max-w-2xl" : ""} aria-describedby={undefined}>
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function CopyText({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<"ready" | "copied" | "manual">("ready");
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        type="button"
        onClick={() => {
          if (!navigator.clipboard) return setState("manual");
          navigator.clipboard.writeText(value).then(
            () => setState("copied"),
            () => setState("manual"),
          );
        }}
      >
        {state === "copied" ? (
          <>
            <Check />
            Copied
          </>
        ) : (
          <>
            <Copy />
            {label}
          </>
        )}
      </Button>
      {state === "manual" && (
        <textarea
          readOnly
          aria-label="Copy manually"
          onFocus={(e) => e.target.select()}
          defaultValue={value}
        />
      )}
    </>
  );
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const active = useRef(false);
  async function run(fn: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setIssue("");
    try {
      await fn();
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "Try again.");
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return { busy, run, error: <ErrorNotice message={issue} /> };
}
