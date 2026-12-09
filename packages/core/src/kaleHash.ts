/**
 * The proof of work of the KALE farm (github.com/kalepail/KALE-sc, `generate_hash`).
 * This file imports nothing from the Stellar SDK, so a web worker can load it alone.
 */
import { keccak_256 } from "@noble/hashes/sha3.js";

/** Bytes the farm hashes: index (4), nonce (8), entropy (32), farmer (32). */
export const WORK_INPUT_BYTES = 76;

/** Leading zero hex digits of a hash. The farm counts them the same way. */
export function leadingZeros(hash: Uint8Array): number {
  let zeros = 0;
  for (const byte of hash) {
    if (byte === 0) {
      zeros += 2;
      continue;
    }
    zeros += Math.floor((Math.clz32(byte) - 24) / 4);
    break;
  }
  return zeros;
}

/**
 * The hash input with a zero nonce.
 * `farmerTail` is the last 32 bytes of the farmer's address as ScVal XDR (the contract id of a C address).
 */
export function workInput(index: number, entropy: Uint8Array, farmerTail: Uint8Array): Uint8Array {
  if (entropy.length !== 32 || farmerTail.length !== 32) throw new Error("Entropy and farmer must be 32 bytes.");
  const input = new Uint8Array(WORK_INPUT_BYTES);
  new DataView(input.buffer).setUint32(0, index >>> 0, false);
  input.set(entropy, 12);
  input.set(farmerTail, 44);
  return input;
}

export function workHash(input: Uint8Array, nonce: bigint): Uint8Array {
  const copy = input.slice();
  new DataView(copy.buffer).setBigUint64(4, nonce, false);
  return keccak_256(copy);
}

export interface WorkResult {
  nonce: bigint;
  hash: Uint8Array;
  zeros: number;
}

/**
 * Tries nonces from `start` for `budgetMs` and keeps the hash with the most leading zeros.
 * Returns the best result and how many hashes it tried.
 */
export function searchWork(
  input: Uint8Array,
  start: bigint,
  budgetMs: number,
  best: WorkResult | null = null,
): { best: WorkResult; tried: number; next: bigint } {
  const buffer = input.slice();
  const view = new DataView(buffer.buffer);
  let hi = Number((start >> 32n) & 0xffffffffn);
  let lo = Number(start & 0xffffffffn);
  let tried = 0;
  const deadline = Date.now() + budgetMs;
  do {
    for (let i = 0; i < 1024; i++) {
      view.setUint32(4, hi, false);
      view.setUint32(8, lo, false);
      const hash = keccak_256(buffer);
      // Most hashes start with a non-zero digit. Skip the full count for them.
      if (hash[0] < 16 || !best) {
        const zeros = leadingZeros(hash);
        if (!best || zeros > best.zeros) best = { nonce: (BigInt(hi) << 32n) | BigInt(lo), hash, zeros };
      }
      lo = (lo + 1) >>> 0;
      if (lo === 0) hi = (hi + 1) >>> 0;
    }
    tried += 1024;
  } while (Date.now() < deadline);
  return { best: best!, tried, next: (BigInt(hi) << 32n) | BigInt(lo) };
}
