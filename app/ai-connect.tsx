import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { Menu } from "@base-ui/react/menu";
import { Tabs } from "@base-ui/react/tabs";
import { ArrowUpRight, Check, ChevronDown, Copy, Eye, PencilLine, RefreshCw, Settings2 } from "lucide-react";
import { AiProviderLogo, ClaudeLogo, OpenRouterLogo } from "./ai-logos.tsx";
import { Button, buttonVariants } from "~/components/ui/button";
import { errorText, fetchAgentActivity, fetchAiConnections, revokeAiConnection } from "./api.ts";
import type { AgentActivityItem, AiConnection, AiConnectionsResponse, AiProvider } from "./api.ts";
import { Busy, ErrorNotice, Modal, useAction } from "./ui.tsx";

export type AiFlow = "ask" | "categories" | "columns" | "recurring";

export type BuildPromptOptions = {
  jobId?: string;
  question?: string;
  batchLimit?: number;
  remaining?: number;
};

// Ask carries the user's draft. Review prompts refer to jobs instead of embedding records.
export function buildPromptForFlow(flow: AiFlow, opts?: BuildPromptOptions): string {
  const idArg = opts?.jobId ? `, job_id="${opts.jobId}"` : "";
  switch (flow) {
    case "ask": {
      const q = opts?.question;
      if (q?.trim()) {
        return `Use Anarchist Banker: call household_brief first (fast overview), then show_view or transactions if needed to answer: "${q}"`;
      }
      return "Use Anarchist Banker: call household_brief first (fast overview), then show_view or transactions if needed to summarize spending, categories, budget pace, and net worth.";
    }
    case "columns":
      return `Use Anarchist Banker: call review_queue(kind="columns"${idArg}), determine delimiter, date format, and column mapping, then immediately call save_layout so I can return to Banker.`;
    case "categories": {
      const limit = Math.min(30, Math.max(5, opts?.batchLimit ?? 20));
      const sessionCap = limit * 2;
      return `Use Anarchist Banker: call review_queue(kind="categories"${idArg}, limit=${limit}). Web-search ONLY unfamiliar/cryptic merchants. Process up to 2 batches (${sessionCap} payees max), save each with apply_categories, then stop with the return link.`;
    }
    case "recurring":
      return `Use Anarchist Banker: call review_queue(kind="recurring"${idArg}), separate fixed bills and subscriptions (track) from variable spending decoys (ignore), then call save_recurring.`;
  }
}

type Client = AiProvider | "codex";
export type HandoffProvider = Client | "copy";

export function inferProvider(connection: AiConnection): Client {
  const hay = `${connection.clientName} ${connection.clientId}`.toLowerCase();
  if (hay.includes("codex")) return "codex";
  if (connection.provider && connection.provider !== "other") return connection.provider;
  if (hay.includes("claude")) return "claude";
  if (hay.includes("chatgpt") || hay.includes("openai")) return "chatgpt";
  if (hay.includes("antigravity") || hay.includes("agy") || hay.includes("gemini")) return "agy";
  if (hay.includes("muse")) return "muse";
  if (hay.includes("grok") || hay.includes("xai")) return "grok";
  return "other";
}

export function providerLabel(provider: HandoffProvider): string {
  switch (provider) {
    case "claude":
      return "Claude";
    case "chatgpt":
      return "ChatGPT";
    case "agy":
      return "Antigravity";
    case "muse":
      return "Meta Muse";
    case "grok":
      return "Grok";
    case "codex":
      return "Codex";
    case "copy":
      return "your AI";
    case "other":
      return "MCP client";
  }
}

// --- Shared lightweight store so multiple AiHandoffBar instances never spam /api/ai/connections ---

type ConnectionsStoreState = {
  connections: AiConnection[];
  mcpUrl: string;
  startMdUrl: string;
  loaded: boolean;
  error: string;
  fetchedAt: number;
};

const DEFAULT_ORIGIN = typeof location !== "undefined" ? location.origin : "";
const CACHE_TTL_MS = 15_000;

let storeState: ConnectionsStoreState = {
  connections: [],
  mcpUrl: DEFAULT_ORIGIN + "/mcp",
  startMdUrl: DEFAULT_ORIGIN + "/START.md",
  loaded: false,
  error: "",
  fetchedAt: 0,
};

