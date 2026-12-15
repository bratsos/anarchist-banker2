import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { History, LockKeyhole, MessageSquare, Search, Trash2 } from "lucide-react";
import type { Chat, ChatSummary, Turn } from "../core/chat.ts";
import { periodName } from "../core/money.ts";
import { api, errorText } from "./api.ts";
import { useBook } from "./book.tsx";
import { Busy, Modal, useAction } from "./ui.tsx";

const readChat = (id: string) => api<Chat>("chats?id=" + encodeURIComponent(id));

// The shell keeps a chat open while the reader checks a source. Only its opaque ID
// survives reload in this tab. The server checks membership on every read and write.
export function useConversation() {
  const { user, ai } = useBook();
  const { pathname } = useLocation();
  const key = "banker.chat." + user.id;
  const [chat, select] = useState<Chat>();
  const [resume, restore] = useState(() => sessionStorage.getItem(key));
  const [problem, issue] = useState("");
  const [saving, setSaving] = useState(false);
  const [unsaved, retryIndex] = useState<number>();
  const active = useRef(false);
  const model = ai?.ask ?? null;
  const previous = useRef(model);

  const open = useCallback(
    (next?: Chat) => {
      select(next);
      restore(null);
      issue("");
      retryIndex(undefined);
      if (next) sessionStorage.setItem(key, next.id);
      else sessionStorage.removeItem(key);
    },
    [key],
  );

  useEffect(() => {
    if (!resume || pathname !== "/ask") return;
    let cancelled = false;
    readChat(resume).then(
      (data) => {
        if (!cancelled) {
          select(data);
          restore(null);
        }
      },
      (error) => {
        if (!cancelled) {
          issue(errorText(error));
          restore(null);
          sessionStorage.removeItem(key);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [resume, pathname, key]);

  useEffect(() => {
    if (previous.current === model || saving) return;
    previous.current = model;
    open();
  }, [model, saving, open]);

  async function save(turn: Turn, index = chat?.turns.length ?? 0) {
    if (active.current || resume) return;
    active.current = true;
    setSaving(true);
    issue("");
    retryIndex(undefined);
    const current = chat ?? { id: crypto.randomUUID(), revision: 0, turns: [] };
    const turns = [...current.turns];
    turns[index] = turn;
    const next = { ...current, turns };
    select(next);
    try {
      const { revision } = await api<{ revision: number }>("chats", {
        id: current.id,
        revision: current.revision,
        index,
        turn,
      });
      select({ ...next, revision });
      sessionStorage.setItem(key, current.id);
    } catch (error) {
      issue("Chat not saved. " + errorText(error));
      retryIndex(index);
    } finally {
      active.current = false;
      setSaving(false);
    }
  }
  const retry = chat && unsaved !== undefined ? () => save(chat.turns[unsaved], unsaved) : undefined;
  return { chat, open, save, saving, resuming: !!resume, problem, retry };
}

function stamp(updated: number) {
  const date = new Date(updated);
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? "Today, " + date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: date.getFullYear() === today.getFullYear() ? undefined : "numeric",
      });
}

type HistoryProps = {
  current?: string;
  disabled: boolean;
  select: (chat?: Chat) => void;
};

export function ChatHistory({ current, disabled, select }: HistoryProps) {
  const [visible, show] = useState(false);
  const [list, setList] = useState<ChatSummary[]>();
  const [query, search] = useState("");
  const [removing, confirm] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const action = useAction();
  const results = list?.filter((item) => item.title.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <>
      <button
        className="chat-history"
        title="Chat history"
        aria-label="Chat history"
        disabled={disabled}
        onClick={() => {
          show(true);
          confirm("");
          search("");
          setList(undefined);
          void action.run(async () => setList(await api<ChatSummary[]>("chats")));
        }}
      >
        <History />
        <span>History</span>
      </button>
      {visible && (
        <Modal title="Chat history" close={() => show(false)}>
          <div className="history-panel" ref={panel} aria-busy={action.busy}>
            {list && list.length > 0 && (
              <label className="history-search">
                <Search />
                <input
                  type="search"
                  value={query}
                  placeholder="Search chat titles"
                  aria-label="Search chats"
                  onChange={(e) => {
                    search(e.target.value);
                    confirm("");
                  }}
                />
              </label>
            )}
            {action.error}
            {!list && action.busy && <Busy>Loading chats…</Busy>}
            {results && !results.length && (
              <p className="muted">{list?.length ? "No matching chats" : "Your chats will appear here."}</p>
            )}
            <div className="history-list">
              {results?.map(({ id, title, updated, count, period }) => (
                <div key={id} className="history-item" aria-current={id === current ? "true" : undefined}>
                  {removing === id ? (
                    <>
                      <div className="grow">
                        <strong>Delete this chat?</strong>
                        <small>{title}</small>
                      </div>
                      <button disabled={action.busy} onClick={() => confirm("")}>
                        Cancel
                      </button>
                      <button
                        className="remove-chat"
                        disabled={action.busy}
                        onClick={() =>
                          action.run(async () => {
                            await api("chats", { remove: id });
                            setList((items) => items?.filter((item) => item.id !== id));
                            confirm("");
                            if (id === current) select();
                          })
                        }
                      >
                        Delete
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="history-open"
                        title={title}
                        disabled={action.busy}
                        onClick={() =>
                          action.run(async () => {
                            const next = await readChat(id);
                            if (!panel.current) return;
                            show(false);
                            select(next);
                          })
                        }
                      >
                        <MessageSquare />
                        <span>
                          <strong>{title}</strong>
                          <small>
                            {stamp(updated)}
                            <span className="history-count">
                              · {count} {count === 1 ? "question" : "questions"}
                            </span>
                            <span>
                              ·{" "}
                              {period.length === 4
                                ? "Year " + period
                                : periodName(period).slice(0, 3) + " " + period.slice(0, 4)}
                            </span>
                          </small>
                        </span>
                      </button>
                      <button
                        className="mini"
                        title="Delete chat"
                        aria-label={"Delete chat, " + title}
                        disabled={action.busy}
                        onClick={() => confirm(id)}
                      >
                        <Trash2 />
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
            <small className="with-icon">
              <LockKeyhole />
              Private to your account across devices. Charts keep their dates and use your latest records.
            </small>
          </div>
        </Modal>
      )}
    </>
  );
}
