import type { xdr } from "@stellar/stellar-sdk";
import type { OnchainRule } from "./account.js";
import type { AuthContext } from "./auth.js";
import { type AppManifest, isFreeApp } from "./manifest.js";
import { APP_RULE_DAYS, LEDGERS_PER_DAY, OWNER_RULE_ID } from "./network.js";
import { type ExternalSigner, type RuleInput, recipientParams, spendingLimitParams, stakeParams } from "./scval.js";

export interface PolicyAddresses {
  spendingLimit: string;
  /** Null on a network where apps can't take payments. */
  recipient: string | null;
}

/** Everything the owner approves when installing one app. Built only from the manifest. */
export interface InstallPlan {
  manifest: AppManifest;
  rules: RuleInput[];
  /** Ledger after which the permission stops working. */
  validUntil: number;
  limit: bigint;
  periodLedgers: number;
}

const ID_CHARS = 12;
/** Rule names carry the app id, so a device can rebuild its app list from the chain. Max 20 bytes. */
export const appRuleName = (manifestId: string) => `app:${manifestId.slice(0, ID_CHARS)}`;
export const payRuleName = (manifestId: string) => `pay:${manifestId.slice(0, ID_CHARS)}`;
export const stakeRuleName = (manifestId: string) => `stk:${manifestId.slice(0, ID_CHARS)}`;

/**
 * A stake rule for an installed app: the agent key may burn `token` from the wallet, up to
 * `limit` per window, through the stake policy. Nothing else with that token. KALE Farm burns
 * the stake inside `plant`.
 */
export function buildStakeRule(options: {
  manifestId: string;
  token: string;
  limit: bigint;
  periodLedgers: number;
  agent: ExternalSigner;
  stakePolicy: string;
  latestLedger: number;
}): RuleInput {
  if (options.limit <= 0n) throw new InstallError("The stake limit must be more than zero.");
  return {
    contextType: { kind: "callContract", contract: options.token },
    name: stakeRuleName(options.manifestId),
    validUntil: options.latestLedger + APP_RULE_DAYS * LEDGERS_PER_DAY,
    signers: [options.agent],
    policies: new Map([[options.stakePolicy, stakeParams(options.limit, options.periodLedgers)]]),
  };
}

export class InstallError extends Error {}

/**
 * Turns a manifest into the context rules the account will hold:
 *  - one rule per app contract, so the agent key may call it;
 *  - one rule on the token, with the spending limit and a recipient policy that
 *    only lets payments go to the app's contracts. A free app gets no token rule,
 *    so the agent can't move any token for it.
 * A manifest can describe calls. It can't widen what these rules allow.
 */
export function buildInstallPlan(options: {
  manifest: AppManifest;
  wallet: string;
  agent: ExternalSigner;
  latestLedger: number;
  policies: PolicyAddresses;
  /** Contracts that must never be an app: verifiers, policies, the wallet itself. */
  reserved: string[];
}): InstallPlan {
  const { manifest, wallet, agent, latestLedger, policies } = options;
  const forbidden = new Set([wallet, manifest.limit.token, policies.spendingLimit, ...options.reserved]);
  if (policies.recipient) forbidden.add(policies.recipient);
  for (const contract of manifest.contracts) {
    if (forbidden.has(contract)) {
      throw new InstallError("This app lists a contract it may not control (the wallet, a token, or a system contract).");
    }
  }

  const validUntil = latestLedger + APP_RULE_DAYS * LEDGERS_PER_DAY;
  const limit = BigInt(manifest.limit.amount);
  const periodLedgers = manifest.limit.periodDays * LEDGERS_PER_DAY;

  const rules: RuleInput[] = manifest.contracts.map((contract) => ({
    contextType: { kind: "callContract", contract },
    name: appRuleName(manifest.id),
    validUntil,
    signers: [agent],
    policies: new Map<string, xdr.ScVal>(),
  }));
  if (!isFreeApp(manifest)) {
    if (!policies.recipient) throw new InstallError("Apps can't take payments on this network yet.");
    rules.push({
      contextType: { kind: "callContract", contract: manifest.limit.token },
      name: payRuleName(manifest.id),
      validUntil,
      signers: [agent],
      policies: new Map([
        [policies.spendingLimit, spendingLimitParams(limit, periodLedgers)],
        [policies.recipient, recipientParams(manifest.contracts)],
      ]),
    });
  }

  return { manifest, rules, validUntil, limit, periodLedgers };
}

/** An app as found on the account: its rules, grouped by the id in their names. */
export interface InstalledApp {
  /** First characters of the manifest id, from the rule names. */
  idPrefix: string;
  /** Contract address to the rule that lets the agent call it. */
  contractRules: Map<string, number>;
  /** The token rule that carries the spending limit. */
  payRule: { id: number; token: string } | null;
  /** The rule that lets the agent stake (burn) a token through the stake policy. */
  stakeRule: { id: number; token: string } | null;
  validUntil: number | null;
  /** Session keys that may use these rules. */
  agentKeys: Uint8Array[];
  ruleIds: number[];
}

/** Groups the account's rules into installed apps. The owner rule is never part of an app. */
export function installedApps(rules: OnchainRule[]): InstalledApp[] {
  const apps = new Map<string, InstalledApp>();
  for (const rule of rules) {
    if (rule.id === OWNER_RULE_ID || rule.contextType.kind !== "callContract") continue;
    const match = /^(app|pay|stk):([0-9a-f]+)$/.exec(rule.name);
    if (!match) continue;
    const [, kind, idPrefix] = match;
    const app = apps.get(idPrefix) ?? {
      idPrefix,
      contractRules: new Map<string, number>(),
      payRule: null,
      stakeRule: null,
      validUntil: rule.validUntil,
      agentKeys: [],
      ruleIds: [],
    };
    if (kind === "app") app.contractRules.set(rule.contextType.contract, rule.id);
    else if (kind === "pay") app.payRule = { id: rule.id, token: rule.contextType.contract };
    else app.stakeRule = { id: rule.id, token: rule.contextType.contract };
    app.ruleIds.push(rule.id);
    for (const signer of rule.signers) app.agentKeys.push(signer.key);
    apps.set(idPrefix, app);
  }
  return [...apps.values()];
}

export const matchesManifest = (app: InstalledApp, manifest: AppManifest) => manifest.id.startsWith(app.idPrefix);

/**
 * Picks the rule id for each call in an auth entry, using one installed app.
 * Returns null when a call is not covered: the owner must approve that action instead.
 */
export function ruleIdsFor(app: InstalledApp, contexts: AuthContext[]): number[] | null {
  const ids: number[] = [];
  for (const context of contexts) {
    const contractRule = app.contractRules.get(context.contract);
    if (contractRule !== undefined) ids.push(contractRule);
    else if (app.payRule && context.contract === app.payRule.token && context.fn !== "burn") ids.push(app.payRule.id);
    else if (app.stakeRule && context.contract === app.stakeRule.token) ids.push(app.stakeRule.id);
    else return null;
  }
  return ids;
}
