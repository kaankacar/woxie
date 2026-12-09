/**
 * Post-quantum protection of a wallet whose owner is a wallet app (Varial, LOBSTR).
 *
 * Turned on, the account has:
 *  - on the owner rule, next to the wallet app's account, a second signer: an ML-DSA-65 key derived
 *    from a passkey. A rule with no policy needs every signer, so each owner action needs both.
 *  - a recovery rule ("pq-recovery") with one signer: an ML-DSA-65 key from a 24-word code. That code
 *    alone controls the wallet. It is there so a lost passkey does not lock the funds in.
 * Turned off, both are removed again. Removing them is an owner action, so it needs both keys too
 * (or the recovery code alone).
 *
 * The agent's app keys and the cloud tractor's key are not changed: the account limits what they can do.
 */
import { type OnchainRule, addRuleArgs, readRule, readRules, removeRuleArgs } from "./account.js";
import { signEntry } from "./auth.js";
import type { Chain, EntrySigner } from "./chain.js";
import { OWNER_RULE_ID } from "./network.js";
import { type MlDsaKey, mlDsaDigestSigner, pqSigner } from "./pq.js";
import { type ExternalSigner, signerScVal, u32 } from "./scval.js";

export const PQ_RECOVERY_RULE = "pq-recovery";

export interface PqStatus {
  /** True when the owner rule holds the post-quantum signer. */
  enabled: boolean;
  /** The owner's post-quantum signer, and the id `remove_signer` takes. */
  owner: { signer: ExternalSigner; signerId: number } | null;
  /** The recovery rule. */
  recovery: { ruleId: number; signer: ExternalSigner } | null;
}

const onVerifier = (rule: OnchainRule, verifier: string) => rule.signers.findIndex((signer) => signer.verifier === verifier);

/** Reads the account's protection. */
export async function readPqStatus(chain: Chain, account: string, verifier: string): Promise<PqStatus> {
  const [ownerRule, rules] = await Promise.all([readRule(chain, account, OWNER_RULE_ID), readRules(chain, account)]);
  let owner: PqStatus["owner"] = null;
  if (ownerRule) {
    const index = onVerifier(ownerRule, verifier);
    if (index >= 0) owner = { signer: ownerRule.signers[index], signerId: ownerRule.signerIds[index] };
  }
  const rule = rules.find(
    (candidate) =>
      candidate.name === PQ_RECOVERY_RULE &&
      candidate.contextType.kind === "default" &&
      candidate.delegates.length === 0 &&
      candidate.signers.length === 1 &&
      candidate.signers[0].verifier === verifier,
  );
  return { enabled: owner !== null, owner, recovery: rule ? { ruleId: rule.id, signer: rule.signers[0] } : null };
}

/** `add_context_rule` arguments for the recovery rule. */
export const recoveryRuleArgs = (verifier: string, recoveryKey: MlDsaKey) =>
  addRuleArgs({
    contextType: { kind: "default" },
    name: PQ_RECOVERY_RULE,
    validUntil: null,
    signers: [pqSigner(verifier, recoveryKey)],
    policies: new Map(),
  });

/** `add_signer` arguments that put the owner's post-quantum key on the owner rule. */
export const addOwnerPqArgs = (verifier: string, ownerKey: MlDsaKey) => [u32(OWNER_RULE_ID), signerScVal(pqSigner(verifier, ownerKey))];

/** `remove_signer` arguments that take it off again. */
export const removeOwnerPqArgs = (signerId: number) => [u32(OWNER_RULE_ID), u32(signerId)];

/** `remove_context_rule` arguments for the recovery rule. */
export const removeRecoveryArgs = (ruleId: number) => removeRuleArgs(ruleId);

/** Signs with the recovery rule alone: every call the entry authorizes goes under that rule. */
export function recoveryEntrySigner(chain: Chain, ruleId: number, verifier: string, recoveryKey: MlDsaKey): EntrySigner {
  return (entry, contexts, expiration) =>
    signEntry(entry, {
      ruleIds: contexts.map(() => ruleId),
      expiration,
      networkPassphrase: chain.networkPassphrase,
      signers: [mlDsaDigestSigner(verifier, recoveryKey)],
    });
}
