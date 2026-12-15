import { useState } from "react";
import type { FormEvent } from "react";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { ArrowRight, CheckCircle2, Fingerprint, KeyRound, RefreshCw, Shield } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  api,
  capturePendingNext,
  errorText,
  generateVaultKeyHex,
  registerPasskey,
  setSessionVaultKey,
  signInWithPasskey,
  signOut,
  updateVaultMode,
} from "./api.ts";
import type { Session, VaultMode } from "./api.ts";
import { Brand, Busy, CopyText, Field, ErrorNotice, formValue } from "./ui.tsx";
import { Install } from "./install.tsx";

type Stage = "login" | "create" | "passkey" | "code" | "recover" | "join";
const titles: Record<Stage, string> = {
  login: "Sign in",
  create: "Create your login",
  passkey: "Add a passkey",
  code: "Verify your login",
  recover: "Use a recovery code",
  join: "Join the household",
};

// The setup and invitation secrets travel in the fragment. Remove them from browser history immediately,
// while leaving any OAuth ?next=/authorize… fragment untouched.
const rawHash = location.hash.slice(1);
const token = new URLSearchParams(rawHash.includes("?") ? "" : rawHash);
if (token.has("setup") || token.has("join")) {
  history.replaceState(null, "", location.pathname + location.search);
}
const invite = token.get("join") ?? "";
const setupToken = token.get("setup") ?? "";

const VAULT_OPTIONS: {
  mode: VaultMode;
  title: string;
  badge?: string;
  summary: string;
}[] = [
  {
    mode: "kv",
    title: "Quick Start (Cloudflare KV)",
    badge: "Recommended",
    summary:
      "Auto-managed encryption key stored in Cloudflare KV, separate from D1. Works immediately with 1-click deploy and supports daily automated IBKR sync.",
  },
  {
    mode: "env",
    title: "Cloudflare Worker Secret (Hardened)",
    summary:
      "You set your own 32-byte VAULT_SECRET in Cloudflare Worker Secrets. Supports daily automated IBKR sync.",
  },
  {
    mode: "user",
    title: "User-Held Vault Key",
    badge: "Zero cloud storage",
    summary:
      "Never stored on Cloudflare — saved only in your password manager (1Password / Passkeys). All MCP financial tools and manual IBKR refreshes work; unattended daily IBKR cron requires a Cloudflare-held key.",
  },
];

function webauthnErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && (error.name === "NotAllowedError" || error.name === "AbortError")) {
    return fallback;
  }
  return errorText(error);
}

