/**
 * The passkey behind post-quantum protection. The ML-DSA-65 key is derived from the passkey's
 * PRF output (WebAuthn `prf` extension), so it is never stored: each use asks the passkey again.
 * Within one flow (for example two owner calls in a row) the key is kept in memory for a few minutes.
 *
 * PRF works with iCloud Keychain (iOS 18 and later), Google Password Manager, and 1Password.
 */
import { type MlDsaKey, mlDsaKeyFromSeed, ownerSeedFromPrf } from "@agent-wallet/core";
import { sha256 } from "@noble/hashes/sha2.js";
import { APP_NAME } from "../config";
import { inAppBrowser } from "../notify/homeScreen";

/** The PRF input. Changing it changes every derived key. */
const PRF_SALT = sha256(new TextEncoder().encode("woxie/pq/prf/v1"));
const CACHE_MS = 10 * 60_000;
const credentialKey = (account: string) => `woxie:pq-credential:${account}`;

const cache = new Map<string, { key: MlDsaKey; until: number }>();

const toBase64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export class PasskeyPrfError extends Error {}

/**
 * Another app's browser (Varial, LOBSTR) can use passkeys only for that app's own domains, so the
 * system refuses ours there. Said plainly instead of "Cancelled".
 */
export const IN_APP_MESSAGE = `Passkeys don't work inside this app's browser. Open ${APP_NAME} from your Home Screen or in Safari for this.`;

async function withPasskey<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (err) {
    if (inAppBrowser() && (err as Error)?.name === "NotAllowedError") throw new PasskeyPrfError(IN_APP_MESSAGE);
    throw err;
  }
}

function prfOf(credential: Credential | null): Uint8Array | null {
  const results = (credential as PublicKeyCredential | null)?.getClientExtensionResults() as { prf?: { results?: { first?: BufferSource } } } | undefined;
  const first = results?.prf?.results?.first;
  if (!first) return null;
  return first instanceof ArrayBuffer ? new Uint8Array(first) : new Uint8Array((first as ArrayBufferView).buffer);
}

function remember(account: string, prf: Uint8Array): MlDsaKey {
  const key = mlDsaKeyFromSeed(ownerSeedFromPrf(prf, account));
  cache.set(account, { key, until: Date.now() + CACHE_MS });
  return key;
}

/** Makes the passkey for this wallet and returns its key. Throws PasskeyPrfError when the passkey can't do PRF. */
export async function createPqPasskey(account: string): Promise<MlDsaKey> {
  if (!window.PublicKeyCredential) throw new PasskeyPrfError("This browser can't make passkeys. Open Woxie in Safari or Chrome.");
  const credential = (await withPasskey(() => navigator.credentials.create({
    publicKey: {
      rp: { name: APP_NAME, id: window.location.hostname },
      user: {
        id: crypto.getRandomValues(new Uint8Array(16)),
        name: `${APP_NAME} ${account.slice(0, 4)}…${account.slice(-4)}`,
        displayName: `${APP_NAME} post-quantum key`,
      },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      extensions: { prf: { eval: { first: PRF_SALT } } } as AuthenticationExtensionsClientInputs,
    },
  }))) as PublicKeyCredential | null;
  if (!credential) throw new PasskeyPrfError("No passkey was made.");
  const enabled = (credential.getClientExtensionResults() as { prf?: { enabled?: boolean } }).prf?.enabled;
  if (enabled === false) {
    throw new PasskeyPrfError(
      "This passkey can't make a post-quantum key (it has no PRF). Use iCloud Keychain on iOS 18 or later, Google Password Manager, or 1Password.",
    );
  }
  try {
    localStorage.setItem(credentialKey(account), toBase64Url(new Uint8Array(credential.rawId)));
  } catch {
    // Without storage, the next use lets the user pick the passkey.
  }
  // Some passkey managers give the PRF output at creation; the others need one more touch.
  const prf = prfOf(credential);
  return prf ? remember(account, prf) : pqOwnerKey(account);
}

/** The owner's post-quantum key for this wallet. Asks the passkey unless it was used a moment ago. */
export async function pqOwnerKey(account: string): Promise<MlDsaKey> {
  const hit = cache.get(account);
  if (hit && hit.until > Date.now()) return hit.key;
  let id: string | null = null;
  try {
    id = localStorage.getItem(credentialKey(account));
  } catch {
    id = null;
  }
  const credential = await withPasskey(() => navigator.credentials.get({
    publicKey: {
      rpId: window.location.hostname,
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      // On another device the synced passkey has no stored id: let the user pick it.
      allowCredentials: id ? [{ type: "public-key", id: fromBase64Url(id) }] : [],
      userVerification: "required",
      extensions: { prf: { eval: { first: PRF_SALT } } } as AuthenticationExtensionsClientInputs,
    },
  }));
  const prf = prfOf(credential);
  if (!prf) throw new PasskeyPrfError("The passkey gave no post-quantum key. Use the passkey you set protection up with.");
  return remember(account, prf);
}

/** Forgets the key kept in memory. */
export const forgetPqKey = (account: string) => cache.delete(account);
