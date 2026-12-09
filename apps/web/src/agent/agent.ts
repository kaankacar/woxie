import {
  type AuthContext,
  ChainError,
  type EntrySigner,
  type PlanLine,
  type Simulation,
  authContexts,
  describeContexts,
  entryAddress,
  formatXlm,
  ruleIdsFor,
  signEntry,
  totalPaid,
} from "@agent-wallet/core";
import { contract, scValToNative, xdr } from "@stellar/stellar-sdk";
import { NETWORK } from "../config";
import { sessionKey } from "../signer";
import { api, chain } from "../wallet/services";
import { timeZone, useNotify } from "../notify/notify";
import { type InstalledView, ownerSend, useWallet } from "../wallet/store";

/** A contract call the agent proposes. It is a suggestion until the wallet has checked it. */
export interface Proposal {
  appId: string;
  contract: string;
  function: string;
  args: Record<string, unknown>;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

/** A checked action, ready for the user to confirm. */
export interface PreparedAction {
  appName: string;
  /** What will happen, read from the calls the wallet would sign. */
  lines: PlanLine[];
  /** Stroops leaving the wallet. */
  paid: bigint;
  /**
   * "agent": an installed app's rules cover it, so the session key can sign it.
   * "owner": no rule covers it (or the account refused the agent), so the owner must approve.
   */
  mode: "agent" | "owner";
  /** Why the agent can't do it alone. Set when mode is "owner". */
  blocked: string | null;
  sim: Simulation;
  view: InstalledView;
}

const sessionId = crypto.randomUUID();

export interface AgentAnswer {
  reply: string;
  /** A call that changes something. The user confirms it. */
  proposal: Proposal | null;
  /** A read-only call. The wallet runs it and reports the result back to the agent. */
  read: Proposal | null;
  /** A KALE farming mode to switch to. The wallet does it and reports back. */
  farming: { mode: string } | null;
  /** An alert or reminder to set or remove on this device. The wallet does it and reports back. */
  alert: AlertAction | null;
  /** XLM or KALE to send to the owner's wallet app. The owner approves it there. */
  withdraw: { token: "XLM" | "KALE"; amount: string } | null;
}

export type AlertAction =
  | { action: "set"; alert: unknown; label: string }
  | { action: "cancel"; id: number }
  | { action: "invalid"; reason: string };

/** `tokens`: other tokens the wallet holds, as display text, for example `{ code: "KALE", amount: "12.5" }`. */
export async function askAgent(messages: ChatTurn[], tokens: { code: string; amount: string }[] = []): Promise<AgentAnswer> {
  const { account, balance, installed } = useWallet.getState();
  const notify = useNotify.getState();
  return api("/agent", {
    method: "POST",
    // A request that never returns must not leave the chat waiting forever.
    signal: AbortSignal.timeout(75_000),
    body: JSON.stringify({
      sessionId,
      wallet: account,
      balanceStroops: (balance ?? 0n).toString(),
      tokens,
      // Only apps this device can act in. The backend loads skill.md for these and nothing else.
      apps: installed
        .filter((view) => view.manifest && view.usableHere && (view.expiresInDays ?? 1) > 0)
        .map((view) => ({
          id: view.manifest!.id,
          remainingStroops: view.allowance?.remaining.toString(),
          expiresInDays: view.expiresInDays ?? undefined,
        })),
      messages,
      // Alerts belong to this device. The agent sees them by number so it can remove one.
      alerts: notify.alerts.filter((alert) => alert.active).map((alert) => ({ id: alert.id, label: alert.label })),
      notifications: notify.state,
      timeZone: timeZone(),
    }),
  });
}

const specs = new Map<string, Promise<contract.Spec>>();
function specOf(contractId: string): Promise<contract.Spec> {
  let spec = specs.get(contractId);
  if (!spec) {
    spec = contract.Client.from({ contractId, rpcUrl: NETWORK.rpcUrl, networkPassphrase: NETWORK.passphrase }).then(
      (client) => client.spec,
    );
    specs.set(contractId, spec);
  }
  return spec;
}

/** Whole-number strings become bigints, so the contract's own spec can encode them as integers. */
function normalize(value: unknown): unknown {
  if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
  if (typeof value === "number" && Number.isInteger(value)) return BigInt(value);
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

/** Turns a contract value into text the model can read: big numbers as strings, bytes as hex. */
export function plainValue(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (typeof item === "bigint") return item.toString();
    if (item instanceof Uint8Array) return [...item].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return item;
  });
}

function installedView(call: Proposal): InstalledView {
  const view = useWallet.getState().installed.find((candidate) => candidate.manifest?.id === call.appId);
  if (!view?.manifest || !view.manifest.contracts.includes(call.contract)) throw new Error("That app is not installed.");
  return view;
}

