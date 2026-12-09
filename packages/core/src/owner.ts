import type { xdr } from "@stellar/stellar-sdk";
import type { Chain, Simulation } from "./chain.js";
import { OWNER_RULE_ID } from "./network.js";
import type { RelayResult } from "./relayer.js";

/**
 * The one interface the rest of the app uses for the account owner.
 * Swap the implementation without touching other code:
 *  - "passkey": a passkey on the device;
 *  - "device-key": an Ed25519 key kept on the device;
 *  - "wallet": a Stellar account the user already has, in Varial or LOBSTR.
 */
export interface OwnerSigner {
  readonly kind: "passkey" | "device-key" | "wallet";
  /** Makes the owner credential if needed and deploys the account. Returns the account address. */
  create(): Promise<{ account: string; hash?: string }>;
  /** Finds a wallet this device already knows, without prompting. Null when there is none. */
  restore(): Promise<{ account: string } | null>;
  /** Asks the user for an existing credential and reconnects to its wallet. Null when there is none. */
  recover(): Promise<{ account: string } | null>;
  /** Authorizes a simulated call as the owner and sends it. The owner rule covers every call in it. */
  send(sim: Simulation): Promise<RelayResult>;
  /** Removes the wallet from this device. The account stays onchain. */
  forget(): Promise<void>;
}

/** Signs one auth entry as the owner. Passkeys and device keys work this way. */
export type OwnerEntrySigner = (
  entry: xdr.SorobanAuthorizationEntry,
  ruleIds: number[],
  expiration: number,
) => Promise<xdr.SorobanAuthorizationEntry>;

/** `send` for owners that sign auth entries: the relayer is the transaction source and pays the fee. */
export function sendWithEntrySigner(
  chain: Chain,
  account: string,
  sim: Simulation,
  sign: OwnerEntrySigner,
): Promise<RelayResult> {
  return chain.authorizeAndRelay(sim, account, (entry, contexts, expiration) =>
    sign(entry, contexts.map(() => OWNER_RULE_ID), expiration),
  );
}
