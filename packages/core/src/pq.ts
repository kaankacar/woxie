/**
 * Post-quantum protection: ML-DSA-65 keys and signatures for the account's ML-DSA verifier
 * (contracts/ml-dsa-verifier, the check from the Stellar docs' ML-DSA account example).
 *
 * - The signer on the account is `External(verifier, key_data)`, with `key_data` = SHA-256(public key):
 *   the account keeps at most 256 bytes of key data, and an ML-DSA-65 public key is 1952 bytes.
 * - `sig_data` = public key || signature, a pure ML-DSA-65 signature over the 32-byte digest with the
 *   empty context.
 * - Keys are never stored. The owner's second key is derived from a passkey's PRF output; the
 *   recovery key from a 24-word code. Both derivations bind the key to one account.
 */
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import type { DigestSigner } from "./auth.js";
import type { ExternalSigner } from "./scval.js";

export const ML_DSA_PUBLIC_KEY_LEN = 1952;
export const ML_DSA_SIGNATURE_LEN = 3309;

const OWNER_INFO = "woxie/pq/owner/ml-dsa-65/v1";
const RECOVERY_INFO = "woxie/pq/recovery/ml-dsa-65/v1";

export interface MlDsaKey {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  /** SHA-256 of the public key: what the account stores. */
  keyData: Uint8Array;
}

/** FIPS 204 key generation from a 32-byte seed. The same seed gives the same key everywhere. */
export function mlDsaKeyFromSeed(seed: Uint8Array): MlDsaKey {
  if (seed.length !== 32) throw new Error("An ML-DSA seed is 32 bytes.");
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  return { publicKey, secretKey, keyData: sha256(publicKey) };
}

/** What the verifier expects for one signature: the public key, then the signature of `digest`. */
export function mlDsaSigData(key: MlDsaKey, digest: Uint8Array): Uint8Array {
  const signature = ml_dsa65.sign(digest, key.secretKey);
  const data = new Uint8Array(ML_DSA_PUBLIC_KEY_LEN + ML_DSA_SIGNATURE_LEN);
  data.set(key.publicKey, 0);
  data.set(signature, ML_DSA_PUBLIC_KEY_LEN);
  return data;
}

/** The account signer for this key. */
export const pqSigner = (verifier: string, key: MlDsaKey): ExternalSigner => ({ verifier, key: key.keyData });

/** A signer for `signEntry` and the owner flow. */
export function mlDsaDigestSigner(verifier: string, key: MlDsaKey): DigestSigner {
  return { signer: pqSigner(verifier, key), sign: async (digest) => mlDsaSigData(key, digest) };
}

/** The owner's second key, from a passkey's 32-byte PRF output, for one account. */
export function ownerSeedFromPrf(prf: Uint8Array, account: string): Uint8Array {
  if (prf.length < 32) throw new Error("The passkey gave too short a secret.");
  return hkdf(sha256, prf, undefined, new TextEncoder().encode(`${OWNER_INFO}:${account}`), 32);
}

/** A new 24-word recovery code (256 bits of entropy). */
export const newRecoveryCode = (): string => generateMnemonic(wordlist, 256);

const normalize = (words: string) => words.trim().toLowerCase().split(/\s+/).join(" ");

export const isRecoveryCode = (words: string): boolean => validateMnemonic(normalize(words), wordlist) && normalize(words).split(" ").length === 24;

/** The recovery key for one account, from the 24 words. */
export function recoverySeed(words: string, account: string): Uint8Array {
  if (!isRecoveryCode(words)) throw new Error("That is not a valid 24-word recovery code.");
  return hkdf(sha256, mnemonicToSeedSync(normalize(words)), undefined, new TextEncoder().encode(`${RECOVERY_INFO}:${account}`), 32);
}

/** The first and second... words to ask back, so the user shows they wrote the code down. */
export function confirmationWords(words: string, count = 2): { index: number; word: string }[] {
  const list = normalize(words).split(" ");
  if (list.length < count) return [];
  const picked = new Set<number>();
  while (picked.size < count) picked.add(Math.floor(Math.random() * list.length));
  return [...picked].sort((a, b) => a - b).map((index) => ({ index, word: list[index] }));
}

/** True when two key hashes are the same. */
export const sameKeyData = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, i) => byte === b[i]);
