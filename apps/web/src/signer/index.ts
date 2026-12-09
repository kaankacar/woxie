import { type Chain, Ed25519Owner, type OwnerSigner, type OwnerStore, WalletOwner } from "@agent-wallet/core";
import { OZ } from "../config";
import { scoped } from "../network";
import { walletConnection } from "../wallets/connection";
import { deleteKey, loadOrCreateKey } from "./keyStore";

export type OwnerKind = OwnerSigner["kind"];

/**
 * The owner of a wallet is the user's own Stellar account, in Varial or LOBSTR ("wallet").
 * The other kinds stay behind the same interface for tests and for a later change of mind:
 * `?owner=passkey` or `?owner=device-key` selects one on this device.
 */
const DEFAULT_OWNER: OwnerKind = "wallet";
// Each network has its own owner, agent key, and wallet.
const OWNER_KIND_KEY = scoped("aw:owner-kind");
const DEVICE_ACCOUNT_KEY = scoped("aw:device-owner-account");
const WALLET_ACCOUNT_KEY = scoped("aw:wallet-owner-account");
const OWNER_KEY_NAME = scoped("owner");
const SESSION_KEY_NAME = scoped("session");

const isOwnerKind = (value: unknown): value is OwnerKind =>
  value === "passkey" || value === "device-key" || value === "wallet";

export function ownerKind(): OwnerKind {
  const forced = new URLSearchParams(window.location.search).get("owner");
  if (isOwnerKind(forced)) localStorage.setItem(OWNER_KIND_KEY, forced);
  const stored = localStorage.getItem(OWNER_KIND_KEY);
  return isOwnerKind(stored) ? stored : DEFAULT_OWNER;
}

export const setOwnerKind = (kind: OwnerKind) => localStorage.setItem(OWNER_KIND_KEY, kind);

const stored = (key: string, onClear?: () => Promise<void>): OwnerStore => ({
  load: async () => localStorage.getItem(key),
  save: async (account) => localStorage.setItem(key, account),
  clear: async () => {
    localStorage.removeItem(key);
    await onClear?.();
  },
});

/** Builds the owner signer of one kind. The rest of the app only sees the `OwnerSigner` interface. */
export async function createOwnerSigner(
  kind: OwnerKind,
  chain: Chain,
  accountWasmHash: string,
  relayerUrl: string,
  pqVerifier: string | null = null,
): Promise<OwnerSigner> {
  if (kind === "wallet") {
    // Post-quantum protection: when the owner rule holds an ML-DSA key, the passkey signs too.
    return new WalletOwner(chain, walletConnection, accountWasmHash, stored(WALLET_ACCOUNT_KEY), {
      verifier: pqVerifier,
      key: async (account) => (await import("./pqPasskey")).pqOwnerKey(account),
    });
  }
  if (kind === "device-key") {
    const key = await loadOrCreateKey(OWNER_KEY_NAME, OZ.ed25519Verifier);
    return new Ed25519Owner(chain, key, accountWasmHash, stored(DEVICE_ACCOUNT_KEY, () => deleteKey(OWNER_KEY_NAME)));
  }
  // The passkey code and its SDK load only when a passkey owner is in use.
  const { PasskeyOwner } = await import("./passkeyOwner");
  return new PasskeyOwner(chain, accountWasmHash, relayerUrl);
}

/** The agent's key. It never leaves this device and can only act through an app's rules. */
export const sessionKey = () => loadOrCreateKey(SESSION_KEY_NAME, OZ.ed25519Verifier);
export const forgetSessionKey = () => deleteKey(SESSION_KEY_NAME);
