import { StrKey, hash } from "@stellar/stellar-sdk";
import { NETWORKS, type NetworkConfig } from "./network.js";

/**
 * What an app publishes. The shape is flat and hash-addressed so the same record
 * can move to an onchain registry later without changes.
 */
export interface AppManifest {
  /** sha256 of the canonical content, hex. Not chosen by the publisher. */
  id: string;
  name: string;
  description?: string;
  /** Contracts the agent may call. Token payments may only go to these. */
  contracts: string[];
  /** Markdown that tells the agent what it can do here. Untrusted input. */
  skillUrl: string;
  /** What the app asks to spend. */
  limit: {
    /** Token contract. v1 accepts only native XLM of the manifest's network. */
    token: string;
    /** Stroops, as a decimal string. "0" means the app takes no payments: the agent gets no token rule. */
    amount: string;
    /** Length of the rolling window, in days. */
    periodDays: number;
  };
  /** Always false for open submissions. */
  verified: boolean;
  createdAt: string;
  /** Listed apps only: an emoji for the app tile. */
  icon?: string;
  /** Listed apps only: a group in the app list, such as "Games". */
  category?: string;
  /** Listed apps only: requests a user can tap to ask the agent. */
  examples?: string[];
}

/** True when the app takes no payments. Its install adds no token rule. */
export const isFreeApp = (manifest: Pick<AppManifest, "limit">) => BigInt(manifest.limit.amount) === 0n;

export type ManifestInput = Omit<AppManifest, "id" | "verified" | "createdAt"> &
  Partial<Pick<AppManifest, "verified" | "createdAt">>;

export const MANIFEST_LIMITS = {
  maxName: 40,
  maxDescription: 200,
  maxContracts: 4,
  maxPeriodDays: 30,
  /** 10,000 XLM. A guard against typos, not a policy. */
  maxAmountStroops: 100_000_000_000n,
} as const;

export class ManifestError extends Error {}

function fail(message: string): never {
  throw new ManifestError(message);
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The id covers everything the user approves. Changing any of it makes a different app. */
export function manifestId(input: Pick<AppManifest, "name" | "contracts" | "skillUrl" | "limit">): string {
  const canonical = JSON.stringify({
    name: input.name,
    contracts: [...input.contracts].sort(),
    skillUrl: input.skillUrl,
    limit: { token: input.limit.token, amount: input.limit.amount, periodDays: input.limit.periodDays },
  });
  return toHex(hash(new TextEncoder().encode(canonical)));
}

/** Checks a submitted manifest and returns the normalized record. Throws `ManifestError`. */
export function validateManifest(
  raw: unknown,
  now: Date = new Date(),
  network: NetworkConfig = NETWORKS.testnet,
): AppManifest {
  const input = (raw ?? {}) as Record<string, unknown>;

  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > MANIFEST_LIMITS.maxName) fail(`Name is required, at most ${MANIFEST_LIMITS.maxName} characters.`);

  const description = typeof input.description === "string" ? input.description.trim() : "";
  if (description.length > MANIFEST_LIMITS.maxDescription) fail("Description is too long.");

  const contracts = Array.isArray(input.contracts) ? input.contracts.map((c) => String(c).trim()) : [];
  if (contracts.length === 0 || contracts.length > MANIFEST_LIMITS.maxContracts) {
    fail(`Give 1 to ${MANIFEST_LIMITS.maxContracts} contract addresses.`);
  }
  if (new Set(contracts).size !== contracts.length) fail("Contract addresses must be different.");
  for (const contract of contracts) {
    if (!StrKey.isValidContract(contract)) fail(`Not a contract address: ${contract}`);
  }

  const skillUrl = typeof input.skillUrl === "string" ? input.skillUrl.trim() : "";
  let parsed: URL;
  try {
    parsed = new URL(skillUrl);
  } catch {
    fail("skill.md URL is not a valid URL.");
  }
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") fail("skill.md URL must use https.");

  const limit = (input.limit ?? {}) as Record<string, unknown>;
  const token = typeof limit.token === "string" ? limit.token : network.nativeToken;
  if (token !== network.nativeToken) fail("Only XLM limits are supported.");
  let amount: bigint;
  try {
    amount = BigInt(String(limit.amount));
  } catch {
    fail("Limit amount must be a whole number of stroops.");
  }
  // Zero is allowed: the app takes no payments.
  if (amount < 0n || amount > MANIFEST_LIMITS.maxAmountStroops) fail("Limit amount is out of range.");
  const periodDays = Number(limit.periodDays);
  if (!Number.isInteger(periodDays) || periodDays < 1 || periodDays > MANIFEST_LIMITS.maxPeriodDays) {
    fail(`Limit period must be 1 to ${MANIFEST_LIMITS.maxPeriodDays} days.`);
  }

  // A token contract is never an app. A rule on it without a spending limit would be unlimited.
  if (contracts.includes(token)) fail("A token contract can't be listed as an app contract.");

  const body = { name, contracts, skillUrl, limit: { token, amount: amount.toString(), periodDays } };
  return {
    id: manifestId(body),
    ...body,
    ...(description ? { description } : {}),
    verified: false,
    createdAt: typeof input.createdAt === "string" ? input.createdAt : now.toISOString(),
  };
}
