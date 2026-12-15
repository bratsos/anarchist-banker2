import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router";
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  KeyRound,
  Link2,
  Plug,
  RefreshCw,
  Terminal,
  Trash2,
} from "lucide-react";
import { Button, buttonVariants } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import {
  errorText,
  fetchAgentActivity,
  fetchAiConnections,
  revokeAiConnection,
} from "./api.ts";
import type {
  AgentActivityItem,
  AiConnection,
  AiConnectionsResponse,
  AiProvider,
} from "./api.ts";
import { Busy, CopyText, ErrorNotice, Modal, useAction } from "./ui.tsx";

export type AiFlow = "ask" | "categories" | "columns" | "recurring";

export type BuildPromptOptions = {
  jobId?: string;
  question?: string;
  batchLimit?: number;
  remaining?: number;
};

/**
 * Builds a short (<320 char), zero-PII handoff prompt for any external AI client
 * connected to Anarchist Banker via MCP.
 */
export function buildPromptForFlow(flow: AiFlow, opts?: BuildPromptOptions): string {
  const idArg = opts?.jobId ? `, job_id="${opts.jobId}"` : "";
  switch (flow) {
    case "ask": {
      const q = opts?.question?.trim();
      if (q) {
        const clipped = q.length > 165 ? q.slice(0, 162).trimEnd() + "…" : q;
        return `Use Anarchist Banker: call household_brief first (fast overview), then show_view or transactions if needed to answer: "${clipped}"`;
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

export function inferProvider(connection: AiConnection): AiProvider {
  if (connection.provider) return connection.provider;
  const hay = `${connection.clientName} ${connection.clientId}`.toLowerCase();
  if (hay.includes("claude")) return "claude";
  if (hay.includes("chatgpt") || hay.includes("openai") || hay.includes("codex")) return "chatgpt";
  if (hay.includes("antigravity") || hay.includes("agy") || hay.includes("gemini")) return "agy";
  if (hay.includes("muse")) return "muse";
  if (hay.includes("grok") || hay.includes("xai")) return "grok";
  return "other";
}

export function providerLabel(provider: AiProvider): string {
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

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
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

type WebProvider = "claude" | "chatgpt" | "muse" | "grok";

const WEB_PROVIDERS: {
  id: WebProvider;
  name: string;
  shortName: string;
  url: (prompt: string) => string;
}[] = [
  {
    id: "claude",
    name: "Open in Claude",
    shortName: "Claude",
    url: (prompt) => `https://claude.ai/new?q=${encodeURIComponent(prompt)}`,
  },
  {
    id: "chatgpt",
    name: "Open in ChatGPT",
    shortName: "ChatGPT",
    url: (prompt) => `https://chatgpt.com/?q=${encodeURIComponent(prompt)}`,
  },
  {
    id: "muse",
    name: "Open in Muse",
    shortName: "Muse",
    url: (prompt) => `https://muse.ai/?prompt=${encodeURIComponent(prompt)}`,
  },
  {
    id: "grok",
    name: "Open in Grok",
    shortName: "Grok",
    url: (prompt) => `https://grok.com/?q=${encodeURIComponent(prompt)}`,
  },
];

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

type SetupTab = "claude" | "chatgpt" | "cli" | "muse-grok";

export function ConnectAiModal({ open, onClose, onConnected }: ConnectAiModalProps) {
  const { connections, mcpUrl, startMdUrl, error: connError } = useAiConnections();
  const [tab, setTab] = useState<SetupTab>("claude");
  const [activity, setActivity] = useState<AgentActivityItem[]>([]);
  const [activityLoaded, setActivityLoaded] = useState(false);
  const action = useAction();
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
      <div className="stack">
        <p className="muted">
          Use Claude, ChatGPT, Antigravity (AGY), Meta Muse, Grok, Claude Code, or Codex directly with your
          household data via OAuth 2.1 MCP — no OpenRouter API key needed.
        </p>

        <div className="segmented flex-wrap" role="tablist" aria-label="AI client setup">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "claude"}
            aria-pressed={tab === "claude"}
            onClick={() => setTab("claude")}
          >
            Claude
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "chatgpt"}
            aria-pressed={tab === "chatgpt"}
            onClick={() => setTab("chatgpt")}
          >
            ChatGPT
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "cli"}
            aria-pressed={tab === "cli"}
            onClick={() => setTab("cli")}
          >
            AGY / CLI
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "muse-grok"}
            aria-pressed={tab === "muse-grok"}
            onClick={() => setTab("muse-grok")}
          >
            Muse &amp; Grok
          </button>
        </div>

        {tab === "claude" && (
          <div className="inset stack">
            <div className="stack gap-2">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 inline-grid size-5 shrink-0 place-items-center rounded-full bg-background border text-xs font-semibold">
                  1
                </span>
                <div className="stack gap-2 grow">
                  <div>
                    <strong>Add Anarchist Banker to Claude</strong>
                    <small className="block">
                      Opens Claude’s Custom Connector dialog with your MCP URL pre-filled, then click{" "}
                      <strong>Add</strong>.
                    </small>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={claudeAddUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={buttonVariants({ size: "sm" })}
                    >
                      Add to Claude
                      <ArrowUpRight />
                    </a>
                    <CopyText value={mcpUrl} label="Copy /mcp URL" />
                  </div>
                </div>
              </div>

              <div className="border-t pt-3 flex items-start gap-2.5">
                <span className="mt-0.5 inline-grid size-5 shrink-0 place-items-center rounded-full bg-background border text-xs font-semibold">
                  2
                </span>
                <div className="stack gap-1.5 grow">
                  <div>
                    <strong>Click Connect in Claude’s connector list</strong>
                    <small className="block">
                      Claude adds custom connectors in two steps — click <strong>Connect</strong> beside{" "}
                      <strong>Anarchist Banker</strong> and approve access.
                    </small>
                  </div>
                  <div className="pt-1">
                    {claudeConnected ? (
                      <span className="with-icon text-sm" style={{ color: "var(--positive)" }}>
                        <CheckCircle2 />
                        Connected to Claude
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        <Busy>Waiting for Claude connection…</Busy>
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === "chatgpt" && (
          <div className="inset stack">
            <div>
              <strong>ChatGPT (Plus, Pro, or Team)</strong>
              <small className="block mt-1">
                Connect via ChatGPT’s built-in MCP Connectors (Developer Mode).
              </small>
            </div>
            <ol className="list-decimal pl-5 space-y-1.5 text-sm">
              <li>
                Open ChatGPT → <strong>Settings → Connectors</strong> (enable{" "}
                <strong>Developer Mode</strong> under Advanced if needed) → <strong>Create</strong>.
              </li>
              <li>
                Name it <strong>Anarchist Banker</strong>, paste the MCP URL below, and choose{" "}
                <strong>OAuth</strong> authentication.
              </li>
              <li>Click Connect and approve access in Anarchist Banker.</li>
            </ol>
            <div className="flex flex-wrap items-center gap-2">
              <CopyText value={mcpUrl} label="Copy /mcp URL" />
              <CopyText value={startPrompt} label="Copy START.md setup prompt" />
            </div>
            <div className="pt-1">
              {chatgptConnected ? (
                <span className="with-icon text-sm" style={{ color: "var(--positive)" }}>
                  <CheckCircle2 />
                  Connected to ChatGPT
                </span>
              ) : (
                <span className="text-xs text-muted-foreground">
                  <Busy>Waiting for ChatGPT connection…</Busy>
                </span>
              )}
            </div>
          </div>
        )}

        {tab === "cli" && (
          <div className="inset stack">
            <div>
              <strong>Antigravity (AGY), Claude Code &amp; Codex</strong>
              <small className="block mt-1">
                Paste the self-bootstrapping <code>START.md</code> prompt into any agent, or register the
                remote MCP endpoint directly.
              </small>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <CopyText value={startPrompt} label="Copy START.md setup prompt" />
              <CopyText value={mcpUrl} label="Copy /mcp URL" />
            </div>
            <div className="stack gap-2 pt-1 text-xs">
              <div>
                <small className="block mb-1 font-medium text-foreground">Claude Code</small>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-background border px-2 py-1 break-all grow">{claudeCodeCmd}</code>
                  <CopyText value={claudeCodeCmd} label="Copy" />
                </div>
              </div>
              <div>
                <small className="block mb-1 font-medium text-foreground">Codex CLI</small>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-background border px-2 py-1 break-all grow">{codexCmd}</code>
                  <CopyText value={codexCmd} label="Copy" />
                </div>
              </div>
              <div>
                <small className="block font-medium text-foreground">Antigravity (AGY)</small>
                <small className="block">
                  Paste the <code>START.md</code> setup prompt above into AGY, or add <code>{mcpUrl}</code> as
                  a Streamable HTTP MCP server.
                </small>
              </div>
            </div>
          </div>
        )}

        {tab === "muse-grok" && (
          <div className="inset stack">
            <div className="stack gap-2">
              <div>
                <strong>Meta Muse</strong>
                <small className="block mt-0.5">
                  Add <code>{mcpUrl}</code> as an MCP connector or paste the <code>START.md</code> setup prompt.
                </small>
              </div>
              <p className="note text-xs">
                <strong>Muse web note:</strong> If Meta Muse CLI or desktop pauses on OAuth login, complete the
                connector sign-in once in your browser on{" "}
                <a href="https://muse.ai" target="_blank" rel="noreferrer" className="text-link">
                  muse.ai
                </a>{" "}
                first — Muse will then reuse the authorized connection everywhere.
              </p>
            </div>
            <div className="border-t pt-3">
              <strong>Grok</strong>
              <small className="block mt-0.5">
                Add <code>{mcpUrl}</code> in Grok’s MCP connectors or paste the <code>START.md</code> setup
                prompt in a new Grok chat.
              </small>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <CopyText value={startPrompt} label="Copy START.md setup prompt" />
              <CopyText value={mcpUrl} label="Copy /mcp URL" />
            </div>
          </div>
        )}

        <div className="rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="min-w-0">
            <small className="block">MCP endpoint</small>
            <code className="break-all text-foreground">{mcpUrl}</code>
          </div>
          <a href={startMdUrl} target="_blank" rel="noreferrer" className="with-icon text-link text-xs">
            View START.md
            <ArrowUpRight className="size-3.5" />
          </a>
        </div>

        <ErrorNotice message={connError} />
        {action.error}

        <div className="stack gap-2">
          <div className="split">
            <h3>Connected AI clients</h3>
            <span className="status-badge" data-active={connections.length > 0}>
              {connections.length > 0 ? `${connections.length} active` : "None connected"}
            </span>
          </div>
          {connections.length > 0 ? (
            <div className="border-t">
              {connections.map((conn) => {
                const provider = inferProvider(conn);
                return (
                  <div key={conn.grantId} className="line">
                    <div className="grow">
                      <strong>{conn.clientName || providerLabel(provider)}</strong>
                      <small className="block">
                        {providerLabel(provider)}
                        {conn.createdAt ? " · Connected " + shortDateTime.format(conn.createdAt) : ""}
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
                          await refreshAiConnections(true);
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
          ) : (
            <small>No AI clients have been authorized yet. Complete Step 2 above to connect.</small>
          )}
        </div>

        {activityLoaded && activity.length > 0 && (
          <details className="border-t pt-3">
            <summary>Recent agent activity ({activity.length})</summary>
            <div className="mt-2 max-h-48 overflow-y-auto">
              {activity.slice(0, 10).map((item) => (
                <div key={item.id} className="line py-2">
                  <div className="grow">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="text-xs font-medium">{item.tool}</code>
                      {item.mutated && (
                        <span className="rounded px-1.5 py-0.5 text-[11px] bg-muted text-foreground">
                          Write
                        </span>
                      )}
                      {item.clientName && <small>{item.clientName}</small>}
                    </div>
                    <small className="block">{item.summary || item.reason}</small>
                  </div>
                  <small className="shrink-0">{shortDateTime.format(item.createdAt)}</small>
                </div>
              ))}
            </div>
          </details>
        )}

        <div className="actions">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void refreshAiConnections(true)}
          >
            <RefreshCw />
            Refresh
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// --- AiHandoffBar ---

export type AiHandoffBarProps = {
  flow: AiFlow;
  prompt: string;
  jobId?: string;
  onLaunched?: (provider: AiProvider | "copy") => void;
  onOpenConnect?: () => void;
  hasOpenRouter?: boolean;
  onRunOpenRouter?: () => void;
  openRouterLabel?: string;
  openRouterBusy?: boolean;
  compact?: boolean;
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
  compact = false,
}: AiHandoffBarProps) {
  const { connections } = useAiConnections();
  const [copied, setCopied] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    };
  }, []);

  const effectivePrompt = prompt.trim() || buildPromptForFlow(flow, { jobId });
  const connectedProviders = new Set<AiProvider>(connections.map((c) => inferProvider(c)));
  const connectedWeb = WEB_PROVIDERS.filter((p) => connectedProviders.has(p.id));
  const otherWeb = WEB_PROVIDERS.filter((p) => !connectedProviders.has(p.id));
  const hasConnected = connections.length > 0;

  function openConnect() {
    if (onOpenConnect) onOpenConnect();
    else setConnectOpen(true);
  }

  function handleCopy() {
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(effectivePrompt).then(
        () => {
          setCopied(true);
          if (copyTimer.current) window.clearTimeout(copyTimer.current);
          copyTimer.current = window.setTimeout(() => setCopied(false), 2500);
        },
        () => undefined,
      );
    }
    onLaunched?.(connectedProviders.has("agy") ? "agy" : "copy");
  }

  const primaryWeb = connectedWeb.length > 0 ? connectedWeb : WEB_PROVIDERS.slice(0, 2);
  const secondaryWeb = connectedWeb.length > 0 ? otherWeb : WEB_PROVIDERS.slice(2);

  return (
    <div
      className={cn(
        compact
          ? "flex flex-wrap items-center gap-2"
          : "rounded-lg border bg-background/70 p-3 stack gap-2.5",
      )}
    >
      {!compact && (
        <div className="split">
          <span className="with-icon text-xs text-muted-foreground">
            <Plug className="size-3.5" />
            {hasConnected ? (
              <>
                Connected:{" "}
                <strong className="text-foreground">
                  {[...connectedProviders].map(providerLabel).join(", ")}
                </strong>
              </>
            ) : (
              "Use your existing AI subscription (no API key)"
            )}
          </span>
          <button type="button" className="text-link text-xs" onClick={openConnect}>
            {hasConnected ? "Manage AI" : "Connect AI"}
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {!hasConnected && (
          <Button type="button" size="sm" onClick={openConnect}>
            <Link2 />
            Connect Claude / ChatGPT / AGY
          </Button>
        )}

        {primaryWeb.map((provider, index) => (
          <a
            key={provider.id}
            href={provider.url(effectivePrompt)}
            target="_blank"
            rel="noreferrer"
            onClick={() => onLaunched?.(provider.id)}
            className={buttonVariants({
              variant: hasConnected && index === 0 ? "default" : "outline",
              size: "sm",
            })}
          >
            {compact ? provider.shortName : provider.name}
            <ArrowUpRight />
          </a>
        ))}

        <Button type="button" variant="outline" size="sm" onClick={handleCopy}>
          {copied ? <Check /> : <Terminal />}
          {copied ? "Copied prompt" : compact ? "Copy for AGY / Codex" : "Copy for AGY / Codex"}
        </Button>

        {(showMore || !compact) &&
          secondaryWeb.map((provider) => (
            <a
              key={provider.id}
              href={provider.url(effectivePrompt)}
              target="_blank"
              rel="noreferrer"
              onClick={() => onLaunched?.(provider.id)}
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              {provider.shortName}
              <ArrowUpRight />
            </a>
          ))}

        {compact && secondaryWeb.length > 0 && !showMore && (
          <Button type="button" variant="ghost" size="sm" onClick={() => setShowMore(true)}>
            More AIs
          </Button>
        )}

        {compact && hasConnected && (
          <Button type="button" variant="ghost" size="sm" onClick={openConnect}>
            <Plug />
            Connect
          </Button>
        )}

        {hasOpenRouter && onRunOpenRouter && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={openRouterBusy}
            onClick={onRunOpenRouter}
          >
            {openRouterBusy ? (
              <Busy>{openRouterLabel || "Running…"}</Busy>
            ) : (
              <>
                <KeyRound />
                {openRouterLabel || "Use OpenRouter key"}
              </>
            )}
          </Button>
        )}

        {!hasOpenRouter && !compact && (
          <Link to="/settings#ai" className="text-link text-xs ml-auto">
            Or use OpenRouter API key
          </Link>
        )}
      </div>

      {!onOpenConnect && (
        <ConnectAiModal open={connectOpen} onClose={() => setConnectOpen(false)} />
      )}
    </div>
  );
}
