import { createContext, useContext, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { PanelLeft, Search } from "lucide-react";
import { Brand } from "./ui.tsx";

export function AssistantIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55">
      {[18, 78, 138].map((angle) => (
        <ellipse key={angle} cx="12" cy="12" rx="4.25" ry="10" transform={`rotate(${angle} 12 12)`} />
      ))}
    </svg>
  );
}
export const Sidebar = createContext<{ open: boolean; toggle: () => void }>({
  open: true,
  toggle: () => undefined,
});
function subscribe(listener: () => void) {
  const preference = matchMedia("(prefers-color-scheme: light)");
  window.addEventListener("appearance", listener);
  preference.addEventListener("change", listener);
  return () => {
    window.removeEventListener("appearance", listener);
    preference.removeEventListener("change", listener);
  };
}
export function setAppearance(value: string) {
  localStorage.setItem("appearance", value);
  document.documentElement.dataset.appearance = value;
  window.dispatchEvent(new Event("appearance"));
}
export function useAppearance() {
  const appearance = useSyncExternalStore(
    subscribe,
    () => document.documentElement.dataset.appearance ?? "dark",
  );
  const light = useSyncExternalStore(subscribe, () => matchMedia("(prefers-color-scheme: light)").matches);
  return { appearance, day: appearance === "light" || (appearance === "light dark" && light) };
}

export function SearchLink() {
  const { search } = useLocation();
  const period = new URLSearchParams(search).get("period");
  return (
    <Link
      aria-label="Search transactions"
      title="Search transactions"
      className="mini search-link"
      to={period ? "/activity?period=" + encodeURIComponent(period) + "#search" : "/activity#search"}
    >
      <Search />
    </Link>
  );
}

export function Toolbar({ title, children }: { title: string; children?: ReactNode }) {
  const { open, toggle } = useContext(Sidebar);
  const { pathname, search } = useLocation();
  const period = new URLSearchParams(search).get("period");
  const ask = pathname === "/ask";
  return (
    <header className="toolbar">
      <button
        className="mini toggle"
        onClick={toggle}
        aria-expanded={open}
        aria-label={open ? "Hide sidebar" : "Show sidebar"}
      >
        <PanelLeft />
      </button>
      <Link
        className="mobile-brand"
        aria-label="Overview"
        to={period ? "/?period=" + encodeURIComponent(period) : "/"}
      >
        <Brand />
      </Link>
      <h1>{title}</h1>
      {children}
      {!ask && (
        <>
          <span className="toolbar-separator" />
          <Link className="ask-link" to={period ? "/ask?period=" + encodeURIComponent(period) : "/ask"}>
            <AssistantIcon /> Ask Banker{" "}
            <kbd aria-hidden>{/Mac/i.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd>
          </Link>
          {pathname !== "/activity" && <SearchLink />}
        </>
      )}
    </header>
  );
}
