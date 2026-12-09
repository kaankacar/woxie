import type { DigestSigner } from "@agent-wallet/core";
import { Keypair } from "@stellar/stellar-sdk";

const DB_NAME = "agent-wallet-keys";
const STORE = "keys";

/**
 * A device key. With WebCrypto Ed25519 the private key is not extractable: page code
 * can ask it to sign but can't read it. Browsers without it fall back to a stored seed.
 */
interface StoredKey {
  name: string;
  publicKey: Uint8Array;
  privateKey?: CryptoKey;
  /** Fallback only. */
  seed?: Uint8Array;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "name" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = action(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function generate(name: string): Promise<StoredKey> {
  try {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
    const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    return { name, publicKey, privateKey: pair.privateKey };
  } catch {
    const keypair = Keypair.random();
    return { name, publicKey: keypair.rawPublicKey(), seed: keypair.rawSecretKey() };
  }
}

function toSigner(key: StoredKey, verifier: string): DigestSigner {
  return {
    signer: { verifier, key: key.publicKey },
    sign: async (digest) => {
      if (key.privateKey) {
        return new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, digest as BufferSource));
      }
      return Keypair.fromRawEd25519Seed(key.seed!).sign(digest);
    },
  };
}

/** Loads a named device key, or returns null. */
export async function loadKey(name: string, verifier: string): Promise<DigestSigner | null> {
  const stored = await run<StoredKey | undefined>("readonly", (store) => store.get(name));
  return stored ? toSigner(stored, verifier) : null;
}

/** Loads a named device key, creating it on first use. */
export async function loadOrCreateKey(name: string, verifier: string): Promise<DigestSigner> {
  const existing = await loadKey(name, verifier);
  if (existing) return existing;
  const created = await generate(name);
  await run("readwrite", (store) => store.put(created));
  return toSigner(created, verifier);
}

export async function deleteKey(name: string): Promise<void> {
  await run("readwrite", (store) => store.delete(name));
}
