import { useEffect, useEffectEvent, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router";
import { Info, RefreshCw, Settings } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import type { IbkrStatus } from "../worker/ibkr.ts";
import { shortDate } from "../core/money.ts";
import { api, errorText } from "./api.ts";
import { useBook } from "./book.tsx";
import { Busy, CopyText, ErrorNotice, Field, Modal, formValue, useAction } from "./ui.tsx";

// IBKR truncates the Configure with AI prompt at 200 characters.
const instructions =
  "Activity XML. Account Info ID/CCY. All fields (FX Rate to Base, Transaction ID, Trade ID, Buy/Sell) " +
  "for NAV Summary, Change in NAV, Open Positions summary, Cash Transactions detail, Trades executions";

const local = ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
const syncedAt = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

function Connect({ close, done }: { close: () => void; done: (value: IbkrStatus) => void }) {
  const action = useAction();
  const { book, user } = useBook();
  const names = book.documents.flatMap((d) => (d.statement.holder ? [d.statement.holder] : []));
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    void action.run(async () => {
      const data = new FormData(form);
      const result = await api<IbkrStatus>("ibkr", {
        intent: "connect",
        holder: formValue(data, "holder").trim() || undefined,
        query: formValue(data, "query"),
        token: formValue(data, "token"),
      });
      form.reset();
      done(result);
    });
  }
  return (
    <Modal title="Connect IBKR" close={close}>
      <form className="stack connection-form" autoComplete="off" onSubmit={submit}>
        <div className="stack connection-fields">
          <div className="stack text-sm">
            <p>
              In IBKR, open <strong>Performance &amp; Reports → Flex Queries</strong>. Paste these
              instructions into <strong>Configure with AI</strong> or use the pencil to edit a saved query.
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CopyText label="Copy instructions" value={instructions} />
              <a
                className="text-link"
                href="https://www.ibkrguides.com/clientportal/configure-flex-with-ai.htm"
                target="_blank"
                rel="noreferrer"
              >
                IBKR guide
              </a>
            </div>
            <p>
              Choose <strong>Edit Manually</strong>. In each section except Account Information, use{" "}
              <strong>Select All</strong> for fields. Save each section, then save the query as{" "}
              <strong>Banker</strong>.
            </p>
            <details>
              <summary>Check the six sections and report settings</summary>
              <div className="stack mt-2 text-sm">
                <p>
                  To create the query without AI, click <strong>+</strong> next to Activity Flex Query. Check
                  these settings before saving.
                </p>
                <ul className="list-disc space-y-1 pl-5">
                  <li>
                    <strong>Account Information</strong> · Account ID and base currency only
                  </li>
                  <li>
                    <strong>Net Asset Value (NAV) Summary in Base</strong> · All fields
                  </li>
                  <li>
                    <strong>Change in NAV</strong> · All fields
                  </li>
                  <li>
                    <strong>Open Positions</strong> · Closing summary only. Include FX Rate to Base.
                  </li>
                  <li>
                    <strong>Cash Transactions</strong> · All types, Detail only. Include Transaction ID and FX
                    Rate to Base.
                  </li>
                  <li>
                    <strong>Trades</strong> · Executions only. Include Trade ID, Transaction ID and Buy/Sell.
                    Exclude cancelled trades.
                  </li>
                </ul>
                <p>
                  Choose one account, English XML, Last 365 Calendar Days and yyyyMMdd dates. Use a semicolon
                  between date and time. Leave Breakout by Day off.
                </p>
              </div>
            </details>
          </div>
          <div className="stack text-sm">
            <p id="ibkr-query-help">
              Return to <strong>Flex Queries</strong>. Under <strong>Activity Flex Query</strong>, click{" "}
              <Info className="inline size-4" aria-label="Info" /> beside Banker. Copy the numeric{" "}
              <strong>Query ID</strong>.
            </p>
            <Field label="Activity Flex Query ID">
              <Input
                name="query"
                required
                inputMode="numeric"
                pattern="[0-9]+"
                maxLength={24}
                autoComplete="off"
                aria-describedby="ibkr-query-help"
                title="Use the numeric Query ID. Account numbers beginning with U won’t work."
              />
            </Field>
          </div>
          <div className="stack text-sm">
            <p id="ibkr-token-help">
              On the same page, click <Settings className="inline size-4" aria-label="the gear" /> beside{" "}
              <strong>Flex Web Service Configuration</strong>. Enable the service, save and copy{" "}
              <strong>Current Token</strong>. Check its expiry. A new token invalidates the old one.
            </p>
            <Field label="Flex Web Service token">
              <Input
                name="token"
                type="password"
                required
                minLength={8}
                maxLength={128}
                autoComplete="off"
                aria-describedby="ibkr-token-help"
              />
            </Field>
          </div>
          <Field label="Statement owner (optional)">
            <Input
              name="holder"
              list="ibkr-holders"
              maxLength={60}
              autoComplete="off"
              placeholder="Existing owner or Shared"
            />
            <datalist id="ibkr-holders">
              {[...new Set(["Shared", user.name, ...names])].map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </Field>
          <small>
            Use the same owner as your bank. Reports are shared with the household. The encrypted token stays out
            of backups.
          </small>
        </div>
        <div className="stack">
          {action.error}
          <Button type="submit" disabled={action.busy}>
            {action.busy ? <Busy>Getting your IBKR report…</Busy> : "Connect & sync"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function Ibkr() {
  const { refresh } = useBook();
  const [status, setStatus] = useState<IbkrStatus>();
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<"connect" | "disconnect">();
  const action = useAction();
  const reload = useEffectEvent(refresh);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function read() {
      try {
        const value = await api<IbkrStatus>("ibkr");
        if (!active) return;
        setStatus(value);
        if (value.busy) timer = window.setTimeout(() => void read(), 3000);
        else if (timer) await reload();
      } catch (e) {
        if (active) setError(errorText(e));
      }
    }
    void read();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);
  function done(value: IbkrStatus) {
    setStatus(value);
    setDialog(undefined);
    setError("");
    void refresh().catch((e) => setError(errorText(e)));
  }
  const busy = action.busy || status?.busy;
  function run(intent: "refresh" | "disconnect") {
    void action.run(async () => done(await api<IbkrStatus>("ibkr", { intent })));
  }
  return (
    <section className="panel stack" id="ibkr">
      <div>
        <h2>Interactive Brokers</h2>
        <p className="muted mt-2">
          {status?.account && status.asOf ? (
            <>
              <Link to="/wealth" className="text-link">
                {status.account}
              </Link>{" "}
              · Through {shortDate(status.asOf, true)}
            </>
          ) : (
            "Sync up to a year of holdings, trades and dividends through the previous business day."
          )}
        </p>
      </div>
      {status?.account && status.synced && (
        <small>
          Last sync {syncedAt.format(status.synced)} · {local ? "Manual on this Mac" : "Daily at 06:15 UTC"}
        </small>
      )}
      <ErrorNotice message={error || status?.issue || ""} />
      {!status && !error && <Busy>Checking connection…</Busy>}
      {status &&
        (status.account ? (
          <>
            <Button variant="outline" disabled={busy} onClick={() => run("refresh")}>
              {busy ? (
                <Busy>Syncing IBKR…</Busy>
              ) : (
                <>
                  <RefreshCw />
                  Refresh IBKR
                </>
              )}
            </Button>
            <div className="split text-sm">
              <button className="text-link" disabled={busy} onClick={() => setDialog("connect")}>
                Update connection
              </button>
              <button className="text-link" disabled={busy} onClick={() => setDialog("disconnect")}>
                Disconnect
              </button>
            </div>
          </>
        ) : (
          <Button variant="outline" disabled={busy} onClick={() => setDialog("connect")}>
            {busy ? <Busy>Syncing IBKR…</Busy> : "Connect IBKR"}
          </Button>
        ))}
      {!dialog && action.error}
      {dialog === "connect" && <Connect close={() => setDialog(undefined)} done={done} />}
      {dialog === "disconnect" && (
        <Modal title="Disconnect IBKR?" close={() => setDialog(undefined)}>
          <p>
            Banker will delete the saved token and stop syncing. Imported balances and transactions stay in your
            household.
          </p>
          {action.error}
          <Button variant="destructive" disabled={action.busy} onClick={() => run("disconnect")}>
            Disconnect IBKR
          </Button>
        </Modal>
      )}
    </section>
  );
}
