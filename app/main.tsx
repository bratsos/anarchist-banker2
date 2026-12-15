import { Component, lazy, Suspense, useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { KeyRound } from "lucide-react";
import {
  api,
  capturePendingNext,
  clearPendingNext,
  errorText,
  hasOAuthNextInLocation,
  setSessionVaultKey,
} from "./api.ts";
import type { Session } from "./api.ts";
import { Brand, Busy, ErrorNotice, Field, Modal, formValue } from "./ui.tsx";
import { Login } from "./login.tsx";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import "./index.css";

// Capture any same-origin /authorize?… return URL before routers or history cleanup can touch the hash.
capturePendingNext();

const scheme = localStorage.getItem("appearance");
document.documentElement.dataset.appearance = scheme === "light" || scheme === "light dark" ? scheme : "dark";
const systemLight = matchMedia("(prefers-color-scheme: light)");
function themeColor() {
  const value = document.documentElement.dataset.appearance;
  const light = value === "light" || (value === "light dark" && systemLight.matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#ffffff" : "#121214");
}
themeColor();
systemLight.addEventListener("change", themeColor);
window.addEventListener("appearance", themeColor);
const Household = lazy(() => import("./household.tsx"));

function Waiting({ problem = "", label = "Opening household…" }: { problem?: string; label?: string }) {
  return (
    <main className="welcome">
      <section>
        <Brand />
        {problem ? (
          <>
            <ErrorNotice message={problem} />
            <Button onClick={() => location.reload()}>Try again</Button>
          </>
        ) : (
          <Busy>{label}</Busy>
        )}
      </section>
    </main>
  );
}

// An open sign-in page can outlive a deployment and point to a retired bundle.
class AppBoundary extends Component<{ children: React.ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <Waiting problem="This page couldn’t open. Reload to get the latest version." />
    ) : (
      this.props.children
    );
  }
}

function VaultUnlockModal({ close }: { close: () => void }) {
  const [issue, setIssue] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = formValue(new FormData(event.currentTarget), "vaultKey").trim();
    if (key.length < 16) {
      setIssue("Enter your user-held vault key (at least 16 characters).");
      return;
    }
    setSessionVaultKey(key);
    close();
  }
  return (
    <Modal title="Unlock household vault" close={close}>
      <form className="stack" autoComplete="off" onSubmit={submit}>
        <p className="muted">
          This household uses a <strong>user-held vault key</strong> that is never stored on Cloudflare. Paste
          your key from your password manager to unlock encrypted connections for this browser tab.
        </p>
        <Field label="Vault encryption key">
          <Input
            name="vaultKey"
            type="password"
            required
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste your 64-character vault key"
          />
        </Field>
        <small>Kept only in tab memory — cleared automatically when you close or reload this tab.</small>
        <ErrorNotice message={issue} />
        <div className="actions">
          <Button type="button" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button type="submit">
            <KeyRound />
            Unlock vault
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function App() {
  const [session, setSession] = useState<Session>();
  const [problem, setProblem] = useState("");
  const [vaultPromptOpen, setVaultPromptOpen] = useState(false);

  const refresh = useCallback(async () => {
    const current = await api<Session>("session");
    if (!navigator.onLine) return;
    setProblem("");
    setSession(current);
  }, []);

  useEffect(() => {
    function check() {
      refresh().catch((error) => {
        setSession(undefined);
        setProblem(errorText(error));
      });
    }
    function lock() {
      // Preserve OAuth ?next=/authorize… parameters instead of wiping them with location.replace("/").
      if (hasOAuthNextInLocation() || capturePendingNext()) {
        check();
        return;
      }
      location.replace("/");
    }
    // Following an invitation while this tab is open can be a fragment-only navigation.
    function invitation() {
      if (/^#(?:join|setup)=/.test(location.hash)) location.reload();
    }
    function offline() {
      setSession(undefined);
      setProblem("You’re offline");
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) check();
    }
    function onVaultLocked() {
      setVaultPromptOpen(true);
    }
    const channel = new BroadcastChannel("account");
    channel.onmessage = lock;
    window.addEventListener("locked", lock);
    window.addEventListener("vault-locked", onVaultLocked);
    window.addEventListener("hashchange", invitation);
    window.addEventListener("pageshow", restore);
    window.addEventListener("online", check);
    window.addEventListener("offline", offline);
    check();
    return () => {
      window.removeEventListener("locked", lock);
      window.removeEventListener("vault-locked", onVaultLocked);
      window.removeEventListener("hashchange", invitation);
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("online", check);
      window.removeEventListener("offline", offline);
      channel.close();
    };
  }, [refresh]);

  const authenticated = Boolean(session?.user?.verified && session.user.role);
  const pendingNext = authenticated ? capturePendingNext() : null;

  useEffect(() => {
    if (!pendingNext) return;
    clearPendingNext();
    location.assign(pendingNext);
  }, [pendingNext]);

  if (!session) return <Waiting problem={problem} />;
  if (pendingNext) return <Waiting label="Returning to authorization…" />;

  const { user, ai } = session;
  return (
    <>
      {user?.verified && user.role ? (
        <Suspense fallback={<Waiting />}>
          <Household key={user.id} user={user} ai={ai} firecrawl={session.firecrawl} />
        </Suspense>
      ) : (
        <Login session={session} refresh={refresh} />
      )}
      {vaultPromptOpen && <VaultUnlockModal close={() => setVaultPromptOpen(false)} />}
    </>
  );
}

if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <AppBoundary>
      <App />
    </AppBoundary>,
  );
