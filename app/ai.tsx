import { Toolbar } from "./toolbar.tsx";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router";
import { ArrowUpRight, ChevronRight, KeyRound, Plug, ShieldCheck, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { defaults, features, decisionKeys, decisions, preferences, askName } from "../core/ai.ts";
import type { Feature, Preferences, Usage, ModelCatalog, Settings } from "../core/ai.ts";
import type { SearchMode } from "../core/merchants.ts";
import { link, useBook } from "./book.tsx";
import {
  api,
  errorText,
  fetchAgentActivity,
  revokeAiConnection,
} from "./api.ts";
import type { AgentActivityItem } from "./api.ts";
import {
  ConnectAiModal,
  inferProvider,
  providerLabel,
  useAiConnections,
} from "./ai-connect.tsx";
import { Busy, CopyText, ErrorNotice, Field, Modal, formValue, useAction } from "./ui.tsx";

const tasks = Object.keys(features) as Feature[];
const sharing = {
  ask: "Question, up to three recent exchanges, filters, record dates and matching records",
  recurring: "Payees, dates and payment frequency",
  categories: "Payee names, category choices and public results from approved searches",
  columns: "Reviewed headings, data types and total labels from new statement layouts",
};
const usd = (cost: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 8,
  }).format(cost);
const count = (value: number) => value.toLocaleString("en-US");
const shortTime = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const AskModel = lazy(() => import("./model-picker.tsx"));

function Privacy() {
  return (
    <div className="model-privacy">
      <ShieldCheck aria-hidden />
      <div>
        <strong>Zero data retention (ZDR) only</strong>
        <small>
          OpenRouter models exclude Safety Retention providers and stop if no ZDR provider is available.{" "}
          <a
            className="text-link"
            href="https://openrouter.ai/settings/privacy"
            target="_blank"
            rel="noreferrer"
          >
            OpenRouter logging settings
          </a>
        </small>
      </div>
    </div>
  );
}