let inflight: Promise<AiConnectionsResponse | null> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function refreshVisibleConnections() {
  if (!document.hidden) void refreshAiConnections(true);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener("focus", refreshVisibleConnections);
    document.addEventListener("visibilitychange", refreshVisibleConnections);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener("focus", refreshVisibleConnections);
      document.removeEventListener("visibilitychange", refreshVisibleConnections);
    }
  };
}

function getSnapshot() {
  return storeState;
}

export async function refreshAiConnections(force = false): Promise<AiConnectionsResponse | null> {
  if (!force && storeState.loaded && Date.now() - storeState.fetchedAt < CACHE_TTL_MS) {
    return {
      connections: storeState.connections,
      mcpUrl: storeState.mcpUrl,
      startMdUrl: storeState.startMdUrl,
    };
  }
  if (inflight) return inflight;
  inflight = fetchAiConnections()
    .then((data) => {
      storeState = {
        connections: data.connections,
        mcpUrl: data.mcpUrl || DEFAULT_ORIGIN + "/mcp",
        startMdUrl: data.startMdUrl || DEFAULT_ORIGIN + "/START.md",
        loaded: true,
        error: "",
        fetchedAt: Date.now(),
      };
      emit();
      return data;
    })
    .catch((err) => {
      storeState = {
        ...storeState,
        loaded: true,
        error: errorText(err),
        fetchedAt: Date.now(),
      };
      emit();
      return null;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

const forceRefreshAiConnections = () => refreshAiConnections(true);

export function useAiConnections() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => {
    void refreshAiConnections(false);
  }, []);
  return {
    ...snapshot,
    refresh: forceRefreshAiConnections,
  };
}

// --- Handoff URL helpers ---

export const webUrls = {
  claude: (prompt: string) => `https://claude.ai/new?q=${encodeURIComponent(prompt)}`,
  chatgpt: (prompt: string) => `https://chatgpt.com/?q=${encodeURIComponent(prompt)}`,
  muse: (prompt: string) => `https://muse.ai/?prompt=${encodeURIComponent(prompt)}`,
  grok: (prompt: string) => `https://grok.com/?q=${encodeURIComponent(prompt)}`,
};
export const webClients = Object.keys(webUrls) as (keyof typeof webUrls)[];

const shortDateTime = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

// --- ConnectAiModal ---

export type ConnectAiModalProps = {
  open: boolean;
  onClose: () => void;
  onConnected?: (connection: AiConnection) => void;
};

export function useCopy() {
  const [result, setResult] = useState<{ feedback: "copied" } | { feedback: "manual"; value: string }>();
  useEffect(() => {
    if (result?.feedback !== "copied") return;
    const timer = window.setTimeout(() => setResult(undefined), 2500);
    return () => window.clearTimeout(timer);
  }, [result]);
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setResult({ feedback: "copied" });
      return true;
    } catch {
      setResult({ feedback: "manual", value });
      return false;
    }
  }
  return {
    feedback: result?.feedback,
    manualText: result?.feedback === "manual" ? result.value : undefined,
    reset: () => setResult(undefined),
    copy,
  };
}

function CopyLine({ label, value, provider }: { label: string; value: string; provider?: Client }) {
  const { copy, feedback } = useCopy();
  return (
    <div className="ai-command">
      <span>
        {provider && <AiProviderLogo provider={provider} size={16} />}
        {label}
      </span>
      <div>
        <code tabIndex={0}>{value}</code>
        <Button
          size="sm"
          type="button"
          variant="ghost"
          aria-label={"Copy " + label}
          onClick={() => void copy(value)}
        >
          {feedback === "copied" ? <Check /> : <Copy />}
          <span aria-live="polite">{feedback === "copied" ? "Copied" : "Copy"}</span>
        </Button>
      </div>
      {feedback === "manual" && (
        <textarea
          aria-label={"Copy " + label + " manually"}
          readOnly
          value={value}
          onFocus={(e) => e.target.select()}
        />
      )}
    </div>
  );
}

