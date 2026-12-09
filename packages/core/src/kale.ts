/**
 * Reads and calls of the KALE farm (github.com/kalepail/KALE-sc).
 * A round has three calls:
 *  - plant(farmer, amount): the only one that needs the farmer's signature. Amount 0 stakes nothing.
 *  - work(farmer, hash, nonce): no signature. The hash is a proof of work for the current block.
 *  - harvest(farmer, index): no signature. Allowed once that block has closed. It mints the reward.
 */
import { Address, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { Chain } from "./chain.js";
import { address, bytes, i128, symbol, u32, vec } from "./scval.js";

/** A block takes new plants for this long. The first plant after it opens the next block. */
export const KALE_BLOCK_SECONDS = 300;

/** The work step goes out this long before the block can close, so it lands in time. */
export const KALE_WORK_MARGIN_SECONDS = 45;

/**
 * A round needs at least this long in its block. A short round has a small gap between plant
 * and work, and with no stake its share of the reward can round down to zero.
 */
export const KALE_MIN_ROUND_SECONDS = 150;

/**
 * Seconds to wait before a plant. A plant late in a block leaves no time for the work step,
 * so the wallet waits for that block to end. The next plant then opens a fresh block.
 */
export function secondsBeforePlant(farm: FarmState, nowSeconds: number): number {
  const left = farm.blockOpenedAt + KALE_BLOCK_SECONDS - nowSeconds;
  if (left <= 0 || left >= KALE_MIN_ROUND_SECONDS) return 0;
  return left + 3;
}

/**
 * When to send the work step. Later is better, because a bigger gap between plant and work
 * earns a bigger share. It must still land before the block can close.
 */
export function workSendTime(blockOpenedAt: number): number {
  return blockOpenedAt + KALE_BLOCK_SECONDS - KALE_WORK_MARGIN_SECONDS;
}

export interface FarmState {
  /** Index of the current block. */
  index: number;
  /** Ledger time (unix seconds) when the current block opened. */
  blockOpenedAt: number;
  paused: boolean;
  /** The KALE token (Stellar Asset Contract). */
  asset: string;
}

export interface Pail {
  /** Ledger of the plant. */
  sequence: number;
  stake: bigint;
  /** Set after work. */
  gap: number | null;
  zeros: number | null;
}

const native = (value: xdr.ScVal) => scValToNative(value) as unknown;

/** Reads the farm's instance storage: current block, pause flag, and token. */
export async function readFarm(chain: Chain, farm: string): Promise<FarmState> {
  const entry = await chain.server.getContractData(farm, xdr.ScVal.scvLedgerKeyContractInstance());
  const data = entry.val.type === "contractData" ? entry.val.contractData : null;
  const instance = data?.val.type === "scvContractInstance" ? data.val.instance : null;
  if (!instance) throw new Error("The KALE farm can't be read.");
  const values = new Map<string, unknown>();
  for (const item of instance.storage ?? []) {
    const key = native(item.key);
    if (Array.isArray(key) && typeof key[0] === "string") values.set(key[0], native(item.val));
  }
  const block = values.get("FarmBlock") as { timestamp: bigint } | undefined;
  const asset = values.get("HomesteadAsset");
  if (!block || typeof asset !== "string") throw new Error("The KALE farm is not set up.");
  return {
    index: Number(values.get("FarmIndex") ?? 0),
    blockOpenedAt: Number(block.timestamp),
    paused: values.get("FarmPaused") === true,
    asset,
  };
}

async function temporary(chain: Chain, farm: string, key: xdr.ScVal): Promise<unknown | null> {
  try {
    const entry = await chain.server.getContractData(farm, key, rpc.Durability.Temporary);
    const data = entry.val.type === "contractData" ? entry.val.contractData : null;
    return data ? native(data.val) : null;
  } catch {
    // Missing or evicted.
    return null;
  }
}

/** The entropy that the proof of work for block `index` must use. Null when the block does not exist. */
export async function readBlockEntropy(chain: Chain, farm: string, index: number): Promise<Uint8Array | null> {
  const block = (await temporary(chain, farm, vec([symbol("Block"), u32(index)]))) as { entropy: Uint8Array } | null;
  return block ? Uint8Array.from(block.entropy) : null;
}

/** The farmer's pail in block `index`. Null when the farmer did not plant there, or after harvest. */
export async function readPail(chain: Chain, farm: string, farmer: string, index: number): Promise<Pail | null> {
  const pail = (await temporary(chain, farm, vec([symbol("Pail"), address(farmer), u32(index)]))) as {
    sequence: number;
    stake: bigint;
    gap?: number | null;
    zeros?: number | null;
  } | null;
  if (!pail) return null;
  return {
    sequence: Number(pail.sequence),
    stake: BigInt(pail.stake),
    gap: pail.gap == null ? null : Number(pail.gap),
    zeros: pail.zeros == null ? null : Number(pail.zeros),
  };
}

/** The last 32 bytes of the farmer's address XDR. The farm hashes these. */
export function farmerTail(farmer: string): Uint8Array {
  const raw = xdr.ScVal.scvAddress(Address.fromString(farmer).toScAddress()).toXdr();
  return Uint8Array.from(raw.slice(raw.length - 32));
}

export const plantArgs = (farmer: string, amount = 0n) => [address(farmer), i128(amount)];
export const workArgs = (farmer: string, hash: Uint8Array, nonce: bigint) => [
  address(farmer),
  bytes(hash),
  xdr.ScVal.scvU64(nonce),
];
export const harvestArgs = (farmer: string, index: number) => [address(farmer), u32(index)];