export function Login({ session, refresh }: { session: Session; refresh: () => Promise<void> }) {
  const { user, setup } = session;
  const setupCodeRequired = Boolean(session.setupCodeRequired);
  const hasEnvVaultSecret = Boolean(session.hasEnvVaultSecret);
  const supportsPasskey = browserSupportsWebAuthn();
  const oauthNext = capturePendingNext();

  const [step, setStage] = useState<Stage>(setup || invite ? "create" : "login");
  const stage = user?.verified ? "join" : step;
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const [joined, setJoined] = useState(false);
  const [code, setCode] = useState(invite || (setup ? setupToken : ""));
  const [vaultMode, setVaultMode] = useState<VaultMode>(
    session.vaultMode ?? (hasEnvVaultSecret ? "env" : "kv"),
  );
  const [generatedKey, setGeneratedKey] = useState(() => generateVaultKeyHex());
  const [savedUserKey, setSavedUserKey] = useState(false);
  const [passkeyName, setPasskeyName] = useState("");

  const registering = stage === "create";
  const verifying = stage === "code" || stage === "recover";

  function change(next: Stage) {
    setStage(next);
    setProblem("");
  }

  async function handlePasskeySignIn() {
    if (pending) return;
    setProblem("");
    setPending(true);
    try {
      await signInWithPasskey();
      await refresh();
    } catch (error) {
      setProblem(webauthnErrorMessage(error, "Passkey sign-in was cancelled."));
    } finally {
      setPending(false);
    }
  }

  async function enrollPasskey() {
    await registerPasskey(passkeyName.trim() || undefined);
    await refresh();
  }

  async function handleEnrollPasskey() {
    if (pending) return;
    setProblem("");
    setPending(true);
    try {
      await enrollPasskey();
    } catch (error) {
      setProblem(
        webauthnErrorMessage(
          error,
          "Passkey enrollment was cancelled. You can skip and add one later in Settings.",
        ),
      );
    } finally {
      setPending(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const values = new FormData(event.currentTarget);
    setProblem("");
    setPending(true);
    try {
      if (stage === "join") {
        await api("accept", { code });
        await refresh();
        return;
      }
      if (stage === "passkey") {
        try {
          await enrollPasskey();
        } catch (error) {
          throw new Error(
            webauthnErrorMessage(
              error,
              "Passkey enrollment was cancelled. You can skip and add one later in Settings.",
            ),
            { cause: error },
          );
        }
        return;
      }
      if (verifying) {
        const action = stage === "recover" ? "verify-backup-code" : "verify-totp";
        await api("auth/two-factor/" + action, { code: formValue(values, "otp").trim() });
        await refresh();
        return;
      }

      const details = {
        email: formValue(values, "email").trim(),
        password: formValue(values, "password"),
      };

      if (registering) {
        if (setup && vaultMode === "user" && !savedUserKey) {
          throw new Error("Confirm that you have saved your user-held vault key before continuing.");
        }
        await api("register", {
          ...details,
          name: formValue(values, "name").trim(),
          ...(code ? { code } : {}),
          ...(setup ? { vaultMode } : {}),
        });
        setJoined(true);
      }

      const result = await api<{ twoFactorRedirect?: boolean }>("auth/sign-in/email", details);
      if (result.twoFactorRedirect) {
        change("code");
        return;
      }

      if (registering && setup) {
        if (vaultMode === "user") {
          setSessionVaultKey(generatedKey);
        }
        try {
          await updateVaultMode(vaultMode);
        } catch {
          // If register already applied vaultMode or env secret is pending deploy, continue cleanly.
        }
      }

      if (registering && supportsPasskey) {
        change("passkey");
        return;
      }

      await refresh();
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setPending(false);
    }
  }

  const showCodeField =
    (registering &&
      ((setup && setupCodeRequired && !setupToken) || (!setup && !invite))) ||
    (stage === "join" && !invite);

  return (
    <main className="welcome">
      <section style={registering && setup ? { width: "min(100%, 490px)" } : undefined}>
        <Brand />
        <form className="stack login" onSubmit={submit}>
          <div>
            <h1>{registering && setup ? "Set up your household" : titles[stage]}</h1>
            {oauthNext && stage === "login" && (
              <small className="block mt-1">
                Sign in to authorize your AI client to connect to Anarchist Banker.
              </small>
            )}
          </div>

          {stage === "join" && (
            <p>
              You’re signed in as {user?.email}.{" "}
              {invite
                ? "Confirm that you want to rejoin this household."
                : "Open a new invitation from the owner or enter its code."}
            </p>
          )}

          {stage === "login" && supportsPasskey && (
            <>
              <Button
                type="button"
                size="lg"
                disabled={pending}
                onClick={() => void handlePasskeySignIn()}
              >
                {pending ? (
                  <Busy>Waiting for passkey…</Busy>
                ) : (
                  <>
                    <Fingerprint />
                    Sign in with Passkey
                  </>
                )}
              </Button>
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                <span>or continue with email</span>
                <span className="h-px flex-1 bg-border" />
              </div>
            </>
          )}

          {stage === "passkey" && (
            <div className="stack">
              <p className="muted">
                Your household account is ready. Add a passkey now to sign in faster with Touch ID, Face ID,
                or your password manager — no authenticator app required.
              </p>
              <Field label="Passkey name (optional)">
                <Input
                  name="passkeyName"
                  value={passkeyName}
                  onChange={(e) => setPasskeyName(e.target.value)}
                  placeholder="e.g. MacBook Pro or 1Password"
                  maxLength={60}
                  autoComplete="off"
                />
              </Field>
              <ErrorNotice message={problem} />
              <Button type="button" size="lg" disabled={pending} onClick={() => void handleEnrollPasskey()}>
                {pending ? (
                  <Busy>Creating passkey…</Busy>
                ) : (
                  <>
                    <Fingerprint />
                    Add passkey
                  </>
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={() => void refresh().catch((err) => setProblem(errorText(err)))}
              >
                Skip for now
              </Button>
            </div>
          )}

          {!verifying && stage !== "join" && stage !== "passkey" && (
            <>
              {registering && (
                <Field label="Your name">
                  <Input required name="name" autoComplete="name" maxLength={60} />
                </Field>
              )}
              <Field label="Email">
                <Input
                  required
                  name="email"
                  type="email"
                  defaultValue={user?.email}
                  autoComplete="username"
                  autoCapitalize="none"
                />
              </Field>
              <Field label="Password">
                <Input
                  required
                  name="password"
                  type="password"
                  minLength={12}
                  maxLength={128}
                  autoComplete={registering ? "new-password" : "current-password"}
                  placeholder={registering ? "At least 12 characters" : ""}
                />
              </Field>
            </>
          )}

          {showCodeField && (
            <Field label={setup ? "Owner setup code" : "Invitation code"}>
              <Input
                required
                name="code"
                type="password"
                autoComplete="off"
                value={code}
                onChange={(e) => setCode(e.target.value.trim())}
              />
            </Field>
          )}
          {registering && setup && setupCodeRequired && !setupToken && (
            <small>Enter the SETUP_CODE configured in your Cloudflare Worker secrets.</small>
          )}
          {registering && setup && !setupCodeRequired && (
            <small>First-run setup is open until the household owner account is created.</small>
          )}

          {registering && setup && (
            <fieldset className="stack gap-2.5 border-t pt-4">
              <legend className="text-sm font-medium flex items-center gap-1.5 mb-2">
                <Shield className="size-4 text-muted-foreground" />
                Vault encryption for saved credentials
              </legend>
              <div className="stack gap-2">
                {VAULT_OPTIONS.map((option) => {
                  const active = vaultMode === option.mode;
                  return (
                    <label
                      key={option.mode}
                      className={`block cursor-pointer rounded-lg border p-3 transition-colors ${
                        active ? "border-ring bg-muted/60" : "border-border hover:bg-muted/30"
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        <input
                          type="radio"
                          name="vaultMode"
                          value={option.mode}
                          checked={active}
                          onChange={() => setVaultMode(option.mode)}
                          className="mt-1 accent-[var(--ring)]"
                        />
                        <div className="min-w-0 grow">
                          <div className="flex flex-wrap items-center gap-2">
                            <strong className="text-sm">{option.title}</strong>
                            {option.badge && (
                              <span className="rounded bg-background border px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                {option.badge}
                              </span>
                            )}
                          </div>
                          <small className="block mt-0.5 leading-snug">{option.summary}</small>
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>

              {vaultMode === "env" && (
                <div className="inset stack gap-2 text-xs">
                  {hasEnvVaultSecret ? (
                    <span className="with-icon" style={{ color: "var(--positive)" }}>
                      <CheckCircle2 />
                      Worker secret already configured on this deployment.
                    </span>
                  ) : (
                    <>
                      <strong>Set VAULT_SECRET on your Cloudflare Worker</strong>
                      <code className="block rounded bg-background border px-2.5 py-2 break-all text-foreground">
                        {generatedKey}
                      </code>
                      <div className="flex flex-wrap items-center gap-2">
                        <CopyText value={generatedKey} label="Copy 32-byte key" />
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setGeneratedKey(generateVaultKeyHex())}
                        >
                          <RefreshCw />
                          Regenerate
                        </Button>
                      </div>
                      <small className="block">
                        Run <code>wrangler secret put VAULT_SECRET</code> and paste this key, or add{" "}
                        <code>VAULT_SECRET</code> in Cloudflare Dashboard → Workers &amp; Pages → Settings →
                        Variables and Secrets.
                      </small>
                    </>
                  )}
                </div>
              )}

              {vaultMode === "user" && (
                <div className="inset stack gap-2 text-xs">
                  <strong>Save your recovery vault key</strong>
                  <code className="block rounded bg-background border px-2.5 py-2 break-all text-foreground">
                    {generatedKey}
                  </code>
                  <div className="flex flex-wrap items-center gap-2">
                    <CopyText value={generatedKey} label="Copy vault key" />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setGeneratedKey(generateVaultKeyHex());
                        setSavedUserKey(false);
                      }}
                    >
                      <RefreshCw />
                      Regenerate
                    </Button>
                  </div>
                  <small className="block">
                    Store this key in 1Password, Apple Passwords, or Bitwarden. It is kept only in browser tab
                    memory and never written to Cloudflare.
                  </small>
                  <label className="check pt-1">
                    <input
                      type="checkbox"
                      checked={savedUserKey}
                      onChange={(e) => setSavedUserKey(e.target.checked)}
                      required
                    />
                    <span>I’ve saved this vault key in my password manager.</span>
                  </label>
                </div>
              )}
            </fieldset>
          )}

          {verifying && (
            <Field label={stage === "recover" ? "Unused recovery code" : "6-digit authenticator code"}>
              <Input
                key={stage}
                required
                name="otp"
                autoComplete="one-time-code"
                inputMode={stage === "recover" ? "text" : "numeric"}
                pattern={stage === "recover" ? undefined : "[0-9]{6}"}
                maxLength={stage === "recover" ? 80 : 6}
                autoCapitalize="none"
              />
            </Field>
          )}

          {stage !== "passkey" && (
            <>
              <ErrorNotice message={problem} />
              <Button
                type="submit"
                size="lg"
                variant={stage === "login" && supportsPasskey ? "outline" : "default"}
                disabled={pending}
              >
                {pending ? (
                  <Busy>Checking…</Busy>
                ) : (
                  <>
                    {verifying
                      ? "Verify"
                      : stage === "join"
                        ? "Join household"
                        : registering
                          ? setup
                            ? "Create household"
                            : "Continue"
                          : "Sign in with email"}
                    <ArrowRight />
                  </>
                )}
              </Button>
            </>
          )}

          {stage === "code" || stage === "recover" ? (
            <Button
              variant="ghost"
              type="button"
              onClick={() => change(stage === "code" ? "recover" : "code")}
              disabled={pending}
            >
              <KeyRound />
              {stage === "code" ? "Use a recovery code" : "Use authenticator"}
            </Button>
          ) : null}
          {registering && !setup && (
            <Button variant="ghost" type="button" disabled={pending} onClick={() => change("login")}>
              I already have a login
            </Button>
          )}
          {stage === "login" && !joined && !user && (
            <Button variant="ghost" type="button" disabled={pending} onClick={() => change("create")}>
              I have an invitation
            </Button>
          )}
          {(verifying || stage === "join") && (
            <Button
              variant="link"
              type="button"
              disabled={pending}
              onClick={() => signOut().catch((error) => setProblem(errorText(error)))}
            >
              Back to sign in
            </Button>
          )}
        </form>
        <Install />
      </section>
    </main>
  );
}