export function ConnectedClients({
  connections,
  activity,
}: {
  connections: AiConnection[];
  activity?: AgentActivityItem[];
}) {
  const action = useAction();
  return (
    <div className="ai-clients">
      {connections.map((client) => {
        const provider = inferProvider(client);
        const name = client.clientName || providerLabel(provider);
        // Activity only identifies a client by name, so show grant time for ambiguous names.
        const last =
          connections.filter((c) => c.clientName === name).length === 1
            ? activity?.find((item) => item.clientName === name && item.createdAt >= client.createdAt)
            : undefined;
        return (
          <div key={client.grantId} className="line">
            <span className="icon-well">
              <AiProviderLogo provider={provider} size={20} />
            </span>
            <div className="grow">
              <strong>{name}</strong>{" "}
              <span className="status-badge" data-active="true">
                <span className="sr-only">Connected</span>
              </span>
              <small className="block">
                {last
                  ? "Last used " + shortDateTime.format(last.createdAt)
                  : "Connected " + shortDateTime.format(client.createdAt)}
                {client.scope?.length ? " · " + client.scope.join(", ") : ""}
              </small>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="quiet-remove"
              disabled={action.busy}
              aria-label={"Revoke " + name}
              onClick={() =>
                action.run(async () => {
                  await revokeAiConnection(client.grantId);
                  await refreshAiConnections(true);
                })
              }
            >
              Revoke
            </Button>
          </div>
        );
      })}
      {action.error}
    </div>
  );
}

export function AgentActivity({ items }: { items: AgentActivityItem[] }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="ai-log">
      {(expanded ? items : items.slice(0, 6)).map((item) => {
        const Icon = item.mutated ? PencilLine : Eye;
        const line = (
          <>
            <Icon aria-hidden />
            <span>
              <span className="sr-only">{item.mutated ? "Write" : "Read"}</span>
              <code>{item.tool}</code>
              {item.clientName && <small>{item.clientName}</small>}
            </span>
            <time dateTime={new Date(item.createdAt).toISOString()}>
              {shortDateTime.format(item.createdAt)}
            </time>
          </>
        );
        return item.summary || item.reason ? (
          <details key={item.id}>
            <summary>
              {line}
              <ChevronDown aria-hidden />
            </summary>
            <p>{item.summary}</p>
            {item.reason && item.reason !== item.summary && <p>{item.reason}</p>}
          </details>
        ) : (
          <div key={item.id}>{line}</div>
        );
      })}
      {items.length > 6 && (
        <button
          className="text-link"
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show fewer" : `Show all ${items.length} events`}
        </button>
      )}
    </div>
  );
}

