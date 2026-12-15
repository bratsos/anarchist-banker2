import { Link, useLocation } from "react-router";
import { AssistantIcon, Toolbar, setAppearance, useAppearance } from "./toolbar.tsx";
import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { QRCode } from "react-qr-code";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import {
  ChartNoAxesCombined,
  CheckCircle2,
  Database,
  Download,
  Fingerprint,
  KeyRound,
  Lock,
  LockOpen,
  LogOut,
  Plus,
  RefreshCw,
  Shield,
  ShieldCheck,
  Tags,
  Trash2,
  UserPlus,
  UserRound,
} from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import type { Member } from "../worker/env.ts";
import { categoryRule } from "../core/ledger.ts";
import { periodName, today } from "../core/money.ts";
import {
  api,
  deletePasskey,
  download,
  errorText,
  fetchVaultStatus,
  generateVaultKeyHex,
  getSessionVaultKey,
  listPasskeys,
  registerPasskey,
  setSessionVaultKey,
  signOut,
  updateVaultMode,
} from "./api.ts";
import type { PasskeyItem, Session, VaultMode, VaultStatus } from "./api.ts";
import { useBook } from "./book.tsx";
import { Busy, CopyText, ErrorNotice, Field, Modal, useAction, formValue } from "./ui.tsx";
import { AiSettings, FirecrawlSettings } from "./ai.tsx";
import { Ibkr } from "./ibkr.tsx";
import { Install } from "./install.tsx";

type Roster = { members: Member[]; pending: { email: string; expires: number }[] };
type TotpEnrollment = { totpURI: string; backupCodes: string[] };

const shortDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });

const VAULT_LABELS: Record<VaultMode, string> = {
  kv: "Cloudflare KV",
  env: "Worker Secret",
  user: "User-Held Key",
};

const VAULT_DESCRIPTIONS: Record<VaultMode, string> = {
  kv: "Auto-managed encryption key stored in Cloudflare KV (separate from D1). Supports daily automated IBKR sync.",
  env: "Uses your VAULT_SECRET (or BETTER_AUTH_SECRET) Cloudflare Worker secret. Supports daily automated IBKR sync.",
  user: "Encryption key never leaves your password manager and browser tab memory. MCP tools and manual IBKR refreshes work; unattended daily IBKR cron is paused.",
};

function Members() {
  const [roster, setRoster] = useState<Roster>();
  const [issue, setIssue] = useState("");
  const [url, setUrl] = useState("");
  const [remove, setRemove] = useState<Member>();
  const action = useAction();
  async function refresh() {
    setRoster(await api<Roster>("members"));
  }
  useEffect(() => {
    void api<Roster>("members").then(
      (data) => setRoster((current) => current ?? data),
      (error) => setIssue(errorText(error)),
    );
  }, []);
  function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const email = formValue(new FormData(form), "email").trim();
    void action.run(async () => {
      const data = await api<{ code: string }>("members", { intent: "invite", email });
      setUrl(location.origin + "/#join=" + data.code);
      form.reset();
      await refresh();
    });
  }
  return (
    <section className="panel stack">
      <div>
        <h2>Household</h2>
        <p className="muted mt-2">
          Members can see and edit all accounts. They can connect their own AI subscription or OpenRouter key
          to work with household data. Only you can manage access, vault encryption, IBKR or delete sources.
        </p>
      </div>
      <form onSubmit={invite} className="stack">
        <Field label="Invite by email">
          <Input name="email" required autoComplete="off" type="email" placeholder="Email address" />
        </Field>
        <Button type="submit" disabled={action.busy}>
          <UserPlus />
          Create invitation link
        </Button>
        <small>Share the private link yourself. It works once, for this address, within 48 hours.</small>
      </form>
      {url && (
        <div className="stack inset">
          {["127.0.0.1", "localhost"].includes(location.hostname) && (
            <p className="note">
              This link works only on this device. Deploy before inviting someone on another device.
            </p>
          )}
          <Input value={url} aria-label="Private invitation" readOnly onFocus={(e) => e.target.select()} />
          <CopyText label="Copy invitation link" value={url} />
        </div>
      )}
      {action.error}
      {!roster && (issue ? <ErrorNotice message={issue} /> : <Busy>Loading members…</Busy>)}
      <div>
        {roster?.members
          .filter((member) => member.role !== "owner")
          .map((member) => (
            <div key={member.id} className="line">
              <div className="grow">
                <strong>{member.name}</strong>
                <small className="block">{member.email}</small>
              </div>
              <Button size="sm" variant="outline" disabled={action.busy} onClick={() => setRemove(member)}>
                Remove
              </Button>
            </div>
          ))}
        {roster?.pending.map((item) => (
          <div className="line" key={item.email}>
            <div className="grow">
              <strong>{item.email}</strong>
              <small className="block">Pending until {new Date(item.expires).toLocaleString()}</small>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  await api("members", { intent: "cancel", email: item.email });
                  setUrl("");
                  await refresh();
                })
              }
            >
              Revoke
            </Button>
          </div>
        ))}
      </div>
      {remove && (
        <Modal title="Remove member?" close={() => setRemove(undefined)}>
          <p>{remove.name} loses access. Shared records stay in this household.</p>
          <Button
            variant="destructive"
            disabled={action.busy}
            onClick={() =>
              action.run(async () => {
                await api("members", { intent: "remove", id: remove.id });
                setRemove(undefined);
                await refresh();
              })
            }
          >
            Remove member
          </Button>
        </Modal>
      )}
    </section>
  );
}

