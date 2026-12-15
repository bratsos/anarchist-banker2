import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Menu } from "@base-ui/react/menu";
import {
  ArrowUp,
  ArrowUpRight,
  ArrowRight,
  Check,
  CheckCheck,
  ChartNoAxesColumn,
  ChevronDown,
  ChevronRight,
  KeyRound,
  Landmark,
  Settings2,
  ShoppingBasket,
  Plus,
  ArrowLeft,
  Square,
} from "lucide-react";
import { Button, buttonVariants } from "~/components/ui/button";
import {
  buildPromptForFlow,
  ConnectAiModal,
  inferProvider,
  providerLabel,
  useAiConnections,
  useCopy,
  webClients,
  webUrls,
} from "./ai-connect.tsx";
import { AiProviderLogo } from "./ai-logos.tsx";
import {
  isMerchantTotal,
  localView,
  lookupPlan,
  viewSchema,
  presentView,
  recentWindow,
  readView,
  viewSummary,
} from "../core/views.ts";
import type { PresentedView, View } from "../core/views.ts";
import { chatTurn } from "../core/chat.ts";
import type { Chat } from "../core/chat.ts";
import { ChatHistory } from "./chats.tsx";
import type { useConversation } from "./chats.tsx";
import { reportCall, runTool } from "../core/assistant.ts";
import { askName, isVisual } from "../core/ai.ts";
import type { Evidence } from "../core/ai.ts";
import type { Result } from "../core/assistant.ts";
import { askAgent, errorText } from "./api.ts";
import { receipts } from "../core/ledger.ts";
import { EntryDetail } from "./entry.tsx";
import { RecentRows } from "./overview.tsx";
import { Positions } from "./wealth.tsx";
import { link, useBook, usePeriod } from "./book.tsx";
import { Busy, ErrorNotice } from "./ui.tsx";

import { AssistantIcon, Toolbar } from "./toolbar.tsx";
import "./ask.css";

const Answer = lazy(() => import("./answer.tsx"));
const GeneratedView = lazy(() => import("./views.tsx"));

function Source({ item }: { item: Evidence }) {
  const path = item.filter ? link(item.filter) : item.path;
  const label = (
    <>
      <span className="grow">
        {item.label}
        <small className="block">{item.summary || item.count + " matches"}</small>
      </span>
      {path && <ChevronRight />}
    </>
  );
  return path ? (
    <Link className="source" to={path}>
      {label}
    </Link>
  ) : (
    <div className="source">{label}</div>
  );
}

function ReportPreview({ result }: { result: Result }) {
  const { ledger } = useBook();
  const [selected, select] = useState("");
  const { filter, brokers } = result;
  if (brokers)
    return (
      <section className="portfolio-answer">
        <div className="split">
          <h2>
            Stocks & funds{" "}
            <small>
              {result.count} {result.count === 1 ? "position" : "positions"}
            </small>
          </h2>
          <Link className="with-icon text-link" to="/wealth">
            Net worth
            <ArrowUpRight />
          </Link>
        </div>
        {brokers.map((account) =>
          account.balance?.positions?.length ? (
            <Positions key={account.key} account={account} balance={account.balance} preview />
          ) : account.conflict || account.balance?.stocks ? (
            <p key={account.key} className="muted">
              {account.name} · {account.conflict ? "Conflicting statements" : "No holdings breakdown"}
            </p>
          ) : null,
        )}
      </section>
    );
  if (result.tool === "portfolio") return <p className="muted">{result.answer}</p>;
  if (!filter || (result.tool !== "transactions" && result.tool !== "transfers")) return null;
  const rows = receipts(ledger, filter);
  if (!rows.length) return null;
  const active = ledger.byId.get(selected);
  return (
    <div className="preview-rows">
      <div className="split">
        <small>{rows.length > 5 ? "Latest matches" : "Matching entries"}</small>
        <small>CHF</small>
      </div>
      <RecentRows rows={rows} inspect={(r) => select(r.id)} />
      {active && (
        <EntryDetail
          row={active}
          close={() => select("")}
          range={{ period: filter.period, from: filter.from, to: filter.to }}
        />
      )}
    </div>
  );
}

function ResultCard({ result }: { result: Result }) {
  if (result.brokers) return <ReportPreview result={result} />;
  const path = result.filter ? link(result.filter) : result.path;
  return (
    <div className="lookup-result">
      <strong>{result.answer}</strong>
      {result.details?.map((v, i) => (
        <p key={i} className="muted">
          {v}
        </p>
      ))}
      {result.tool !== "portfolio" && <ReportPreview result={result} />}
      {path && (
        <Link className="with-icon text-link" to={path}>
          {result.filter ? "See matching entries" : "Open details"}
          <ArrowRight />
        </Link>
      )}
    </div>
  );
}