export function ConnectAiModal({ open, onClose, onConnected }: ConnectAiModalProps) {
  const { connections, mcpUrl, startMdUrl, error: connError } = useAiConnections();
  const [activity, setActivity] = useState<AgentActivityItem[]>([]);
  const [activityLoaded, setActivityLoaded] = useState(false);
  const seenGrantsRef = useRef<Set<string> | null>(null);
  const onConnectedRef = useRef(onConnected);
  useEffect(() => {
    onConnectedRef.current = onConnected;
  }, [onConnected]);

  useEffect(() => {
    if (!open) {
      seenGrantsRef.current = null;
      return;
    }
    let active = true;

    async function poll() {
      const data = await refreshAiConnections(true);
      if (!active || !data) return;
      if (seenGrantsRef.current === null) {
        seenGrantsRef.current = new Set(data.connections.map((c) => c.grantId));
      } else {
        for (const conn of data.connections) {
          if (!seenGrantsRef.current.has(conn.grantId)) {
            seenGrantsRef.current.add(conn.grantId);
            onConnectedRef.current?.(conn);
          }
        }
      }
    }

    async function loadActivity() {
      try {
        const items = await fetchAgentActivity();
        if (active) {
          setActivity(items);
          setActivityLoaded(true);
        }
      } catch {
        if (active) setActivityLoaded(true);
      }
    }

    void poll();
    void loadActivity();

    const timer = window.setInterval(() => {
      if (!document.hidden) void poll();
    }, 2000);

    function handleFocus() {
      if (!document.hidden) {
        void poll();
        void loadActivity();
      }
    }

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleFocus);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleFocus);
    };
  }, [open]);

  if (!open) return null;

  const claudeConnected = connections.some((c) => inferProvider(c) === "claude");
  const chatgptConnected = connections.some((c) => inferProvider(c) === "chatgpt");
  const claudeAddUrl =
    "https://claude.ai/customize/connectors?modal=add-custom-connector" +
    "&connectorName=Anarchist+Banker" +
    `&connectorUrl=${encodeURIComponent(mcpUrl)}`;
  const startPrompt = `Set up Anarchist Banker from ${startMdUrl} and walk me through connecting it here.`;
  const claudeCodeCmd = `claude mcp add --transport http anarchist-banker ${mcpUrl}`;
  const codexCmd = `codex mcp add anarchist-banker --url ${mcpUrl}`;

  return (
    <Modal title="Connect your AI subscription" close={onClose} wide>
      <div className="stack ai-setup">
        <p className="muted">Choose a client and approve access to your household. No API key required.</p>
        <Tabs.Root defaultValue="claude">
          <Tabs.List className="ai-tabs" aria-label="AI client setup">
            <Tabs.Tab value="claude">
              <ClaudeLogo />
              Claude
            </Tabs.Tab>
            <Tabs.Tab value="chatgpt">
              <AiProviderLogo provider="chatgpt" />
              ChatGPT
            </Tabs.Tab>
            <Tabs.Tab value="cli">
              <AiProviderLogo provider="agy" />
              AGY / CLI
            </Tabs.Tab>
            <Tabs.Tab value="muse-grok">
              <AiProviderLogo provider="muse" />
              <AiProviderLogo provider="grok" />
              Muse &amp; Grok
            </Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="claude" className="ai-instructions">
            <ol className="connect-steps">
              <li data-done={claudeConnected}>
                <span>{claudeConnected ? <Check /> : 1}</span>
                <div>
                  <h3>Add to Claude</h3>
                  <p>
                    Confirm the prefilled connector details with <strong>Add</strong>.
                  </p>
                  <a
                    href={claudeAddUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-slot="button"
                    className={buttonVariants({ variant: claudeConnected ? "outline" : "default" })}
                  >
                    <ClaudeLogo tone={claudeConnected ? "brand" : "current"} />
                    Add to Claude <ArrowUpRight />
                  </a>
                </div>
              </li>
              <li data-done={claudeConnected}>
                <span>{claudeConnected ? <Check /> : 2}</span>
                <div>
                  <h3>Click Connect in Claude</h3>
                  <p>Find Anarchist Banker in your connectors, then approve access.</p>
                  <span className="status-badge" role="status" data-active={claudeConnected}>
                    {claudeConnected ? "Connected to Claude" : "Waiting for Claude"}
                  </span>
                </div>
              </li>
            </ol>
          </Tabs.Panel>
          <Tabs.Panel value="chatgpt" className="ai-instructions">
            <ol className="connect-steps">
              <li>
                <span>1</span>
                <div>
                  <h3>Create a connector in ChatGPT</h3>
                  <p>Open Settings → Connectors → Create. Enable Developer Mode under Advanced if needed.</p>
                </div>
              </li>
              <li data-done={chatgptConnected}>
                <span>{chatgptConnected ? <Check /> : 2}</span>
                <div>
                  <h3>Connect Anarchist Banker</h3>
                  <p>Paste the MCP URL below, choose OAuth, then click Connect and approve access.</p>
                  <span className="status-badge" role="status" data-active={chatgptConnected}>
                    {chatgptConnected ? "Connected to ChatGPT" : "Waiting for ChatGPT"}
                  </span>
                </div>
              </li>
            </ol>
            <CopyLine label="START.md setup prompt" value={startPrompt} />
          </Tabs.Panel>
          <Tabs.Panel value="cli" className="ai-instructions">
            <p>Paste the setup prompt into your agent or run a command in your terminal.</p>
            <CopyLine label="Antigravity (AGY) · setup prompt" value={startPrompt} provider="agy" />
            <CopyLine label="Claude Code" value={claudeCodeCmd} provider="claude" />
            <CopyLine label="Codex CLI" value={codexCmd} provider="codex" />
            <CopyLine label="START.md URL" value={startMdUrl} />
          </Tabs.Panel>
          <Tabs.Panel value="muse-grok" className="ai-instructions">
            <div>
              <h3 className="with-icon">
                <AiProviderLogo provider="muse" />
                Meta Muse
              </h3>
              <p>
                Add the MCP URL as a connector. If sign-in pauses, finish authorizing in{" "}
                <a className="text-link" href="https://muse.ai" target="_blank" rel="noopener noreferrer">
                  Muse on the web
                </a>
                .
              </p>
            </div>
            <div>
              <h3 className="with-icon">
                <AiProviderLogo provider="grok" />
                Grok
              </h3>
              <p>Use the MCP URL in Connectors or paste the setup prompt in a new chat.</p>
            </div>
            <CopyLine label="START.md setup prompt" value={startPrompt} />
          </Tabs.Panel>
        </Tabs.Root>
        <CopyLine label="MCP URL" value={mcpUrl} />
        <div className="split">
          <a href={startMdUrl} target="_blank" rel="noopener noreferrer" className="with-icon text-link">
            View START.md <ArrowUpRight />
          </a>
          <button className="with-icon muted" type="button" onClick={() => void refreshAiConnections(true)}>
            <RefreshCw /> Refresh
          </button>
        </div>
        <ErrorNotice message={connError} />
        {!!connections.length && (
          <section className="ai-section">
            <h3>Connected AI clients</h3>
            <ConnectedClients connections={connections} activity={activity} />
          </section>
        )}
        {activityLoaded && activity.length > 0 && (
          <details className="ai-section">
            <summary>Agent activity ({activity.length})</summary>
            <AgentActivity items={activity} />
          </details>
        )}
        <div className="actions">
          <Button type="button" variant={claudeConnected ? "default" : "outline"} onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
}

const verbs: Record<AiFlow, string> = {
  ask: "Ask",
  categories: "Categorize",
  columns: "Map columns",
  recurring: "Review bills",
};

export type AiHandoffBarProps = {
  flow: AiFlow;
  prompt: string;
  jobId?: string;
  onLaunched?: (provider: HandoffProvider) => void;
  onOpenConnect?: () => void;
  hasOpenRouter?: boolean;
  onRunOpenRouter?: () => void;
  openRouterLabel?: string;
  openRouterBusy?: boolean;
  showInlineRun?: boolean;
  compact?: boolean;
  emphasis?: "primary" | "secondary";
  primaryLabel?: string;
  waitingFor?: string;
  onCheck?: () => void;
  onCancel?: () => void;
  onRetry?: () => void;
  failed?: boolean;
};

export function AiHandoffBar({
  flow,
  prompt,
  jobId,
  onLaunched,
  onOpenConnect,
  hasOpenRouter,
  onRunOpenRouter,
  openRouterLabel,
  openRouterBusy,
  showInlineRun = true,
  compact,
  emphasis = "primary",
  primaryLabel,
  waitingFor,
  onCheck,
  onCancel,
  onRetry,
  failed,
}: AiHandoffBarProps) {
  const { connections, loaded } = useAiConnections();
  const { feedback, copy } = useCopy();
  const [connectOpen, setConnectOpen] = useState(false);
  const client = connections.length ? inferProvider(connections[0]) : undefined;
  const variant = emphasis === "primary" ? "default" : "outline";
  const size = compact ? "sm" : "default";
  // Never expose a queue link or copy action before its job has been created.
  const ready = flow === "ask" || !!jobId;
  const message = prompt.trim() || buildPromptForFlow(flow, { jobId });
  const run = hasOpenRouter && onRunOpenRouter;
  const routerLabel = run && openRouterLabel ? openRouterLabel : "Use OpenRouter API key";
  const setup = onOpenConnect ?? (() => setConnectOpen(true));
  const web = webClients.find((id) => id === client);

  async function copyPrompt(provider: Client) {
    if (await copy(message)) onLaunched?.(provider);
  }

  return (
    <div className="ai-handoff">
      {feedback === "copied" && (
        <span className="ai-confirm" role="status">
          <Check /> Copied
        </span>
      )}
      {waitingFor ? (
        <div className="ai-wait">
          <span role="status">
            Waiting for {waitingFor}… <small>Syncing every 2s</small>
          </span>
          <div>
            {onCheck && (
              <Button type="button" size="sm" variant="ghost" onClick={onCheck}>
                <RefreshCw /> Check now
              </Button>
            )}
            {flow === "columns" && onRetry && (
              <Button type="button" size="sm" variant="ghost" onClick={onRetry}>
                Retry
              </Button>
            )}
            {onCancel && (
              <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
                Cancel
              </Button>
            )}
          </div>
        </div>
      ) : (
        <>
          {!loaded ? (
            <Button type="button" variant={variant} size={size} disabled>
              <Busy>Checking connections…</Busy>
            </Button>
          ) : !client ? (
            <Button type="button" variant={variant} size={size} onClick={setup}>
              <span className="ai-marks">
                <ClaudeLogo size={15} />
                <AiProviderLogo provider="chatgpt" size={15} />
                <AiProviderLogo provider="agy" size={15} />
              </span>
              Connect AI
            </Button>
          ) : !ready ? (
            <Button
              type="button"
              variant={variant}
              size={size}
              disabled={!failed || !onRetry}
              onClick={onRetry}
            >
              {failed ? "Retry AI setup" : <Busy>Preparing…</Busy>}
            </Button>
          ) : web ? (
            <a
              data-slot="button"
              href={webUrls[web](message)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => onLaunched?.(web)}
              className={buttonVariants({ variant, size })}
            >
              <AiProviderLogo provider={web} tone={emphasis === "primary" ? "current" : "brand"} />
              {primaryLabel ?? verbs[flow]} in {providerLabel(web)} <ArrowUpRight />
            </a>
          ) : (
            <Button type="button" variant={variant} size={size} onClick={() => void copyPrompt(client)}>
              <AiProviderLogo provider={client} tone={emphasis === "primary" ? "current" : "brand"} />
              Copy for {providerLabel(client)} <Copy />
            </Button>
          )}

          {client ? (
            <Menu.Root modal={false}>
              <Menu.Trigger className="ai-trigger">
                Other AI <ChevronDown aria-hidden />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner className="ai-positioner" align="end" sideOffset={5} collisionPadding={10}>
                  <Menu.Popup className="ai-menu" aria-label="Other AI">
                    {ready && (
                      <>
                        {webClients.map((id) => (
                          <Menu.LinkItem
                            key={id}
                            href={webUrls[id](message)}
                            target="_blank"
                            rel="noopener noreferrer"
                            closeOnClick
                            onClick={() => onLaunched?.(id)}
                          >
                            <AiProviderLogo provider={id} />
                            {providerLabel(id)} <ArrowUpRight />
                          </Menu.LinkItem>
                        ))}
                        {(["agy", "codex"] as const).map((id) => (
                          <Menu.Item key={id} onClick={() => void copyPrompt(id)}>
                            <AiProviderLogo provider={id} />
                            {id === "agy" ? "Antigravity (AGY)" : "Codex"}
                            <small>Copy prompt</small>
                          </Menu.Item>
                        ))}
                        <Menu.Separator />
                      </>
                    )}
                    {run ? (
                      <Menu.Item disabled={openRouterBusy} onClick={run}>
                        <OpenRouterLogo />
                        {routerLabel}
                      </Menu.Item>
                    ) : (
                      <Menu.LinkItem render={<Link to="/settings#ai" />} closeOnClick>
                        <OpenRouterLogo />
                        {hasOpenRouter ? "OpenRouter settings" : routerLabel}
                      </Menu.LinkItem>
                    )}
                    <Menu.Item onClick={setup}>
                      <Settings2 />
                      Manage AI connections…
                    </Menu.Item>
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          ) : run && showInlineRun ? (
            <button type="button" className="ai-alternate" disabled={openRouterBusy} onClick={run}>
              {routerLabel}
            </button>
          ) : null}
          {loaded && !hasOpenRouter && (!client || flow === "ask") && (
            <Link className="ai-alternate" to="/settings#ai">
              or use OpenRouter API key
            </Link>
          )}
          {openRouterBusy && <Busy>Running…</Busy>}
          {failed && !client && onRetry && (
            <button type="button" className="text-link" onClick={onRetry}>
              Retry AI setup
            </button>
          )}
        </>
      )}
      {feedback === "manual" && (
        <textarea
          readOnly
          aria-label="Copy AI prompt manually"
          value={message}
          onFocus={(e) => e.target.select()}
        />
      )}
      {connectOpen && <ConnectAiModal open onClose={() => setConnectOpen(false)} />}
    </div>
  );
}
