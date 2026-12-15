import { Cloud, KeyRound, ShieldCheck } from "lucide-react";
import type { VaultMode } from "./api.ts";

export const vaultLabels = {
  kv: "Quick Start",
  env: "Worker secret",
  user: "User-held key",
};

export const vaultDescriptions = {
  kv: "Banker manages the key in Cloudflare KV. Daily IBKR sync is available.",
  env: "Set VAULT_SECRET on your Cloudflare Worker. Daily IBKR sync is available.",
  user: "Keep the key in your password manager. Unlock each tab and refresh IBKR manually.",
};

const icons = { kv: Cloud, env: ShieldCheck, user: KeyRound };

export function VaultPicker({
  mode,
  select,
  current,
}: {
  mode: VaultMode;
  select: (mode: VaultMode) => void;
  current?: VaultMode;
}) {
  return (
    <fieldset className="vault-picker">
      <legend>{current ? "Encryption mode" : "Vault encryption for saved credentials"}</legend>
      {(["kv", "env", "user"] as const).map((value) => {
        const Icon = icons[value];
        return (
          <label key={value}>
            <Icon aria-hidden />
            <span>
              <strong>{vaultLabels[value]}</strong>
              {current === value ? <em>Current</em> : value === "kv" && <em>Recommended</em>}
              <small>{vaultDescriptions[value]}</small>
            </span>
            <input
              type="radio"
              name={current ? "settingsVaultMode" : "vaultMode"}
              value={value}
              checked={mode === value}
              onChange={() => select(value)}
            />
          </label>
        );
      })}
    </fieldset>
  );
}