const examples = [
  { icon: ShoppingBasket, text: "How much did I spend at supermarkets in the last 6 months?" },
  { icon: ChartNoAxesColumn, text: "Where did my money go?" },
  { icon: CheckCheck, text: "Did Revolut top-ups count twice?" },
  { icon: Landmark, text: "Which stocks do I own?" },
];

const clients = ["claude", "chatgpt", "agy", "codex", "muse", "grok"] as const;
type AskClient = (typeof clients)[number];
type AskMode = AskClient | "local" | "openrouter";

function shortName(client: AskClient) {
  return client === "agy" ? "AGY" : client === "muse" ? "Muse" : providerLabel(client);
}

function ModePicker({
  mode,
  select,
  connected,
  modelName,
  disabled,
}: {
  mode: AskMode;
  select: (mode: AskMode) => void;
  connected: AskClient[];
  modelName?: string;
  disabled: boolean;
}) {
  const [manage, setManage] = useState(false);
  const label = mode === "local" ? "Local only" : mode === "openrouter" ? modelName : shortName(mode);
  const title = mode === "openrouter" ? "OpenRouter · " + modelName : label;
  return (
    <>
      <Menu.Root modal={false}>
        <Menu.Trigger
          type="button"
          className="ask-mode"
          disabled={disabled}
          aria-label={"Choose where to ask, " + title}
          title={title}
        >
          {mode === "local" ? <AssistantIcon /> : <AiProviderLogo provider={mode} size={16} />}
          <span>{label}</span>
          <ChevronDown aria-hidden />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner
            className="ai-positioner ask-positioner"
            side="top"
            align="start"
            sideOffset={8}
            collisionPadding={10}
          >
            <Menu.Popup className="ai-menu ask-menu" aria-label="Where to ask">
              <Menu.RadioGroup value={mode} onValueChange={select}>
                {clients.map((client) => (
                  <Menu.RadioItem key={client} value={client} closeOnClick>
                    <AiProviderLogo provider={client} />
                    {client === "agy" ? "Antigravity (AGY)" : providerLabel(client)}
                    {connected.includes(client) && <small className="ask-connected">Connected</small>}
                    <Menu.RadioItemIndicator className="mode-check">
                      <Check />
                    </Menu.RadioItemIndicator>
                  </Menu.RadioItem>
                ))}
                <Menu.Separator />
                <Menu.RadioItem value="local" closeOnClick>
                  <AssistantIcon /> Local only
                  <Menu.RadioItemIndicator className="mode-check">
                    <Check />
                  </Menu.RadioItemIndicator>
                </Menu.RadioItem>
                {modelName && (
                  <Menu.RadioItem value="openrouter" closeOnClick>
                    <AiProviderLogo provider="openrouter" />
                    <span className="ask-model">
                      OpenRouter<small>{modelName}</small>
                    </span>
                    <Menu.RadioItemIndicator className="mode-check">
                      <Check />
                    </Menu.RadioItemIndicator>
                  </Menu.RadioItem>
                )}
              </Menu.RadioGroup>
              <Menu.Separator />
              <Menu.Item onClick={() => setManage(true)}>
                <Settings2 /> Manage AI connections…
              </Menu.Item>
              <Menu.LinkItem render={<Link to="/settings#ai" />} closeOnClick>
                <KeyRound /> OpenRouter API key…
              </Menu.LinkItem>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {manage && <ConnectAiModal open onClose={() => setManage(false)} />}
    </>
  );
}

function askPrompt(question: string) {
  return buildPromptForFlow("ask", { question });
}

