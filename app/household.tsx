import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { HashRouter, Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router";
import {
  ArrowRightLeft,
  Bookmark,
  ChartNoAxesCombined,
  ChevronDown,
  ChevronsUpDown,
  Ellipsis,
  Files,
  FileUp,
  Gauge,
  List,
  Moon,
  Repeat,
  Settings,
  SquareChartGantt,
  Sun,
} from "lucide-react";
import { accountName } from "../core/model.ts";
import { rangeName, viewName } from "../core/views.ts";
import type { User, Session } from "./api.ts";
import { BookProvider, link, useBook } from "./book.tsx";
import { Brand, Modal } from "./ui.tsx";
import { AssistantIcon, SearchLink, Sidebar, setAppearance, useAppearance } from "./toolbar.tsx";
import { Mark } from "./marks.tsx";
import Overview, { Transfers } from "./overview.tsx";
import Wealth from "./wealth.tsx";
import { useConversation } from "./chats.tsx";

const Transactions = lazy(() => import("./activity.tsx"));
const Imports = lazy(() => import("./imports.tsx"));
const SettingsPage = lazy(() => import("./settings.tsx"));
const Planning = lazy(() => import("./plan.tsx"));
const Ask = lazy(() => import("./ask.tsx"));
const AiUsage = lazy(async () => ({ default: (await import("./ai.tsx")).AiUsage }));

const pages = [
  { to: "/", name: "Overview", icon: SquareChartGantt, tab: true },
  { to: "/activity", name: "Transactions", icon: List, tab: true },
  { to: "/transfers", name: "Transfers", icon: ArrowRightLeft },
  { to: "/plan", name: "Plan", icon: Repeat, tab: true },
  { to: "/wealth", name: "Net worth", icon: ChartNoAxesCombined },
  { to: "/ask", name: "Assistant", icon: AssistantIcon, tab: true },
  { to: "/files", name: "Statements", icon: Files, records: true },
  { to: "/usage", name: "AI usage", icon: Gauge, records: true },
  { to: "/settings", name: "Settings", icon: Settings },
];

// Run after the destination page has mounted, including a first visit to a lazy route.
function RouteFocus({ selection }: { selection: string | null | false }) {
  const { pathname, hash } = useLocation();
  useLayoutEffect(() => {
    const target = hash && document.getElementById(hash.slice(1));
    if (target && pathname !== "/settings") {
      target.scrollIntoView({ block: "center" });
      if (hash === "#search" || hash === "#import") target.focus();
    } else document.querySelector(".workspace")?.scrollTo(0, 0);
  }, [pathname, hash, selection]);
  return null;
}

function Frame() {
  const { book, ledger, user, ai, saved = [] } = useBook();
  const conversation = useConversation();
  const [importScope] = useState(() => new AbortController());
  useEffect(() => () => importScope.abort(), [importScope]);
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const [visible, show] = useState(true);
  const { day } = useAppearance();
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const date = params.get("period")?.slice(0, 7);
  const period = date && /^\d{4}(-(0[1-9]|1[0-2]))?$/.test(date) ? date : undefined;
  const pageLink = (to: string) =>
    period && ["/", "/activity", "/transfers", "/ask", "/plan"].includes(to) ? to + "?period=" + period : to;
  const activeAccount = pathname === "/activity" && params.get("account");
  const activePin = pathname === "/ask" && params.get("view");
  const accounts = Array.from(
    new Set([
      ...ledger.rows.filter((r) => !r.ignored).map((r) => r.account),
      ...book.documents.filter((d) => !d.statement.entries.length).map((d) => accountName(d.statement)),
    ]),
  ).sort();
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "k" &&
        !document.querySelector('[role="dialog"]')
      ) {
        e.preventDefault();
        if (pathname === "/ask" && !activePin)
          document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
        else void navigate(period ? "/ask?period=" + period : "/ask");
      }
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [navigate, pathname, activePin, period]);
  const available = pages.filter((p) => p.to !== "/usage" || ai);
  const item = ({ to, name, icon: Icon }: (typeof pages)[number]) => (
    <NavLink
      key={to}
      className={({ isActive }) => (isActive && !activeAccount && !activePin ? "current" : "")}
      to={pageLink(to)}
      onClick={() => setMenu(false)}
    >
      <Icon aria-hidden />
      {name}
    </NavLink>
  );
  const pins = saved.length > 0 && (
    <details open className="rail-group">
      <summary>
        Saved views
        <ChevronDown />
      </summary>
      {saved.map(({ id, view }) => (
        <Link
          key={id}
          title={viewName(view) + " · " + rangeName(view)}
          aria-label={viewName(view)}
          className={activePin === id ? "current" : ""}
          to={"/ask?view=" + id}
          onClick={() => setMenu(false)}
        >
          <Bookmark />
          <span>
            {viewName(view)}
            <small>{rangeName(view)}</small>
          </span>
        </Link>
      ))}
    </details>
  );
  const accountLinks = accounts.length > 0 && (
    <details open className="rail-group">
      <summary>
        Accounts
        <ChevronDown />
      </summary>
      {accounts.map((account) => (
        <Link
          key={account}
          title={account}
          className={activeAccount === account ? "current" : ""}
          to={link({ account, period })}
          onClick={() => setMenu(false)}
        >
          <Mark size={16} name={account} category="Account" />
          <span>{account}</span>
        </Link>
      ))}
    </details>
  );
  return (
    <div className="layout" data-rail={visible}>
      <aside className="rail">
        <div className="rail-top">
          <Link to={pageLink("/")}>
            <Brand />
          </Link>
          <SearchLink />
        </div>
        <nav aria-label="Main" className="rail-scroll">
          {available.filter((p) => !p.records && p.to !== "/settings").map(item)}
          {pins}
          {accountLinks}
        </nav>
        <nav aria-label="Records" className="rail-base">
          {available.filter((p) => p.records).map(item)}
          <Link to="/files#import">
            <FileUp />
            Import statements
          </Link>
        </nav>
        <div className="profile">
          <Link
            to="/settings"
            aria-label="Settings"
            title={user.name + " · Settings"}
            className={pathname === "/settings" ? "current" : ""}
          >
            <span className="avatar">
              {user.name
                .split(/\s+/)
                .slice(0, 2)
                .map((s) => s[0])
                .join("")
                .toUpperCase()}
            </span>
            <span>{user.role === "owner" ? "Personal" : "Household"}</span>
            <ChevronsUpDown />
          </Link>
          <button
            className="mini"
            title={day ? "Dark mode" : "Light mode"}
            aria-label={day ? "Dark mode" : "Light mode"}
            onClick={() => setAppearance(day ? "dark" : "light")}
          >
            {day ? <Moon /> : <Sun />}
          </button>
        </div>
      </aside>
      <main className="workspace">
        <Sidebar value={{ open: visible, toggle: () => show(!visible) }}>
          <Suspense
            fallback={
              <span className="sr-only" role="status">
                Opening page…
              </span>
            }
          >
            <RouteFocus selection={activePin || activeAccount} />
            <Routes>
              <Route path="/activity" element={<Transactions />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/wealth" element={<Wealth />} />
              <Route path="/plan" element={<Planning />} />
              <Route path="/usage" element={<AiUsage />} />
              <Route path="/ask" element={<Ask conversation={conversation} />} />
              <Route path="/files" element={<Imports scope={importScope.signal} />} />
              <Route path="/transfers" element={<Transfers />} />
              <Route
                path="*"
                element={book.documents.length ? <Overview /> : <Navigate replace to="/files" />}
              />
            </Routes>
          </Suspense>
        </Sidebar>
      </main>
      <nav className="bottom" aria-label="Phone">
        {available.filter((p) => p.tab).map(item)}
        <button
          aria-haspopup="dialog"
          aria-expanded={menu}
          className={available.some((p) => !p.tab && p.to === pathname) ? "current" : ""}
          onClick={() => setMenu(true)}
        >
          <Ellipsis />
          More
        </button>
      </nav>
      {menu && (
        <Modal title="Household" close={() => setMenu(false)}>
          <nav className="more">
            {available.filter((p) => !p.tab).map(item)}
            <Link to="/files#import" onClick={() => setMenu(false)}>
              <FileUp />
              Import statements
            </Link>
            {pins}
            {accountLinks}
          </nav>
        </Modal>
      )}
    </div>
  );
}

export default function Household({
  user,
  ai,
  firecrawl,
}: { user: User } & Pick<Session, "ai" | "firecrawl">) {
  return (
    <HashRouter>
      <BookProvider key={user.id} user={user} ai={ai} firecrawl={firecrawl}>
        <Frame />
      </BookProvider>
    </HashRouter>
  );
}
