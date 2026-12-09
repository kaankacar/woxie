/**
 * Post-quantum protection, from the app's side. See packages/core/src/pqAccount.ts for what it is.
 * Only for wallets whose owner is a wallet app, on a network with the ML-DSA verifier.
 */
import {
  type PqStatus,
  addOwnerPqArgs,
  mlDsaKeyFromSeed,
  readPqStatus,
  recoveryEntrySigner,
  recoveryRuleArgs,
  recoverySeed,
  removeOwnerPqArgs,
  removeRecoveryArgs,
  sameKeyData,
} from "@agent-wallet/core";
import { ownerKind } from "../signer";
import { createPqPasskey, forgetPqKey, pqOwnerKey } from "../signer/pqPasskey";
import { chain, dep } from "../wallet/services";
import { ownerSend, useWallet } from "../wallet/store";

export const pqVerifier = (): string | null => dep?.pqVerifier ?? null;

/** True when this wallet can have post-quantum protection. */
export const pqAvailable = (): boolean => pqVerifier() !== null && ownerKind() === "wallet";

const account = () => {
  const value = useWallet.getState().account;
  if (!value) throw new Error("No wallet is open.");
  return value;
};

export async function pqStatus(): Promise<PqStatus | null> {
  const verifier = pqVerifier();
  const wallet = useWallet.getState().account;
  if (!verifier || !wallet || ownerKind() !== "wallet") return null;
  return readPqStatus(chain, wallet, verifier);
}

/** Step 1: the passkey. Returns when its post-quantum key is ready. */
export async function preparePasskey(): Promise<void> {
  await createPqPasskey(account());
}

/** Uses the passkey this device made before, instead of a new one. */
export async function useExistingPasskey(): Promise<void> {
  await pqOwnerKey(account());
}

/** True when this device made a protection passkey for this wallet before. */
export function hasPasskey(): boolean {
  try {
    return localStorage.getItem(`woxie:pq-credential:${account()}`) !== null;
  } catch {
    return false;
  }
}

/** True when the words are the code of this wallet's recovery rule. */
export function isThisWalletsCode(words: string, ruleKey: Uint8Array): boolean {
  try {
    return sameKeyData(mlDsaKeyFromSeed(recoverySeed(words, account())).keyData, ruleKey);
  } catch {
    return false;
  }
}

/** A setup stopped after the first approval: removes the recovery rule (the wallet app approves). */
export async function removeRecoveryRule(progress: (text: string) => void): Promise<void> {
  const wallet = account();
  const status = await readPqStatus(chain, wallet, pqVerifier()!);
  if (status.enabled) throw new Error("Turn the protection off first.");
  if (!status.recovery) return;
  progress("Approve in your wallet app…");
  await ownerSend(await chain.simulate(wallet, "remove_context_rule", removeRecoveryArgs(status.recovery.ruleId)));
}

/**
 * Step 2: two owner calls, each approved in the wallet app. First the recovery rule, so an
 * interrupted setup never leaves the wallet with a passkey and no recovery. Then the passkey's key
 * joins the owner rule; from then on, every owner action needs both.
 */
export async function turnOnPq(recoveryWords: string, progress: (text: string) => void): Promise<void> {
  const wallet = account();
  const verifier = pqVerifier()!;
  const ownerKey = await pqOwnerKey(wallet);
  const recoveryKey = mlDsaKeyFromSeed(recoverySeed(recoveryWords, wallet));
  let status = await readPqStatus(chain, wallet, verifier);
  if (status.recovery && !sameKeyData(status.recovery.signer.key, recoveryKey.keyData)) {
    progress("Approve in your wallet app: removing an old recovery code…");
    await ownerSend(await chain.simulate(wallet, "remove_context_rule", removeRecoveryArgs(status.recovery.ruleId)));
    status = await readPqStatus(chain, wallet, verifier);
  }
  if (!status.recovery) {
    progress("Approve 1 of 2 in your wallet app: the recovery code…");
    await ownerSend(await chain.simulate(wallet, "add_context_rule", recoveryRuleArgs(verifier, recoveryKey)));
  }
  if (!status.enabled) {
    progress("Approve 2 of 2 in your wallet app: the passkey's post-quantum key…");
    await ownerSend(await chain.simulate(wallet, "add_signer", addOwnerPqArgs(verifier, ownerKey)));
  }
}

/** Turns it off as the owner: the wallet app and the passkey both approve, twice. */
export async function turnOffPq(progress: (text: string) => void): Promise<void> {
  const wallet = account();
  const status = await readPqStatus(chain, wallet, pqVerifier()!);
  if (status.owner) {
    progress("Approve 1 of 2 in your wallet app, then use your passkey…");
    await ownerSend(await chain.simulate(wallet, "remove_signer", removeOwnerPqArgs(status.owner.signerId)));
  }
  if (status.recovery) {
    progress("Approve 2 of 2 in your wallet app…");
    await ownerSend(await chain.simulate(wallet, "remove_context_rule", removeRecoveryArgs(status.recovery.ruleId)));
  }
  forgetPqKey(wallet);
}

/** For a lost passkey: the recovery code alone takes the protection off. Nothing to approve in the wallet app. */
export async function recoverPq(recoveryWords: string, progress: (text: string) => void): Promise<void> {
  const wallet = account();
  const verifier = pqVerifier()!;
  const status = await readPqStatus(chain, wallet, verifier);
  if (!status.recovery) throw new Error("This wallet has no recovery code.");
  const recoveryKey = mlDsaKeyFromSeed(recoverySeed(recoveryWords, wallet));
  if (!sameKeyData(status.recovery.signer.key, recoveryKey.keyData)) throw new Error("That is not this wallet's recovery code.");
  const signer = recoveryEntrySigner(chain, status.recovery.ruleId, verifier, recoveryKey);
  if (status.owner) {
    progress("Removing the passkey's key from the owner…");
    await chain.authorizeAndRelay(await chain.simulate(wallet, "remove_signer", removeOwnerPqArgs(status.owner.signerId)), wallet, signer);
  }
  progress("Removing the recovery code…");
  await chain.authorizeAndRelay(await chain.simulate(wallet, "remove_context_rule", removeRecoveryArgs(status.recovery.ruleId)), wallet, signer);
  forgetPqKey(wallet);
}