function SecuritySettings({
  totpEnabled,
  onTotpChange,
  onPasskeyCountChange,
}: {
  totpEnabled: boolean;
  onTotpChange: (enabled: boolean) => void;
  onPasskeyCountChange: (count: number) => void;
}) {
  const supportsPasskey = browserSupportsWebAuthn();
  const [passkeys, setPasskeys] = useState<PasskeyItem[]>();
  const [loadError, setLoadError] = useState("");
  const [modal, setModal] = useState<"add-passkey" | "enable-totp" | "disable-totp">();
  const [removeTarget, setRemoveTarget] = useState<PasskeyItem>();
  const [enrollment, setEnrollment] = useState<TotpEnrollment>();
  const [passkeyLabel, setPasskeyLabel] = useState("");
  const action = useAction();

  const reloadPasskeys = useCallback(async () => {
    try {
      const items = await listPasskeys();
      setPasskeys(items);
      onPasskeyCountChange(items.length);
      setLoadError("");
    } catch (error) {
      setLoadError(errorText(error));
    }
  }, [onPasskeyCountChange]);

  useEffect(() => {
    void reloadPasskeys();
  }, [reloadPasskeys]);

  const secret = enrollment ? (new URL(enrollment.totpURI).searchParams.get("secret") ?? "") : "";

  function closeModal() {
    if (action.busy) return;
    setModal(undefined);
    setEnrollment(undefined);
    setPasskeyLabel("");
  }

  return (
    <section className="panel stack" id="security">
      <div className="split">
        <h2>Sign-in &amp; security</h2>
        <span className="status-badge" data-active={totpEnabled || (passkeys?.length ?? 0) > 0}>
          {totpEnabled
            ? "2FA active"
            : (passkeys?.length ?? 0) > 0
              ? `${passkeys?.length} ${(passkeys?.length ?? 0) === 1 ? "passkey" : "passkeys"}`
              : "Password only"}
        </span>
      </div>

      {/* Passkeys */}
      <div className="stack gap-2">
        <div className="split">
          <div>
            <h3>Passkeys</h3>
            <small className="block">
              Sign in with Touch ID, Face ID, or a password manager — satisfies MFA automatically.
            </small>
          </div>
          {supportsPasskey && (
            <Button type="button" variant="outline" size="sm" onClick={() => setModal("add-passkey")}>
              <Plus />
              Add passkey
            </Button>
          )}
        </div>
        {!supportsPasskey && <small>This browser does not support WebAuthn passkeys.</small>}
        <ErrorNotice message={loadError} />
        {!passkeys && !loadError && <Busy>Loading passkeys…</Busy>}
        {passkeys && passkeys.length === 0 && (
          <small>No passkeys registered yet. Add one for faster passwordless sign-in.</small>
        )}
        {passkeys && passkeys.length > 0 && (
          <div>
            {passkeys.map((item) => (
              <div className="line" key={item.id}>
                <Fingerprint className="subicon" />
                <div className="grow">
                  <strong>{item.name || "Passkey"}</strong>
                  <small className="block">Added {shortDate.format(item.createdAt)}</small>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={action.busy}
                  onClick={() => setRemoveTarget(item)}
                >
                  <Trash2 />
                  Remove
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Optional TOTP 2FA */}
      <div className="border-t pt-4 stack gap-2">
        <div className="split">
          <div>
            <h3>Authenticator app (optional 2FA)</h3>
            <small className="block">
              {totpEnabled
                ? "A 6-digit TOTP code is required when signing in with email and password."
                : "Optional extra verification for password sign-ins. Passkey logins bypass TOTP automatically."}
            </small>
          </div>
          {totpEnabled ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setModal("disable-totp")}
            >
              Turn off 2FA
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setModal("enable-totp")}
            >
              <KeyRound />
              Enable 2FA
            </Button>
          )}
        </div>
      </div>

      {!modal && !removeTarget && action.error}

      {modal === "add-passkey" && (
        <Modal title="Add a passkey" close={closeModal}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(async () => {
                try {
                  await registerPasskey(passkeyLabel.trim() || undefined);
                } catch (err) {
                  if (err instanceof Error && (err.name === "NotAllowedError" || err.name === "AbortError")) {
                    throw new Error("Passkey creation was cancelled.", { cause: err });
                  }
                  throw err;
                }
                await reloadPasskeys();
                setModal(undefined);
                setPasskeyLabel("");
              });
            }}
          >
            <p className="muted">
              Give this passkey a recognizable name so you know which device or password manager holds it.
            </p>
            <Field label="Passkey name (optional)">
              <Input
                value={passkeyLabel}
                onChange={(e) => setPasskeyLabel(e.target.value)}
                placeholder="e.g. MacBook Pro, iPhone, 1Password"
                maxLength={60}
                autoComplete="off"
              />
            </Field>
            {action.error}
            <div className="actions">
              <Button type="button" variant="outline" disabled={action.busy} onClick={closeModal}>
                Cancel
              </Button>
              <Button type="submit" disabled={action.busy}>
                {action.busy ? (
                  <Busy>Waiting for passkey…</Busy>
                ) : (
                  <>
                    <Fingerprint />
                    Create passkey
                  </>
                )}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {removeTarget && (
        <Modal title="Remove passkey?" close={() => !action.busy && setRemoveTarget(undefined)}>
          <p>
            Remove <strong>{removeTarget.name || "Passkey"}</strong>? You can still sign in with your email and
            password or any other passkey.
          </p>
          {action.error}
          <div className="actions">
            <Button
              type="button"
              variant="outline"
              disabled={action.busy}
              onClick={() => setRemoveTarget(undefined)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={action.busy}
              onClick={() =>
                action.run(async () => {
                  await deletePasskey(removeTarget.id);
                  setRemoveTarget(undefined);
                  await reloadPasskeys();
                })
              }
            >
              Remove passkey
            </Button>
          </div>
        </Modal>
      )}

      {modal === "enable-totp" && (
        <Modal title="Enable authenticator app (2FA)" close={closeModal}>
          {!enrollment ? (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                const password = formValue(new FormData(e.currentTarget), "password");
                void action.run(async () => {
                  const data = await api<TotpEnrollment>("auth/two-factor/enable", {
                    password,
                    method: "totp",
                  });
                  setEnrollment(data);
                });
              }}
            >
              <p className="muted">Enter your account password to generate an authenticator setup code.</p>
              <Field label="Current password">
                <Input
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  maxLength={128}
                />
              </Field>
              {action.error}
              <div className="actions">
                <Button type="button" variant="outline" disabled={action.busy} onClick={closeModal}>
                  Cancel
                </Button>
                <Button type="submit" disabled={action.busy}>
                  {action.busy ? <Busy>Generating…</Busy> : "Continue"}
                </Button>
              </div>
            </form>
          ) : (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                const otp = formValue(new FormData(e.currentTarget), "otp").trim();
                void action.run(async () => {
                  await api("auth/two-factor/verify-totp", { code: otp });
                  onTotpChange(true);
                  setEnrollment(undefined);
                  setModal(undefined);
                });
              }}
            >
              <p className="muted">Scan with your authenticator app, save the recovery codes, and verify.</p>
              <QRCode
                value={enrollment.totpURI}
                className="mx-auto size-40 bg-white p-2"
                size={180}
                title="Authenticator QR code"
              />
              <CopyText label="Copy setup key" value={secret} />
              <details>
                <summary>Manual key</summary>
                <code className="break-all text-xs">{secret}</code>
              </details>
              <details open>
                <summary>One-use recovery codes</summary>
                <div className="recovery">
                  {enrollment.backupCodes.map((value) => (
                    <code key={value}>{value}</code>
                  ))}
                </div>
                <CopyText label="Copy recovery codes" value={enrollment.backupCodes.join("\n")} />
              </details>
              <label className="check">
                <input type="checkbox" required />
                <span>I’ve saved these recovery codes somewhere safe.</span>
              </label>
              <Field label="6-digit authenticator code">
                <Input
                  name="otp"
                  required
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                />
              </Field>
              {action.error}
              <div className="actions">
                <Button type="button" variant="outline" disabled={action.busy} onClick={closeModal}>
                  Cancel
                </Button>
                <Button type="submit" disabled={action.busy}>
                  {action.busy ? <Busy>Verifying…</Busy> : "Verify & enable"}
                </Button>
              </div>
            </form>
          )}
        </Modal>
      )}

      {modal === "disable-totp" && (
        <Modal title="Turn off authenticator 2FA?" close={closeModal}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const password = formValue(new FormData(e.currentTarget), "password");
              void action.run(async () => {
                await api("auth/two-factor/disable", { password });
                onTotpChange(false);
                setModal(undefined);
              });
            }}
          >
            <p className="muted">
              Confirm your password to turn off TOTP verification for email and password sign-ins.
            </p>
            <Field label="Current password">
              <Input
                name="password"
                type="password"
                required
                autoComplete="current-password"
                maxLength={128}
              />
            </Field>
            {action.error}
            <div className="actions">
              <Button type="button" variant="outline" disabled={action.busy} onClick={closeModal}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={action.busy}>
                {action.busy ? <Busy>Disabling…</Busy> : "Turn off 2FA"}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}

