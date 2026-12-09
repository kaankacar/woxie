import { readRule } from "./account.js";
import type { Chain } from "./chain.js";
import { OWNER_RULE_ID } from "./network.js";

/** What must be true of an account before the wallet treats it as the user's own. */
export interface ExpectedOwner {
  /** Wasm hash of our account contract. */
  accountWasmHash: string;
  /** The single External signer on the owner rule, or null. */
  external?: { verifier: string; key: Uint8Array } | null;
  /** The single Delegated signer on the owner rule, or null. */
  delegate?: string | null;
  /**
   * The ML-DSA verifier of post-quantum protection. A delegate owner rule may then also hold one
   * signer on it: the owner's second, post-quantum key.
   */
  pqVerifier?: string | null;
}

export type OwnershipCheck = "owned" | "missing" | "foreign";

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/**
 * Checks an account found at a predicted address.
 * The address of a wallet follows from a public deployer key and a salt, so anyone can
 * deploy something there first. An account only counts as the user's when it runs our
 * code and its owner rule holds exactly the expected signer, with no policy and no expiry.
 */
export async function checkOwnership(chain: Chain, account: string, expected: ExpectedOwner): Promise<OwnershipCheck> {
  const wasm = await chain.contractWasmHash(account);
  if (wasm === null) return "missing";
  if (wasm !== expected.accountWasmHash.toLowerCase()) return "foreign";

  const rule = await readRule(chain, account, OWNER_RULE_ID).catch(() => null);
  if (!rule || rule.contextType.kind !== "default" || rule.validUntil !== null || rule.policies.length > 0) return "foreign";

  if (expected.delegate) {
    if (rule.delegates.length !== 1 || rule.delegates[0] !== expected.delegate) return "foreign";
    if (rule.signers.length === 0) return "owned";
    // Post-quantum protection: exactly one more signer, a 32-byte key hash on our ML-DSA verifier.
    const [signer] = rule.signers;
    return rule.signers.length === 1 && !!expected.pqVerifier && signer.verifier === expected.pqVerifier && signer.key.length === 32
      ? "owned"
      : "foreign";
  }
  if (expected.external) {
    const [signer] = rule.signers;
    return rule.delegates.length === 0 &&
      rule.signers.length === 1 &&
      signer.verifier === expected.external.verifier &&
      sameBytes(signer.key, expected.external.key)
      ? "owned"
      : "foreign";
  }
  return "foreign";
}
