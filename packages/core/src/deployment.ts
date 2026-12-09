import mainnet from "../../../deployment/mainnet.json" with { type: "json" };
import testnet from "../../../deployment/testnet.json" with { type: "json" };
import type { NetworkId } from "./network.js";

/**
 * Which account contract the wallets of a network run.
 *  - "agent": our wrapper. It adds batch install and an onchain guard on the owner rule.
 *  - "stock": the OpenZeppelin v0.8.0 example account. It is already on the network, so nothing
 *    is uploaded. Each app rule takes its own owner approval, and the owner rule has no onchain guard.
 */
export type AccountContract = "agent" | "stock";

/** What the wallet uses on one network. Written by `pnpm deploy:<network>` or by hand for mainnet. */
export interface Deployment {
  network: NetworkId;
  deployedAt: string;
  account: AccountContract;
  /** Wasm hash of the account contract. Every wallet is an instance of it. */
  accountWasmHash: string;
  /** Recipient policy: payments under an app's token rule may only go to that app. Null where apps can't take payments. */
  recipientPolicy: string | null;
  /** Stake policy: an agent key may burn a token from the wallet up to a limit, and do nothing else with it. */
  stakePolicy: string | null;
  /** Tip jar for tests. The wallet does not list it. Testnet only. */
  tipJar: string | null;
  /** Contracts of the listed apps: slug to contract address. Some are ours, some belong to other teams. */
  apps?: Record<string, string>;
  /** A second tip jar that no wallet installs. Tests use it. Testnet only. */
  otherTipJar: string | null;
  /** ML-DSA-65 verifier (contracts/ml-dsa-verifier) for post-quantum protection. Null where it is not deployed. */
  pqVerifier: string | null;
  /** Admin of our sample contracts. */
  deployer: string | null;
}

const records: Record<NetworkId, unknown> = { testnet, mainnet };

/** Throws when the wallet is not set up on that network. */
export function deployment(network: NetworkId = "testnet"): Deployment {
  const value = records[network] as Partial<Deployment>;
  if (!value.accountWasmHash || !value.deployedAt) {
    throw new Error(`The wallet is not set up on ${network}.`);
  }
  return {
    recipientPolicy: null,
    stakePolicy: null,
    tipJar: null,
    otherTipJar: null,
    pqVerifier: null,
    deployer: null,
    ...value,
    account: value.account ?? "agent",
  } as Deployment;
}

export function isDeployed(network: NetworkId = "testnet"): boolean {
  try {
    deployment(network);
    return true;
  } catch {
    return false;
  }
}