export default function Ask({ conversation }: { conversation: ReturnType<typeof useConversation> }) {
  const context = useBook();
  const { connections } = useAiConnections();
  const connected = connections.map(inferProvider).filter((client) => client !== "other");
  const [selection, select] = useState<AskMode>();
  const modelName = context.ai?.ask ? askName(context.ai) || context.ai.ask : undefined;
  const defaultMode = modelName ? "openrouter" : (connected[0] ?? "local");
  const mode = selection === "openrouter" && !modelName ? defaultMode : (selection ?? defaultMode);
  const model = mode === "openrouter" ? context.ai?.ask : null;
  const web = webClients.find((client) => client === mode);
  const cli = mode === "agy" || mode === "codex" ? mode : undefined;
  const clipboard = useCopy();
  const { chat, save, resuming, saving, retry } = conversation;
  const history = chat?.turns ?? [];
  const { picker, period } = usePeriod(false, history.at(-1)?.period);
  const [params, setParams] = useSearchParams();
  const pin = params.get("view");
  const saved = context.saved?.find((s) => s.id === pin);
  const [expanded, focus] = useState<PresentedView>();
  const full = expanded || saved;
  const prior = history.findLast((t) => t.type === "answer" || t.plan.calls[0].tool !== "unknown");
  const previousView = full?.view || (prior?.type === "answer" && prior.views.at(-1)?.view) || undefined;
  function back() {
    if (pin) setParams({}, { replace: true });
    focus(undefined);
  }
  function switchChat(next?: Chat) {
    back();
    conversation.open(next);
    const last = next?.turns.at(-1);
    if (last && last.period !== period) setParams({ period: last.period }, { replace: true });
    issue("");
    write("");
    clipboard.reset();
    field.current?.focus();
  }
  function revise(item: PresentedView, view: View) {
    const sameDates = item.view.from === view.from && item.view.to === view.to;
    const changed = { view, requested: sameDates ? item.requested : undefined };
    if (full) focus(changed);
    const i = history.findIndex((t) => t.type === "answer" && t.views.includes(item));
    const turn = history[i];
    if (turn?.type === "answer") {
      void save({ ...turn, views: turn.views.map((v) => (v === item ? changed : v)) }, i);
    }
  }
  const [question, write] = useState("");
  const [error, issue] = useState("");
  const [pending, show] = useState<{ question: string; evidence: Evidence[] } | null>(null);
  const active = useRef<AbortController | null>(null);
  const conversationRef = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => () => active.current?.abort(), []);
  useLayoutEffect(() => {
    const area = field.current;
    if (area) {
      area.style.height = "auto";
      area.style.height = Math.min(Math.max(38, area.scrollHeight), 138) + "px";
    }
  }, [question]);
  const sending = !!pending;
  const locked = sending || saving || resuming || !!retry;
  function send(value: string) {
    if (sending || resuming) return;
    if (web) window.open(webUrls[web](askPrompt(value)), "_blank", "noopener,noreferrer");
    else if (cli) void clipboard.copy(askPrompt(value));
    else void ask(value);
  }
  useLayoutEffect(() => {
    const el = conversationRef.current;
    if (!el) return;
    if (full || (!history.length && !sending)) el.scrollTop = 0;
    else el.querySelector("article:last-of-type")?.scrollIntoView({ block: "start" });
  }, [chat?.id, history.length, sending, full]);
  async function ask(value: string, shortcut = false) {
    const text = value.trim();
    if (!text || active.current || locked) return;
    issue("");
    const view = localView(text, period, previousView);
    if (view && (!model || shortcut || isMerchantTotal(context.ledger, text, view))) {
      back();
      const item = presentView(context.ledger, view, recentWindow(text, period));
      void save({ type: "answer", question: text, period, views: [item], sources: [], model: model ?? null });
      write("");
      return;
    }
    if (!model) {
      back();
      const plan = lookupPlan(text, period, prior?.type === "lookup" ? prior.plan.calls[0] : undefined);
      void save({ type: "lookup", question: text, period, plan });
      write("");
      return;
    }
    const abort = new AbortController();
    active.current = abort;
    const evidence: Evidence[] = [];
    // Never send another model's conversation when reopening an old chat.
    const boundary = history.findLastIndex((t) => t.type !== "answer" || t.model !== model);
    const messages = history.slice(Math.max(boundary + 1, history.length - 3)).flatMap((t) => {
      if (t.type !== "answer") return [];
      const content = [
        t.text,
        ...t.views.map(({ view, requested }) => viewSummary(readView(context.ledger, view), view, requested)),
        ...t.sources.filter(isVisual).map((source) => source.summary),
      ]
        .filter(Boolean)
        .join("\n");
      return content
        ? [
            { role: "user", content: t.question },
            { role: "assistant", content: content.slice(0, 3000) },
          ]
        : [];
    });
    const origin = expanded ? history.find((t) => t.type === "answer" && t.views.includes(expanded)) : prior;
    const filters = saved || (origin?.type === "answer" && origin.model === model) ? previousView : undefined;
    back();
    show({ question: text, evidence });
    write("");
    try {
      const answer = await askAgent(
        { question: text, model, period, history: messages, previousView: filters },
        abort.signal,
        (item) => {
          if (abort.signal.aborted) return;
          if (
            (item.view !== undefined && !viewSchema.safeParse(item.view).success) ||
            (item.report !== undefined && !reportCall.safeParse(item.report).success)
          )
            throw new Error("Banker couldn’t verify this view. Please try again.");
          evidence.push(item);
          show({ question: text, evidence: [...evidence] });
        },
      );
      abort.signal.throwIfAborted();
      const result = chatTurn.safeParse({
        type: "answer",
        question: text,
        period,
        model,
        text: evidence.length && evidence.every(isVisual) ? undefined : answer,
        views: evidence.flatMap((e) => (e.view ? [{ view: e.view, requested: e.requested }] : [])),
        sources: evidence.filter((e) => !e.view),
      });
      if (!result.success) throw new Error("Banker couldn’t verify this answer. Please try again.");
      void save(result.data);
    } catch (e) {
      if (!abort.signal.aborted) issue(errorText(e));
      write(text);
    } finally {
      show(null);
      active.current = null;
    }
  }

  if (pin && !saved)
    return (
      <div className="stack">
        <Toolbar title="Saved view" />
        {context.saved ? (
          <div className="stack">
            <p>This view is unavailable for your account.</p>
            <Link className="with-icon text-link" to="/ask" replace>
              <ArrowLeft />
              Assistant
            </Link>
          </div>
        ) : (
          <Busy>Opening saved view…</Busy>
        )}
      </div>
    );

  const welcome = !full && !history.length && !pending && !resuming;
  const followUps = previousView && [
    previousView.institution || previousView.excludeInstitution
      ? "All accounts"
      : context.ledger.rows.some((r) => !r.ignored && /revolut/i.test(r.account))
        ? "Only Revolut"
        : !previousView.blocks.includes("Accounts") && "By account",
    previousView.blocks.includes("Table") && !previousView.blocks.includes("Trend")
      ? "As a chart"
      : "Show as a table",
    !previousView.versus &&
    previousView.subject &&
    !previousView.only &&
    previousView.measure === "spending" &&
    !/^dining$/i.test(previousView.subject)
      ? "Compare with dining"
      : !previousView.blocks.includes("Entries") && "Receipts",
  ];
  const loading = <Busy>Preparing view…</Busy>;
  return (
    <div className="stack assistant">
      <Toolbar title={full ? "View" : "Assistant"}>
        {full ? (
          <button className="back-to-chat" onClick={back}>
            <ArrowLeft />
            Assistant
          </button>
        ) : (
          picker
        )}
        <ChatHistory current={chat?.id} disabled={sending || saving || resuming} select={switchChat} />
        {!welcome && (
          <button
            className="new-chat"
            aria-label="New chat"
            disabled={sending || saving || resuming}
            onClick={() => switchChat()}
          >
            <Plus />
            <span>New chat</span>
          </button>
        )}
      </Toolbar>
      <div className="conversation" ref={conversationRef}>
        {resuming && !full ? (
          <Busy>Opening chat…</Busy>
        ) : welcome ? (
          <div className="ask-empty">
            <AssistantIcon />
            <h2>Explore your finances</h2>
            <div className="examples">
              {examples.map(({ icon: Icon, text }) => {
                const row = (
                  <>
                    <Icon />
                    <span>{text}</span>
                    <ArrowUpRight />
                  </>
                );
                return web ? (
                  <a
                    key={text}
                    href={webUrls[web](askPrompt(text))}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {row}
                  </a>
                ) : (
                  <button key={text} type="button" onClick={() => send(text)}>
                    {row}
                  </button>
                );
              })}
            </div>
          </div>
        ) : full ? (
          <Suspense fallback={loading}>
            <GeneratedView
              key={JSON.stringify(full)}
              {...full}
              disabled={locked}
              change={(view) => revise(full, view)}
              unpin={back}
            />
          </Suspense>
        ) : (
          history.map((turn, i) => {
            const sources = turn.type === "answer" ? turn.sources : [];
            return (
              <article key={chat?.id + "-" + i}>
                <div className="user-turn">{turn.question}</div>
                <div className="speaker">
                  <AssistantIcon />
                  Banker
                </div>
                {turn.type === "answer" && (
                  <>
                    {turn.text && (
                      <Suspense fallback={<Busy>Formatting answer…</Busy>}>
                        <Answer text={turn.text} />
                      </Suspense>
                    )}
                    {sources.map(
                      (item, j) =>
                        item.report && (
                          <ReportPreview key={j} result={runTool(item.report, context, turn.period)} />
                        ),
                    )}
                    {sources.some((item) => !isVisual(item)) && (
                      <details className="proof">
                        <summary>{sources.length === 1 ? "1 source" : sources.length + " sources"}</summary>
                        {sources.map((v, j) => (
                          <Source key={j} item={v} />
                        ))}
                      </details>
                    )}
                  </>
                )}
                {turn.type === "lookup" && (
                  <>
                    {turn.plan.calls.map((call, j) => (
                      <ResultCard key={j} result={runTool(call, context, turn.period)} />
                    ))}
                  </>
                )}
                {turn.type === "answer" &&
                  turn.views.map((item, j) => (
                    <Suspense key={j} fallback={loading}>
                      <GeneratedView
                        {...item}
                        disabled={locked}
                        expand={() => focus(item)}
                        change={(view) => revise(item, view)}
                      />
                    </Suspense>
                  ))}
              </article>
            );
          })
        )}
        {pending && (
          <article>
            <div className="user-turn">{pending.question}</div>
            <div className="speaker">
              <AssistantIcon />
              Banker
            </div>
            {pending.evidence.map((v, i) => (
              <Source key={i} item={v} />
            ))}
            <Busy>{pending.evidence.length ? "Checking the results…" : "Choosing a report…"}</Busy>
          </article>
        )}
      </div>
      <div className="ask-bottom">
        <ErrorNotice message={error} />
        {conversation.problem && (
          <div className="save-error">
            <ErrorNotice message={conversation.problem} />
            {retry && (
              <button type="button" className="text-link" onClick={retry}>
                Retry save
              </button>
            )}
          </div>
        )}
        {!pending && followUps && (
          <div className="follow-ups">
            {followUps.map(
              (v) =>
                v && (
                  <button key={v} disabled={locked} onClick={() => ask(v, true)}>
                    {v}
                  </button>
                ),
            )}
          </div>
        )}
        {cli && (
          <div className="ask-feedback" role="status">
            {clipboard.feedback === "copied" &&
              `Copied prompt for ${providerLabel(cli)} — paste into your session.`}
          </div>
        )}
        {cli && clipboard.manualText && (
          <label className="field ask-manual">
            Copy this prompt into {providerLabel(cli)}
            <textarea readOnly value={clipboard.manualText} onFocus={(e) => e.target.select()} />
          </label>
        )}
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            send(question);
          }}
        >
          <textarea
            aria-label="Question"
            value={question}
            ref={field}
            rows={1}
            maxLength={1200}
            readOnly={sending || resuming}
            placeholder={
              previousView
                ? "Ask a follow-up…"
                : web || cli || model
                  ? "Ask about your finances…"
                  : "Ask about your records…"
            }
            onChange={(e) => {
              write(e.target.value);
              if (clipboard.feedback) clipboard.reset();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(e.currentTarget.value);
              }
            }}
          />
          <div className="ask-actions">
            <ModePicker
              mode={mode}
              modelName={modelName}
              connected={connected}
              disabled={sending || resuming}
              select={(choice) => {
                select(choice);
                clipboard.reset();
                issue("");
              }}
            />
            {model && (
              <Link className="cost-link" to="/usage">
                AI usage
              </Link>
            )}
            {pending ? (
              <Button
                key="stop"
                className="ask-send"
                type="button"
                size="icon"
                aria-label="Stop"
                onClick={(e) => {
                  e.preventDefault();
                  active.current?.abort();
                }}
              >
                <Square />
              </Button>
            ) : web ? (
              <a
                data-slot="button"
                className={buttonVariants({ size: "sm", className: "ask-launch" })}
                href={webUrls[web](askPrompt(question))}
                target="_blank"
                rel="noopener noreferrer"
              >
                <AiProviderLogo provider={web} tone="current" />
                Open in {shortName(web)}
                <ArrowUpRight />
              </a>
            ) : cli ? (
              <Button type="submit" size="sm" className="ask-launch" disabled={resuming}>
                <AiProviderLogo provider={cli} tone="current" />
                {clipboard.feedback === "copied" ? (
                  <>
                    Copied <Check />
                  </>
                ) : (
                  "Copy for " + shortName(cli)
                )}
              </Button>
            ) : (
              <Button
                key="send"
                className="ask-send"
                type="submit"
                size="icon"
                aria-label="Send question"
                disabled={locked || !question.trim()}
              >
                <ArrowUp />
              </Button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