async function encodeArgs(call: Proposal, appName: string): Promise<xdr.ScVal[]> {
  const spec = await specOf(call.contract);
  try {
    return spec.funcArgsToScVals(call.function, normalize(call.args) as Record<string, unknown>);
  } catch {
    throw new Error(`${appName} has no action "${call.function}" with those details.`);
  }
}

/**
 * Runs a read-only call for the agent and returns the result as text.
 * Nothing is signed. A function that needs the wallet's authorization is refused here:
 * it must go through a proposal the user confirms.
 */
export async function readForAgent(call: Proposal): Promise<string> {
  const view = installedView(call);
  const args = await encodeArgs(call, view.manifest!.name);
  const sim = await chain.simulate(call.contract, call.function, args);
  if (sim.auth.length > 0) throw new Error(`"${call.function}" changes something, so it can't be used to read.`);
  return sim.result ? plainValue(scValToNative(sim.result)) : "nothing";
}

/** What an executed call returned, as text. Null when it returned nothing. */
export async function returnedBy(hash: string): Promise<string | null> {
  try {
    // The relayer answers after the transaction is confirmed, so the result is there at once.
    const result = await chain.waitForTransaction(hash, 8);
    if (result.status !== "SUCCESS" || !result.returnValue || result.returnValue.type === "scvVoid") return null;
    return plainValue(scValToNative(result.returnValue));
  } catch {
    return null;
  }
}

/** The agent: signs with the session key, and only with the rule ids of one installed app. */
const agentSigner =
  (view: InstalledView): EntrySigner =>
  async (entry, contexts, expiration) => {
    const ruleIds = ruleIdsFor(view.app, contexts);
    if (!ruleIds) throw new ChainError("No permission covers this action.", "authorize", 3002, "UnvalidatedContext");
    return signEntry(entry, {
      ruleIds,
      expiration,
      networkPassphrase: NETWORK.passphrase,
      signers: [await sessionKey()],
    });
  };

/**
 * Checks a proposal against the chain before the user sees it:
 *  1. it must target a contract of an installed app;
 *  2. the contract's own interface encodes the arguments (the skill.md is not trusted for that);
 *  3. a dry run shows the exact calls and payments the wallet would authorize;
 *  4. the account's rules are tested with the agent key. If they refuse, the plan says so.
 */
export async function prepare(proposal: Proposal): Promise<PreparedAction> {
  const { account } = useWallet.getState();
  if (!account) throw new Error("No wallet.");
  const view = installedView(proposal);
  if (!view.manifest) throw new Error("That app is not installed.");
  const args = await encodeArgs(proposal, view.manifest.name);

  const sim = await chain.simulate(proposal.contract, proposal.function, args);
  const contexts: AuthContext[] = sim.auth.flatMap((entry) => (entryAddress(entry) === account ? authContexts(entry) : []));
  const described = describeContexts(contexts, {
    wallet: account,
    token: NETWORK.nativeToken,
    contractName: (id) => (view.manifest!.contracts.includes(id) ? view.manifest!.name : null),
  });
  // A call that needs no signature has no auth context. Describe the call itself.
  const lines: PlanLine[] = described.length > 0 ? described : [{ kind: "call", text: `Use ${view.manifest.name}: ${proposal.function}` }];
  const base = { appName: view.manifest.name, lines, paid: totalPaid(contexts, account, NETWORK.nativeToken), sim, view };

  if (!view.usableHere) return { ...base, mode: "owner", blocked: "This app was installed on another device." };
  if ((view.expiresInDays ?? 1) <= 0) return { ...base, mode: "owner", blocked: "This app's permission has expired." };

  try {
    await chain.authorize(sim, account, agentSigner(view));
    return { ...base, mode: "agent", blocked: null };
  } catch (err) {
    if (err instanceof ChainError && err.refusedByAccount) return { ...base, mode: "owner", blocked: err.message };
    throw err;
  }
}

/** Sends a prepared action. `asOwner` asks for the owner's approval instead of the agent key. */
export async function execute(action: PreparedAction, asOwner: boolean): Promise<{ hash: string }> {
  const wallet = useWallet.getState();
  if (!wallet.account) throw new Error("No wallet.");
  const result = asOwner
    ? await ownerSend(action.sim)
    : await chain.authorizeAndRelay(action.sim, wallet.account, agentSigner(action.view));
  wallet.log({
    kind: "paid",
    text: action.paid > 0n ? `${action.appName}` : `${action.appName}: ${action.lines[0]?.text ?? "action"}`,
    amount: action.paid > 0n ? (-action.paid).toString() : undefined,
    hash: result.hash,
  });
  void wallet.refresh();
  return { hash: result.hash };
}

export const describeBlocked = (action: PreparedAction) =>
  `${action.blocked ?? "Your wallet refused this."}${
    action.view.allowance ? ` ${formatXlm(action.view.allowance.remaining)} XLM of the limit is left.` : ""
  }`;