function VaultSettings() {
  const { user } = useBook();
  const [status, setStatus] = useState<VaultStatus>();
  const [loadError, setLoadError] = useState("");
  const [selectedMode, setSelectedMode] = useState<VaultMode>("kv");
  const [generatedKey, setGeneratedKey] = useState(() => generateVaultKeyHex());
  const [hasMemoryKey, setHasMemoryKey] = useState(() => Boolean(getSessionVaultKey()));
  const [notice, setNotice] = useState("");
  const action = useAction();

  const reload = useCallback(async () => {
    try {
      const next = await fetchVaultStatus();
      setStatus(next);
      setSelectedMode(next.mode);
      setLoadError("");
    } catch (error) {
      setLoadError(errorText(error));
    }
  }, []);

  useEffect(() => {
    void reload();
    function onKeyChange() {
      setHasMemoryKey(Boolean(getSessionVaultKey()));
      void reload();
    }
    window.addEventListener("vault-key-change", onKeyChange);
    return () => window.removeEventListener("vault-key-change", onKeyChange);
  }, [reload]);

  const isOwner = user.role === "owner";

  return (
    <section className="panel stack" id="vault">
      <div className="split">
        <h2>Vault encryption</h2>
        {status && (
          <span className="status-badge" data-active={!status.locked}>
            {VAULT_LABELS[status.mode]} · {status.locked ? "Locked" : "Active"}
          </span>
        )}
      </div>
      <p className="muted">
        Protects saved credentials (IBKR Flex token, optional OpenRouter &amp; Firecrawl keys, and encrypted
        chat history) separately from household ledger rows.
      </p>

      <ErrorNotice message={loadError} />
      {!status && !loadError && <Busy>Checking vault configuration…</Busy>}

      {status && (
        <>
          <div className="inset stack gap-1.5 text-sm">
            <div className="split">
              <span className="with-icon">
                <Shield />
                <strong>{VAULT_LABELS[status.mode]}</strong>
              </span>
              <small>{status.supportsCron ? "Daily IBKR cron supported" : "Manual IBKR refresh only"}</small>
            </div>
            <small className="block">{VAULT_DESCRIPTIONS[status.mode]}</small>
          </div>

          {status.mode === "user" && (
            <div className="rounded-lg border p-3.5 stack gap-3">
              <div className="split">
                <span className="with-icon text-sm">
                  {hasMemoryKey && !status.locked ? (
                    <>
                      <LockOpen style={{ color: "var(--positive)" }} />
                      Vault unlocked in this browser tab
                    </>
                  ) : (
                    <>
                      <Lock style={{ color: "var(--warning)" }} />
                      Vault locked — enter your key to access saved credentials
                    </>
                  )}
                </span>
                {hasMemoryKey && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSessionVaultKey(null);
                      setNotice("Vault locked for this browser tab.");
                    }}
                  >
                    <Lock />
                    Lock vault
                  </Button>
                )}
              </div>
              {(!hasMemoryKey || status.locked) && (
                <form
                  className="stack gap-2"
                  autoComplete="off"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const key = formValue(new FormData(e.currentTarget), "unlockKey").trim();
                    if (key.length < 16) {
                      setNotice("Enter a vault key of at least 16 characters.");
                      return;
                    }
                    setSessionVaultKey(key);
                    setNotice("Vault unlocked in tab memory.");
                    e.currentTarget.reset();
                  }}
                >
                  <Field label="User-held vault key">
                    <Input
                      name="unlockKey"
                      type="password"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="Paste key from your password manager"
                    />
                  </Field>
                  <div className="actions">
                    <Button type="submit" size="sm">
                      <LockOpen />
                      Unlock for this tab
                    </Button>
                  </div>
                </form>
              )}
            </div>
          )}

          {isOwner && (
            <form
              className="stack gap-3 border-t pt-4"
              onSubmit={(e) => {
                e.preventDefault();
                setNotice("");
                void action.run(async () => {
                  const updated = await updateVaultMode(selectedMode);
                  setStatus(updated);
                  if (selectedMode === "user" && !getSessionVaultKey()) {
                    setSessionVaultKey(generatedKey);
                    setNotice("Switched to User-Held Vault Key and unlocked this tab with the generated key.");
                  } else {
                    setNotice(`Vault encryption switched to ${VAULT_LABELS[updated.mode]}.`);
                  }
                });
              }}
            >
              <div className="stack gap-2">
                <strong className="text-sm">Encryption mode</strong>
                {(["kv", "env", "user"] as const).map((mode) => {
                  const checked = selectedMode === mode;
                  return (
                    <label
                      key={mode}
                      className={`block cursor-pointer rounded-lg border p-3 transition-colors ${
                        checked ? "border-ring bg-muted/60" : "border-border hover:bg-muted/30"
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        <input
                          type="radio"
                          name="settingsVaultMode"
                          value={mode}
                          checked={checked}
                          onChange={() => setSelectedMode(mode)}
                          className="mt-1 accent-[var(--ring)]"
                        />
                        <div className="grow min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <strong className="text-sm">{VAULT_LABELS[mode]}</strong>
                            {mode === "kv" && (
                              <span className="rounded bg-background border px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                Recommended
                              </span>
                            )}
                            {mode === status.mode && (
                              <span className="rounded bg-background border px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                Current
                              </span>
                            )}
                          </div>
                          <small className="block mt-0.5">{VAULT_DESCRIPTIONS[mode]}</small>
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>

              {selectedMode === "env" && (
                <div className="inset stack gap-2 text-xs">
                  {status.hasEnvSecret ? (
                    <span className="with-icon" style={{ color: "var(--positive)" }}>
                      <CheckCircle2 />
                      Worker secret is configured on this deployment.
                    </span>
                  ) : (
                    <>
                      <strong>Configure VAULT_SECRET on Cloudflare</strong>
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
                        Run <code>wrangler secret put VAULT_SECRET</code> or add <code>VAULT_SECRET</code> in
                        Cloudflare Dashboard → Workers &amp; Pages → Settings → Variables and Secrets.
                      </small>
                    </>
                  )}
                </div>
              )}

              {selectedMode === "user" && status.mode !== "user" && (
                <div className="inset stack gap-2 text-xs">
                  <strong>Save this user-held vault key before switching</strong>
                  <code className="block rounded bg-background border px-2.5 py-2 break-all text-foreground">
                    {generatedKey}
                  </code>
                  <div className="flex flex-wrap items-center gap-2">
                    <CopyText value={generatedKey} label="Copy vault key" />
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
                    Store this key in 1Password / Passkeys. Never stored on Cloudflare; daily IBKR cron sync
                    will be skipped while in user-held mode.
                  </small>
                </div>
              )}

              {selectedMode !== status.mode && (
                <small>
                  Changing encryption modes changes the active key — re-save any connected IBKR, OpenRouter, or
                  Firecrawl credentials afterwards if they fail to decrypt.
                </small>
              )}

              {action.error}
              {notice && (
                <p role="status" className="muted">
                  {notice}
                </p>
              )}

              <div className="actions">
                <Button type="submit" variant="outline" disabled={action.busy || selectedMode === status.mode}>
                  {action.busy ? <Busy>Saving…</Busy> : "Save vault mode"}
                </Button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}

function ReportingStart() {
  const { user, ledger, save, undo } = useBook();
  const action = useAction();
  const current = ledger.start?.slice(0, 7) ?? "";
  const choices = new Set(ledger.allRows.map((r) => r.date.slice(0, 7)));
  if (current) choices.add(current);
  if (!choices.size) return null;
  return (
    <section className="panel stack">
      <div className="split">
        <h2>Reports start</h2>
        <select
          aria-label="First reporting month"
          value={current}
          disabled={user.role !== "owner" || action.busy}
          onChange={(e) => {
            const month = e.target.value;
            const setting = { type: "reporting", id: "start" } as const;
            void action.run(() => (month ? save({ ...setting, from: month + "-01" }) : undo(setting)));
          }}
        >
          <option value="">All history</option>
          {[...choices]
            .sort()
            .reverse()
            .map((m) => (
              <option key={m} value={m}>
                {periodName(m)}
              </option>
            ))}
        </select>
      </div>
      <p className="muted">
        Applies to the whole household. Earlier entries stay in{" "}
        <Link to="/files" className="text-link">
          Statements
        </Link>
        .
      </p>
      {action.error}
    </section>
  );
}

function DataSettings() {
  const { user, book, refresh, act, quotes, quoteIssue, refreshQuotes } = useBook();
  const [restore, setRestore] = useState<File>();
  const action = useAction();
  const [status, setStatus] = useState("");
  const dates = new Set<string>();
  for (const { statement: s } of book.documents) {
    for (const entry of s.entries) dates.add((entry.currency ?? s.currency) + entry.date.slice(0, 4));
    if (s.balance) dates.add(s.currency + s.balance.date.slice(0, 4));
  }
  const rates = [...dates].filter((k) => !k.startsWith("CHF"));
  return (
    <>
      <ReportingStart />
      <section className="panel stack">
        <div>
          <h2>Exchange rates</h2>
          <p className="muted mt-2">
            Reports use the latest ECB rate published on or before each date, up to seven days earlier.
            Current estimates use market quotes where available.
          </p>
        </div>
        <div>
          {["EUR", "USD"].map((k) => {
            const q = quotes[k];
            return (
              <div key={k} className="line">
                <div className="grow">
                  <strong>1 {k}</strong>
                  <small className="block">
                    {q
                      ? q.source + " · " + (q.asOf.length > 10 ? new Date(q.asOf).toLocaleString() : q.asOf)
                      : "No current quote"}
                  </small>
                </div>
                <span className="num">{q ? "CHF " + q.value.toFixed(5) : "—"}</span>
              </div>
            );
          })}
        </div>
        <ErrorNotice message={quoteIssue} />
        <Button
          variant="outline"
          disabled={action.busy}
          onClick={() =>
            action.run(async () => {
              setStatus("");
              await refreshQuotes();
              const failed: string[] = [];
              for (const key of rates) {
                const base = key.slice(0, 3),
                  year = Number(key.slice(3));
                setStatus(`Updating ${base} for ${year}…`);
                try {
                  await api("rates", { base, year });
                } catch {
                  failed.push(base + " " + year);
                }
              }
              await refresh();
              setStatus(
                failed.length ? "Rates missing for " + failed.join(", ") : "Updated available rates.",
              );
            })
          }
        >
          <RefreshCw />
          Refresh rates
        </Button>
        {status && (
          <p role="status" className="muted">
            {status}
          </p>
        )}
        {action.error}
      </section>
      {user.role === "owner" && (
        <section className="panel stack">
          <div>
            <h2>Household backup</h2>
            <p className="muted mt-2">
              Includes statements, decisions and rates. Chats, saved views, logins, connection keys, AI usage
              and original files stay private to this installation.
            </p>
          </div>
          {book.documents.length || book.changes.length ? (
            <Button
              variant="outline"
              onClick={() =>
                download(
                  "banker-" + today() + ".json",
                  JSON.stringify({ version: 1, ...book }),
                  "application/json",
                )
              }
            >
              <Download />
              Download backup
            </Button>
          ) : (
            <Field label="Restore into this empty household">
              <Input type="file" accept=".json" onChange={(e) => setRestore(e.target.files?.[0])} />
            </Field>
          )}
          {restore && (
            <Modal title="Restore household data?" close={() => setRestore(undefined)}>
              <p>All members will see the records from {restore.name}.</p>
              <Button
                disabled={action.busy}
                onClick={() =>
                  action.run(async () => {
                    if (restore.size > 16_000_000) throw new Error("Use a backup up to 16 MB.");
                    const backup: unknown = JSON.parse(await restore.text());
                    if (!backup || typeof backup !== "object") throw new Error("Invalid backup.");
                    await act("restore", backup);
                    setRestore(undefined);
                  })
                }
              >
                {action.busy ? <Busy>Restoring…</Busy> : "Restore"}
              </Button>
              {action.error}
            </Modal>
          )}
        </section>
      )}
    </>
  );
}

function Rules() {
  const { book, undo, save, ledger } = useBook();
  const action = useAction();
  const decisions = book.changes.filter(
    (c) => c.type === "rule" || c.type === "category" || c.type === "dismiss",
  );
  const [editing, setEditing] = useState<string>();
  const rule = editing ? categoryRule(book.changes, editing) : undefined;
  const names = [...new Set(ledger.rows.map((r) => r.category))].sort();
  return (
    <section className="panel stack">
      <div>
        <h2>Categories & rules</h2>
        <p className="muted mt-2">
          Open a transaction to make a merchant rule. A category can belong to one group.
        </p>
      </div>
      <Button variant="outline" disabled={!names.length} onClick={() => setEditing(names[0])}>
        Rename or group a category
      </Button>
      <div>
        {decisions.map((c) => (
          <div className="line" key={c.type + c.id}>
            <div className="grow">
              {c.type === "rule" ? (
                <>
                  <strong>{c.contains}</strong>
                  <small className="block">
                    {c.flow} · {c.category} {c.merchant && " · " + c.merchant}
                  </small>
                </>
              ) : c.type === "category" ? (
                <>
                  <strong>{c.id}</strong>
                  <small className="block">{[c.parent, c.rename || c.id].filter(Boolean).join(" / ")}</small>
                </>
              ) : (
                "Dismissed recurring suggestion"
              )}
            </div>
            <Button
              size="icon"
              variant="ghost"
              disabled={action.busy}
              aria-label={c.type === "dismiss" ? "Allow suggestion" : "Remove rule"}
              onClick={() => action.run(() => undo(c))}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
      </div>
      {action.error}
      {editing && (
        <Modal title="Organise categories" close={() => setEditing(undefined)}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const id = rule?.id ?? editing,
                parent = formValue(form, "parent").trim() || undefined,
                rename = formValue(form, "rename").trim() || undefined;
              void action.run(async () => {
                if (!rename && !parent) throw new Error("Add a group or enter a new name.");
                if (rename && rename !== editing && names.includes(rename))
                  throw new Error("That category already exists. Use a group to combine them.");
                await save({ type: "category", id, parent, rename });
                setEditing(undefined);
              });
            }}
          >
            <Field label="Category">
              <select value={editing} onChange={(e) => setEditing(e.target.value)}>
                {names.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </Field>
            <Field label="Rename to">
              <Input key={editing} name="rename" defaultValue={rule?.rename} maxLength={100} />
            </Field>
            <Field label="Group under">
              <Input key={editing} name="parent" defaultValue={rule?.parent} maxLength={100} list="groups" />
            </Field>
            <datalist id="groups">
              {[...new Set(ledger.rows.map((r) => r.group))].sort().map((n) => (
                <option key={n}>{n}</option>
              ))}
            </datalist>
            {action.error}
            <Button disabled={action.busy} type="submit">
              Save category
            </Button>
          </form>
        </Modal>
      )}
    </section>
  );
}

export default function Settings() {
  const { appearance } = useAppearance();
  const { hash } = useLocation();
  const { user } = useBook();
  const action = useAction();
  const [totpEnabled, setTotpEnabled] = useState(user.enrolled);
  const [passkeyCount, setPasskeyCount] = useState(user.hasPasskey ? 1 : 0);

  useEffect(() => {
    let active = true;
    void api<Session>("session").then(
      (current) => {
        if (!active || !current.user) return;
        setTotpEnabled(current.user.enrolled);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, []);

  const sections = [
    { key: "", name: "General", icon: UserRound },
    { key: "#ai", name: "AI", icon: AssistantIcon },
    ...(user.role === "owner" ? [{ key: "#ibkr", name: "IBKR", icon: ChartNoAxesCombined }] : []),
    { key: "#rules", name: "Rules", icon: Tags },
    { key: "#data", name: "Data", icon: Database },
  ];
  const tab = sections.find((s) => s.key === hash)?.key ?? "";

  const securityLabel = totpEnabled
    ? passkeyCount > 0
      ? "Passkey & 2FA enabled"
      : "Authenticator 2FA enabled"
    : passkeyCount > 0
      ? "Passkey enabled"
      : "Email & password";

  return (
    <div className="stack settings-page">
      <Toolbar title="Settings">
        <Install />
      </Toolbar>
      <div className="settings-body">
        <nav aria-label="Settings sections">
          {sections.map(({ key, icon: Icon, name }) => (
            <Link key={key} to={"/settings" + key} aria-current={tab === key ? "page" : undefined}>
              <Icon aria-hidden />
              {name}
            </Link>
          ))}
        </nav>
        <div className="stack">
          {tab === "" && (
            <>
              <section className="panel stack profile-settings">
                <div className="split">
                  <div className="min-w-0 break-all">
                    <h2>{user.name}</h2>
                    <p className="muted">{user.email}</p>
                  </div>
                  <Button variant="outline" disabled={action.busy} onClick={() => action.run(signOut)}>
                    <LogOut />
                    Sign out
                  </Button>
                </div>
                <div className="split">
                  <span className="with-icon">
                    <ShieldCheck />
                    {securityLabel}
                  </span>
                  <label className="with-icon">
                    Appearance
                    <select value={appearance} onChange={(e) => setAppearance(e.target.value)}>
                      <option value="light">Light</option>
                      <option value="dark">Dark</option>
                      <option value="light dark">System</option>
                    </select>
                  </label>
                </div>
                {action.error}
              </section>
              <SecuritySettings
                totpEnabled={totpEnabled}
                onTotpChange={setTotpEnabled}
                onPasskeyCountChange={setPasskeyCount}
              />
              <VaultSettings />
              {user.role === "owner" ? (
                <Members />
              ) : (
                <p className="muted">The household owner manages invitations.</p>
              )}
            </>
          )}
          {tab === "#ai" && (
            <>
              <AiSettings />
              <FirecrawlSettings />
            </>
          )}
          {tab === "#ibkr" && <Ibkr />}
          {tab === "#rules" && <Rules />}
          {tab === "#data" && <DataSettings />}
        </div>
      </div>
    </div>
  );
}
