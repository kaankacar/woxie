import { xdr } from "@stellar/stellar-sdk";
import type { Chain } from "./chain.js";
import { ChainError } from "./errors.js";
import {
  type ContextType,
  type ExternalSigner,
  type RuleInput,
  address,
  addressMap,
  contextTypeScVal,
  ruleInputScVal,
  signerScVal,
  string,
  u32,
  vec,
} from "./scval.js";

/** A context rule as stored on the account. */
export interface OnchainRule {
  id: number;
  contextType: ContextType | { kind: "other" };
  name: string;
  /** External signers: passkeys, device keys, agent session keys. */
  signers: ExternalSigner[];
  /** The account's id for each external signer, in the same order. `remove_signer` takes it. */
  signerIds: number[];
  /** Delegated signers: Stellar accounts, such as a G address in Varial or LOBSTR. */
  delegates: string[];
  policies: string[];
  validUntil: number | null;
}

const MAX_RULE_PROBES = 256;
const PROBE_BATCH = 8;

function parseRule(native: Record<string, unknown>): OnchainRule {
  const type = native.context_type as unknown[];
  let contextType: OnchainRule["contextType"] = { kind: "other" };
  if (type[0] === "Default") contextType = { kind: "default" };
  if (type[0] === "CallContract") contextType = { kind: "callContract", contract: String(type[1]) };

  const signers: ExternalSigner[] = [];
  const signerIds: number[] = [];
  const delegates: string[] = [];
  const ids = (native.signer_ids as unknown[] | undefined) ?? [];
  (native.signers as unknown[][]).forEach((signer, i) => {
    if (signer[0] === "External") {
      signers.push({ verifier: String(signer[1]), key: signer[2] as Uint8Array });
      signerIds.push(Number(ids[i]));
    }
    if (signer[0] === "Delegated") delegates.push(String(signer[1]));
  });
  return {
    id: Number(native.id),
    contextType,
    name: String(native.name),
    signers,
    signerIds,
    delegates,
    policies: (native.policies as unknown[]).map(String),
    validUntil: native.valid_until == null ? null : Number(native.valid_until),
  };
}

/** Reads one rule. Returns null when the id is not in use. */
export async function readRule(chain: Chain, wallet: string, id: number): Promise<OnchainRule | null> {
  try {
    return parseRule(await chain.read<Record<string, unknown>>(wallet, "get_context_rule", [u32(id)]));
  } catch (err) {
    if (err instanceof ChainError && err.code === 3000) return null;
    throw err;
  }
}

/**
 * Reads every active rule of an account.
 * The contract has no iterator, but it reports how many rules are active.
 * Ids only grow, so this probes upward until it has found that many.
 */
export async function readRules(chain: Chain, wallet: string): Promise<OnchainRule[]> {
  const count = await chain.read<number>(wallet, "get_context_rules_count");
  const rules: OnchainRule[] = [];
  for (let start = 0; rules.length < count && start < MAX_RULE_PROBES; start += PROBE_BATCH) {
    const ids = Array.from({ length: PROBE_BATCH }, (_, i) => start + i);
    const batch = await Promise.all(ids.map((id) => readRule(chain, wallet, id)));
    for (const rule of batch) if (rule) rules.push(rule);
  }
  return rules;
}

/** Arguments of `add_context_rules(rules)` on our account contract. */
export function addRulesArgs(rules: RuleInput[]): xdr.ScVal[] {
  return [vec(rules.map(ruleInputScVal))];
}

/** Arguments of `remove_context_rules(ids)` on our account contract. */
export function removeRulesArgs(ids: number[]): xdr.ScVal[] {
  return [vec(ids.map(u32))];
}

/** Arguments of `add_context_rule(context_type, name, valid_until, signers, policies)` on the stock OpenZeppelin account. */
export function addRuleArgs(rule: RuleInput): xdr.ScVal[] {
  return [
    contextTypeScVal(rule.contextType),
    string(rule.name),
    rule.validUntil === null ? xdr.ScVal.scvVoid() : u32(rule.validUntil),
    vec(rule.signers.map(signerScVal)),
    addressMap(rule.policies),
  ];
}

/** Arguments of `remove_context_rule(id)` on the stock OpenZeppelin account. */
export const removeRuleArgs = (id: number): xdr.ScVal[] => [u32(id)];

/** Rolling-window state of the OpenZeppelin spending-limit policy for one rule. */
export interface Allowance {
  limit: bigint;
  spent: bigint;
  remaining: bigint;
  periodLedgers: number;
}

export async function readAllowance(
  chain: Chain,
  spendingLimitPolicy: string,
  wallet: string,
  ruleId: number,
  latestLedger: number,
): Promise<Allowance> {
  const data = await chain.read<{
    spending_limit: bigint;
    period_ledgers: number;
    spending_history: { amount: bigint; ledger_sequence: number }[];
  }>(spendingLimitPolicy, "get_spending_limit_data", [u32(ruleId), address(wallet)]);
  // The stored total is only refreshed when a payment is checked. Recount the live window here.
  const windowStart = latestLedger - Number(data.period_ledgers);
  const spent = data.spending_history
    .filter((entry) => Number(entry.ledger_sequence) > windowStart)
    .reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
  const limit = BigInt(data.spending_limit);
  return { limit, spent, remaining: limit > spent ? limit - spent : 0n, periodLedgers: Number(data.period_ledgers) };
}

/** What the stake policy still allows in its current window, in token units. */
export async function readStakeRemaining(chain: Chain, stakePolicy: string, wallet: string, ruleId: number): Promise<bigint> {
  return BigInt(await chain.read<bigint>(stakePolicy, "remaining", [u32(ruleId), address(wallet)]));
}
