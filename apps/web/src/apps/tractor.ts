/**
 * The cloud tractor: the backend farms KALE for this wallet while the phone is locked.
 * It uses its own key. The owner allows that key once, with one rule: calls to the KALE farm only.
 * The account enforces it, so the backend can't move any XLM or KALE.
 */
import {
  APP_RULE_DAYS,
  LEDGERS_PER_DAY,
  type RuleInput,
  addRuleArgs,
  addRulesArgs,
  readRules,
  removeRuleArgs,
  removeRulesArgs,
} from "@agent-wallet/core";
import { Keypair, hash } from "@stellar/stellar-sdk";
import { create } from "zustand";
import { OZ } from "../config";
import { sessionKey } from "../signer";
import { api, chain, dep } from "../wallet/services";
import { ownerSend, plainError, useWallet } from "../wallet/store";
import { KALE_FARM } from "./kale";

export interface CloudStatus {
  /** How often it runs, in words. */
  schedule: string;
  enrolled: boolean;
  enabled: boolean;
  publicKey: string | null;
  rounds: number;
  /** KALE harvested by the tractor, in stroops. */
  harvested: string;
  lastRun: string | null;
  lastNote: string | null;
  recent: { block: number; zeros: number | null; reward: string | null; harvestedAt: string | null }[];
}

interface CloudState {
  /** Null until read, or when the server has no cloud tractor. */
  status: CloudStatus | null;
  /** What it is doing now, in words. */
  busy: string | null;
  error: string | null;
}

export const useCloud = create<CloudState>(() => ({ status: null, busy: null, error: null }));

const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const sameKey = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

export async function refreshCloud(): Promise<void> {
  const { account } = useWallet.getState();
  if (!account || !KALE_FARM) return;
  try {
    useCloud.setState({ status: await api<CloudStatus>(`/tractor/${account}`) });
  } catch {
    // The server has no database or no tractor secret. The switch stays hidden.
    useCloud.setState({ status: null });
  }
}

/** True when the account already allows this cloud key on the farm, and the rule has not expired. */
async function allowed(account: string, publicKey: string): Promise<boolean> {
  const key = Keypair.fromPublicKey(publicKey).rawPublicKey();
  const [rules, latest] = await Promise.all([readRules(chain, account), chain.latestLedger()]);
  return rules.some(
    (rule) =>
      rule.contextType.kind === "callContract" &&
      rule.contextType.contract === KALE_FARM &&
      (rule.validUntil === null || rule.validUntil > latest) &&
      rule.signers.some((signer) => sameKey(signer.key, key)),
  );
}

/**
 * Turns the cloud tractor on. The first time, the owner approves one rule for the cloud key.
 * Returns a plain sentence about what happened.
 */
export async function turnOnCloud(): Promise<string> {
  const { account } = useWallet.getState();
  if (!account || !KALE_FARM || !dep) throw new Error("KALE Farm is not available here.");
  useCloud.setState({ busy: "Setting up KaleFail Tractor…", error: null });
  try {
    const { publicKey } = await api<{ publicKey: string }>("/tractor/enroll", {
      method: "POST",
      body: JSON.stringify({ account }),
    });
    if (!(await allowed(account, publicKey))) {
      useCloud.setState({ busy: "Approve KaleFail Tractor in your wallet…" });
      const rule: RuleInput = {
        contextType: { kind: "callContract", contract: KALE_FARM },
        // Not an "app:" name, so the app list does not show it as an installed app.
        name: `trc:${publicKey.slice(1, 13).toLowerCase()}`,
        validUntil: (await chain.latestLedger()) + APP_RULE_DAYS * LEDGERS_PER_DAY,
        signers: [{ verifier: OZ.ed25519Verifier, key: Keypair.fromPublicKey(publicKey).rawPublicKey() }],
        policies: new Map(),
      };
      const sim =
        dep.account === "stock"
          ? await chain.simulate(account, "add_context_rule", addRuleArgs(rule))
          : await chain.simulate(account, "add_context_rules", addRulesArgs([rule]));
      const { hash: tx } = await ownerSend(sim);
      useWallet.getState().log({ kind: "installed", text: "Allowed KaleFail Tractor (KALE Farm only)", hash: tx });
    }
    const status = await api<CloudStatus>("/tractor/start", { method: "POST", body: JSON.stringify({ account }) });
    useCloud.setState({ status });
    return `KaleFail Tractor is on. It runs ${status.schedule} and farms one block each time, even when the phone is locked.`;
  } catch (err) {
    const message = plainError(err);
    useCloud.setState({ error: message });
    throw new Error(message);
  } finally {
    useCloud.setState({ busy: null });
  }
}

/**
 * Turns the cloud tractor off. The request is signed by this device's agent key, which the account trusts.
 * A device whose key the account doesn't trust (on iPhone, the Home Screen app has its own storage and key)
 * can't sign it. There the owner removes the tractor's rule instead, and the server sees it is gone.
 */
export async function turnOffCloud(): Promise<string> {
  const { account } = useWallet.getState();
  if (!account) throw new Error("No wallet.");
  useCloud.setState({ busy: "Turning KaleFail Tractor off…", error: null });
  try {
    const [key, rules] = await Promise.all([sessionKey(), readRules(chain, account)]);
    if (!rules.some((rule) => rule.signers.some((signer) => sameKey(signer.key, key.signer.key)))) {
      const publicKey = useCloud.getState().status?.publicKey;
      const tractorKey = publicKey ? Keypair.fromPublicKey(publicKey).rawPublicKey() : null;
      const ids = rules
        .filter((rule) => tractorKey && rule.signers.some((signer) => sameKey(signer.key, tractorKey)))
        .map((rule) => rule.id);
      if (ids.length > 0) {
        useCloud.setState({ busy: "Approve it in your wallet to turn KaleFail Tractor off…" });
        let tx = "";
        if (dep?.account === "stock") {
          for (const id of ids) tx = (await ownerSend(await chain.simulate(account, "remove_context_rule", removeRuleArgs(id)))).hash;
        } else {
          tx = (await ownerSend(await chain.simulate(account, "remove_context_rules", removeRulesArgs(ids)))).hash;
        }
        useWallet.getState().log({ kind: "removed", text: "Removed KaleFail Tractor's permission", hash: tx });
      }
      const status = await api<CloudStatus>("/tractor/stop", { method: "POST", body: JSON.stringify({ account, revoked: true }) });
      useCloud.setState({ status });
      return "KaleFail Tractor is off, and its permission is removed from your wallet. To turn it on again, you approve it once more.";
    }
    const timestamp = Date.now();
    const digest = hash(new TextEncoder().encode(`woxie:tractor:stop:${account}:${timestamp}`));
    const signature = await key.sign(Uint8Array.from(digest));
    const status = await api<CloudStatus>("/tractor/stop", {
      method: "POST",
      body: JSON.stringify({ account, key: hex(key.signer.key), timestamp, signature: hex(signature) }),
    });
    useCloud.setState({ status });
    return "KaleFail Tractor is off. Its permission stays on the account until it expires or you remove it.";
  } catch (err) {
    const message = plainError(err);
    useCloud.setState({ error: message });
    throw new Error(message);
  } finally {
    useCloud.setState({ busy: null });
  }
}