function Configure({ close }: { close: () => void }) {
  const { ai, setAi } = useBook();
  const [model, setModel] = useState<Preferences>(() => preferences.strip().parse(ai ?? defaults));
  const [showKey, setShowKey] = useState(false);
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [failure, fail] = useState("");
  const [attempt, retry] = useState(0);
  const action = useAction();
  useEffect(() => {
    let active = true;
    void api<ModelCatalog>("ai/models").then(
      (list) => {
        if (active) setCatalog(list);
      },
      (error) => {
        if (active) fail(errorText(error));
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);
  const chosen = catalog?.ask.find((m) => m.id === model.ask);
  const unavailable = tasks.filter((task) => {
    if (!model[task] || !catalog) return false;
    if (task === "ask") return !chosen;
    const id = model[task];
    return id && !catalog.decisions.includes(id);
  });
  const blocked = action.busy || unavailable.length > 0 || (!catalog && tasks.some((task) => model[task]));
  const selected = model.ask ? (chosen ?? { id: model.ask, name: askName(ai ?? defaults) }) : null;
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (blocked) return;
    const form = e.currentTarget;
    void action.run(async () => {
      const key = formValue(new FormData(form), "key").trim() || undefined;
      const saved = await api<Settings>("ai", { intent: "save", key, models: model });
      form.reset();
      setAi(saved);
      close();
    });
  }
  const keyFields = (
    <>
      <Field label={ai ? "Replace API key (optional)" : "OpenRouter API key"}>
        <Input
          name="key"
          type="password"
          placeholder={ai ? "Leave blank to keep saved key" : "sk-or-…"}
          required={!ai}
          autoComplete="off"
          maxLength={230}
          spellCheck={false}
        />
      </Field>
      <div className="split">
        <small>Encrypted · Excluded from household backups</small>
        <a
          className="with-icon text-link text-sm"
          href="https://openrouter.ai/settings/keys"
          rel="noreferrer"
          target="_blank"
        >
          Create a key with a limit <ArrowUpRight />
        </a>
      </div>
    </>
  );
  return (
    <Modal title={ai ? "AI models" : "Connect OpenRouter"} close={close} wide>
      <form className="stack connection-form" autoComplete="off" onSubmit={submit}>
        <div className="stack connection-fields">
          <Privacy />
          {!ai && keyFields}
          <div className="models">
            <small>
              OpenRouter chooses an eligible provider. Both receive the details below when you run a feature.
            </small>
            {tasks.map((task) => (
              <div className="line" key={task}>
                <div className="grow">
                  <label htmlFor={"model-" + task}>{features[task]}</label>
                  <small className="block">{sharing[task]}</small>
                </div>
                {task === "ask" ? (
                  <Suspense
                    fallback={
                      <button type="button" className="model-trigger" disabled>
                        Loading models…
                      </button>
                    }
                  >
                    <AskModel
                      models={catalog?.ask ?? []}
                      current={selected}
                      disabled={action.busy || (!catalog && !failure)}
                      onChange={(ask) => setModel({ ...model, ask })}
                    />
                  </Suspense>
                ) : (
                  <select
                    id={"model-" + task}
                    value={model[task] ?? ""}
                    disabled={action.busy || (!catalog && !failure)}
                    onChange={(e) =>
                      setModel(preferences.parse({ ...model, [task]: e.target.value || null }))
                    }
                  >
                    <option value="">Off</option>
                    {decisionKeys
                      .filter((k) => k === model[task] || catalog?.decisions.includes(k))
                      .map((k) => (
                        <option key={k} value={k} disabled={!catalog?.decisions.includes(k)}>
                          {decisions[k].name}
                        </option>
                      ))}
                  </select>
                )}
              </div>
            ))}
          </div>
          {ai &&
            (showKey ? (
              keyFields
            ) : (
              <button
                type="button"
                className="with-icon text-link justify-self-start"
                onClick={() => setShowKey(true)}
              >
                <KeyRound />
                Replace API key
              </button>
            ))}
          <small>
            Calls use your OpenRouter credits. Usage logs exclude chat text. Banker saves your chats privately
            in History.
          </small>
        </div>
        <div className="stack">
          {failure ? (
            <div className="split">
              <ErrorNotice message={failure} />
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  fail("");
                  retry((n) => n + 1);
                }}
              >
                Retry
              </Button>
            </div>
          ) : !catalog ? (
            <Busy>Checking ZDR providers…</Busy>
          ) : (
            unavailable.length > 0 && (
              <ErrorNotice
                message={
                  "No eligible ZDR route for " +
                  unavailable.map((t) => features[t]).join(", ") +
                  ". Choose another model or turn it off."
                }
              />
            )
          )}
          {action.error}
          <div className="actions">
            <Button variant="outline" type="button" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={blocked}>
              {action.busy ? <Busy>Saving…</Busy> : ai ? "Save models" : "Verify & connect"}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

export function FirecrawlSettings() {
  const { firecrawl, setFirecrawl } = useBook();
  const [modal, open] = useState<"connect" | "remove">();
  const action = useAction();
  return (
    <section className="panel stack">
      <div className="split">
        <h2>Firecrawl</h2>
        <span className="status-badge" data-active={!!firecrawl}>
          {firecrawl === "standard" ? "Standard" : firecrawl ? "Enterprise ZDR" : "Off"}
        </span>
      </div>
      <p className="muted">
        Optional web search for OpenRouter reviews. Connected AI subscriptions (Claude, ChatGPT, AGY) can
        use their own web search directly without a Firecrawl key.
      </p>
      <Button variant="outline" onClick={() => open("connect")}>
        <KeyRound /> {firecrawl ? "Replace Firecrawl key" : "Add Firecrawl key"}
      </Button>
      {firecrawl && (
        <div className="split text-sm">
          <Link to={link({ category: "Uncategorised" })} className="with-icon text-link">
            Review uncategorised expenses <ChevronRight />
          </Link>
          <button className="text-link" onClick={() => open("remove")}>
            Remove Firecrawl key
          </button>
        </div>
      )}
      {modal === "connect" && <ConnectFirecrawl close={() => open(undefined)} />}
      {modal === "remove" && (
        <Modal title="Remove your Firecrawl key?" close={() => !action.busy && open(undefined)}>
          <p>
            This clears your saved searches and turns off web search. Applied suggestions and their sources
            stay in the book.
          </p>
          {action.error}
          <Button
            variant="destructive"
            disabled={action.busy}
            onClick={() =>
              action.run(async () => {
                await api("firecrawl", { intent: "remove" });
                setFirecrawl(null);
                open(undefined);
              })
            }
          >
            Remove key
          </Button>
        </Modal>
      )}
    </section>
  );
}

function ConnectFirecrawl({ close }: { close: () => void }) {
  const { firecrawl, setFirecrawl } = useBook();
  const [mode, select] = useState<SearchMode>(firecrawl ?? "standard");
  const [consent, allow] = useState(false);
  const action = useAction();
  const disabled = action.busy || (mode === "standard" && !consent);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const key = formValue(new FormData(event.currentTarget), "key").trim();
    void action.run(async () => {
      const saved = await api<SearchMode>("firecrawl", { intent: "connect", key, mode, consent });
      setFirecrawl(saved);
      close();
    });
  }
  return (
    <Modal title="Merchant web search" close={() => !action.busy && close()}>
      <form className="stack connection-form" autoComplete="off" onSubmit={submit}>
        <div className="stack connection-fields">
          <Field label="Firecrawl API key">
            <Input
              type="password"
              name="key"
              placeholder="fc-…"
              required
              autoComplete="off"
              spellCheck={false}
              maxLength={230}
              disabled={action.busy}
            />
          </Field>
          <div className="split">
            <small>Encrypted · Excluded from household backups</small>
            <a
              className="text-link text-sm"
              href="https://www.firecrawl.dev/app/api-keys"
              target="_blank"
              rel="noreferrer"
            >
              Get a key
            </a>
          </div>
          <Field label="Search privacy">
            <select
              value={mode}
              disabled={action.busy}
              onChange={(e) => {
                select(e.target.value === "zdr" ? "zdr" : "standard");
                allow(false);
              }}
            >
              <option value="standard">Standard</option>
              <option value="zdr">Enterprise ZDR only</option>
            </select>
          </Field>
          {mode === "standard" ? (
            <label className="check">
              <input
                type="checkbox"
                className="mt-0.5 self-start"
                checked={consent}
                onChange={(e) => allow(e.target.checked)}
                disabled={action.busy}
              />
              <span>
                I agree that Firecrawl and its search providers may receive and keep the merchant names,
                domains and locations I approve.
              </span>
            </label>
          ) : (
            <p className="muted">
              Requires a Firecrawl team with zero data retention enabled. Searches stop if ZDR is unavailable.
            </p>
          )}
          <small>
            Connecting only checks your key. Searches are encrypted for your login and cleared when you remove
            the key or switch privacy modes.
          </small>
        </div>
        <div className="stack">
          {action.error}
          <div className="actions">
            <Button variant="outline" type="button" disabled={action.busy} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={disabled}>
              {action.busy ? <Busy>Checking key…</Busy> : "Connect Firecrawl"}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

export function ConnectedAiSettings() {
  const { connections, mcpUrl, startMdUrl, loaded, error: connError, refresh } = useAiConnections();
  const [connectOpen, setConnectOpen] = useState(false);
  const [activity, setActivity] = useState<AgentActivityItem[]>();
  const [activityError, setActivityError] = useState("");
  const [showAllActivity, setShowAllActivity] = useState(false);
  const action = useAction();

  const loadActivity = useCallback(async () => {
    try {
      const items = await fetchAgentActivity();
      setActivity(items);
      setActivityError("");
    } catch (err) {
      setActivityError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
    void loadActivity();
    function handleResume() {
      if (!document.hidden) {
        void refresh();
        void loadActivity();
      }
    }
    window.addEventListener("focus", handleResume);
    document.addEventListener("visibilitychange", handleResume);
    return () => {
      window.removeEventListener("focus", handleResume);
      document.removeEventListener("visibilitychange", handleResume);
    };
  }, [refresh, loadActivity]);

  const visibleActivity = activity ? (showAllActivity ? activity : activity.slice(0, 8)) : [];

  return (
    <section className="panel stack" id="ai">
      <div className="split">
        <h2>Connected AI subscriptions</h2>
        <span className="status-badge" data-active={connections.length > 0}>
          {connections.length > 0
            ? `${connections.length} connected`
            : loaded
              ? "Zero API key"
              : "Checking…"}
        </span>
      </div>
      <p className="muted">
        Connect your existing Claude, ChatGPT, Antigravity (AGY), Meta Muse, Grok, Claude Code, or Codex
        subscription over OAuth 2.1 MCP — no OpenRouter API key required.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={() => setConnectOpen(true)}>
          <Plug />
          {connections.length > 0 ? "Connect AI client" : "Connect AI"}
        </Button>
        <CopyText label="Copy /mcp URL" value={mcpUrl} />
        <a
          href={startMdUrl}
          target="_blank"
          rel="noreferrer"
          className="with-icon text-link text-sm ml-auto"
        >
          START.md <ArrowUpRight />
        </a>
      </div>

      <ErrorNotice message={connError} />
      {action.error}

      {connections.length > 0 && (
        <div>
          {connections.map((conn) => {
            const provider = inferProvider(conn);
            return (
              <div className="line" key={conn.grantId}>
                <div className="grow">
                  <strong>{conn.clientName || providerLabel(provider)}</strong>
                  <small className="block">
                    {providerLabel(provider)}
                    {conn.createdAt ? " · Connected " + shortTime.format(conn.createdAt) : ""}
                    {conn.scope?.length ? " · " + conn.scope.join(", ") : ""}
                  </small>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={action.busy}
                  onClick={() =>
                    action.run(async () => {
                      await revokeAiConnection(conn.grantId);
                      await refresh();
                    })
                  }
                >
                  <Trash2 />
                  Revoke
                </Button>
              </div>
            );
          })}
        </div>
      )}

      <div className="stack gap-2 border-t pt-4">
        <div className="split">
          <h3>Agent activity</h3>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              void refresh();
              void loadActivity();
            }}
          >
            <RefreshCw />
            Refresh
          </Button>
        </div>
        <ErrorNotice message={activityError} />
        {!activity && !activityError && <Busy>Loading agent activity…</Busy>}
        {activity && activity.length === 0 && (
          <small>No external AI tool calls recorded yet. Reads and writes via MCP appear here.</small>
        )}
        {visibleActivity.length > 0 && (
          <div>
            {visibleActivity.map((item) => (
              <div className="line" key={item.id}>
                <div className="grow">
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="text-xs font-medium">{item.tool}</code>
                    <span className="rounded px-1.5 py-0.5 text-[11px] bg-muted text-muted-foreground">
                      {item.mutated ? "Write" : "Read"}
                    </span>
                    {item.clientName && <small>{item.clientName}</small>}
                  </div>
                  <small className="block">{item.summary || item.reason}</small>
                </div>
                <small className="shrink-0">{shortTime.format(item.createdAt)}</small>
              </div>
            ))}
          </div>
        )}
        {activity && activity.length > 8 && (
          <button
            type="button"
            className="text-link text-sm justify-self-start"
            onClick={() => setShowAllActivity((v) => !v)}
          >
            {showAllActivity ? "Show fewer" : `Show all ${activity.length} events`}
          </button>
        )}
      </div>

      <ConnectAiModal
        open={connectOpen}
        onClose={() => setConnectOpen(false)}
        onConnected={() => void loadActivity()}
      />
    </section>
  );
}

function OpenRouterSettings() {
  const { ai, setAi } = useBook();
  const [modal, open] = useState<"edit" | "remove">();
  const action = useAction();
  const active = ai ? tasks.filter((k) => ai[k]).length : 0;
  return (
    <section className="panel stack" id="openrouter">
      <div className="split">
        <h2>OpenRouter API Key (Optional)</h2>
        <span className="status-badge" data-active={!!active}>
          {ai ? active + " of " + tasks.length + " enabled" : "Off"}
        </span>
      </div>
      <Privacy />
      {ai ? (
        <div>
          {tasks.map((task) => (
            <div className="line" key={task}>
              <span className="grow">{features[task]}</span>
              <small className="configured-model">
                {task === "ask" ? askName(ai) : ai[task] ? decisions[ai[task]].name : "Off"}
              </small>
            </div>
          ))}
        </div>
      ) : (
        <p className="muted">
          Optional API-key fallback for in-app calls. Local views and connected AI subscriptions work without
          an OpenRouter key.
        </p>
      )}
      <Button variant="outline" onClick={() => open("edit")}>
        <KeyRound />
        {ai ? "Choose models" : "Add OpenRouter key"}
      </Button>
      <div className="split text-sm">
        <Link to="/usage" className="with-icon text-link">
          AI usage &amp; cost <ChevronRight />
        </Link>
        {ai && (
          <button className="text-link" onClick={() => open("remove")}>
            Remove key
          </button>
        )}
      </div>
      {modal === "edit" && <Configure close={() => open(undefined)} />}
      {modal === "remove" && (
        <Modal title="Remove your OpenRouter key?" close={() => open(undefined)}>
          <p>
            New AI calls will stop and cached category answers will be cleared. Your chats, usage history and
            applied changes will remain.
          </p>
          {action.error}
          <Button
            variant="destructive"
            disabled={action.busy}
            onClick={() =>
              action.run(async () => {
                await api("ai", { intent: "remove" });
                setAi(null);
                open(undefined);
              })
            }
          >
            Remove key
          </Button>
        </Modal>
      )}
    </section>
  );
}

export function AiSettings() {
  return (
    <>
      <ConnectedAiSettings />
      <OpenRouterSettings />
    </>
  );
}

function Stats({ calls }: { calls: Usage[] }) {
  const filter = [...new Set(calls.map((c) => c.feature))];
  const [feature, setFeature] = useState("");
  const [days, setDays] = useState("30");
  const [page, setPage] = useState(0);
  const [now] = useState(() => Date.now());
  const recent = calls.filter(
    (c) => (!feature || feature === c.feature) && (!days || now - c.time <= Number(days) * 86400000),
  );
  const total = recent.reduce((n, c) => n + (c.cost ?? 0), 0);
  const unknown = recent.filter((c) => c.cost === null).length;
  const estimated = recent.filter((c) => c.source === "estimated").length;
  const groups = Array.from(new Set(recent.map((c) => c.model)), (model) => {
    const items = recent.filter((c) => c.model === model);
    return {
      model,
      count: items.length,
      cost: items.every((c) => c.cost === null) ? null : items.reduce((n, c) => n + (c.cost ?? 0), 0),
    };
  }).sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0));
  const start = page * 25;
  return (
    <>
      <div className="split">
        <div className="usage-filters">
          <select
            aria-label="AI usage period"
            value={days}
            onChange={(e) => {
              setDays(e.target.value);
              setPage(0);
            }}
          >
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="">All time</option>
          </select>
          <select
            aria-label="AI feature"
            value={feature}
            onChange={(e) => {
              setFeature(e.target.value);
              setPage(0);
            }}
          >
            <option value="">All features</option>
            {filter.map((k) => (
              <option key={k} value={k}>
                {features[k]}
              </option>
            ))}
          </select>
        </div>
        <Link to="/settings#ai" className="with-icon text-link text-sm">
          Model settings <ChevronRight />
        </Link>
      </div>
      <section className="panel stack">
        <div className="usage-strip">
          <div>
            <small>{unknown ? "Known cost" : "Cost"} · USD</small>
            <strong>{unknown && unknown === recent.length ? "—" : usd(total)}</strong>
          </div>
          <div>
            <small>Requests</small>
            <strong>{count(new Set(recent.map((c) => c.run)).size)}</strong>
          </div>
          <div>
            <small>Model calls</small>
            <strong>{count(recent.length)}</strong>
          </div>
          <div>
            <small>Tokens</small>
            <strong>{count(recent.reduce((n, c) => n + c.input + c.output, 0))}</strong>
          </div>
        </div>
        {!!recent.length && (
          <div>
            {groups.map((g) => (
              <div className="usage-model" key={g.model}>
                <span>
                  {g.model}
                  <small className="block">
                    {g.count} {g.count === 1 ? "call" : "calls"}
                  </small>
                </span>
                <span className="track">
                  <i style={{ width: total ? ((g.cost ?? 0) / total) * 100 + "%" : 0 }} />
                </span>
                <span className="num">{g.cost === null ? "—" : usd(g.cost)}</span>
              </div>
            ))}
          </div>
        )}
        <small>
          {recent.length
            ? [
                "One question can use several calls.",
                estimated ? estimated + " estimated from token prices." : "",
                unknown ? unknown + " without a price." : "",
              ].join(" ")
            : "No calls in this period."}
        </small>
      </section>
      {!!recent.length && (
        <section className="panel stack">
          <div className="section-title">
            <h2>Calls</h2>
            <small>
              {start + 1}–{Math.min(start + 25, recent.length)} of {recent.length}
            </small>
          </div>
          <div>
            {recent.slice(start, start + 25).map((call) => (
              <details key={call.id} className="position usage-call">
                <summary>
                  <div className="grow">
                    <strong>{features[call.feature]}</strong>
                    <small className="block">
                      {shortTime.format(call.time)} · {call.model}
                    </small>
                  </div>
                  <span className="num">
                    {call.cost === null ? "—" : usd(call.cost)}
                    <small className="block" data-failed={call.status === "failed"}>
                      {call.status === "failed"
                        ? "Failed"
                        : call.source === "estimated"
                          ? "Estimate"
                          : call.source === "reported"
                            ? "Reported"
                            : "No price"}
                    </small>
                  </span>
                  <ChevronRight className="subicon" />
                </summary>
                <div className="split muted">
                  <span>
                    {count(call.input)} in · {count(call.output)} out
                  </span>
                  <span>
                    {(call.duration / 1000).toFixed(2)} s · Request {call.run.slice(0, 8)}
                  </span>
                </div>
              </details>
            ))}
          </div>
          {recent.length > 25 && (
            <div className="actions">
              <Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <Button
                variant="outline"
                disabled={start + 25 >= recent.length}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </div>
          )}
        </section>
      )}
    </>
  );
}

export function AiUsage() {
  const [calls, setCalls] = useState<Usage[]>();
  const [error, issue] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    async function list() {
      const all: Usage[] = [];
      while (active) {
        const before = all.at(-1)?.id;
        const batch = await api<Usage[]>("ai/usage" + (before ? "?before=" + before : ""));
        all.push(...batch);
        if (batch.length < 100) break;
      }
      if (active) setCalls(all);
    }
    void list().catch((e) => {
      if (active) issue(errorText(e));
    });
    return () => {
      active = false;
    };
  }, [version]);
  return (
    <div className="stack">
      <Toolbar title="AI usage & cost">
        <Button
          variant="outline"
          disabled={!calls && !error}
          onClick={() => {
            issue("");
            setCalls(undefined);
            setVersion((n) => n + 1);
          }}
        >
          <RefreshCw /> Refresh
        </Button>
      </Toolbar>
      <ErrorNotice message={error} />
      {calls ? <Stats calls={calls} /> : !error && <Busy>Reading your calls…</Busy>}
    </div>
  );
}
