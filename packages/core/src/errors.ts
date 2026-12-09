import type { xdr } from "@stellar/stellar-sdk";

/** Contract error codes this wallet can meet, with plain names. */
const CONTRACT_ERRORS: Record<number, { name: string; plain: string }> = {
  // OpenZeppelin smart account (stellar-accounts v0.8.0)
  3000: { name: "ContextRuleNotFound", plain: "This permission no longer exists." },
  3002: { name: "UnvalidatedContext", plain: "No active permission covers this action." },
  3003: { name: "ExternalVerificationFailed", plain: "The signature was not accepted." },
  3016: { name: "ContextRuleIdsLengthMismatch", plain: "The request did not match its permissions." },
  // OpenZeppelin spending-limit policy
  3221: { name: "SpendingLimitExceeded", plain: "This is over the app's spending limit." },
  3223: { name: "NotAllowed", plain: "This app is not allowed to do that." },
  3224: { name: "HistoryCapacityExceeded", plain: "This app made too many payments in the period." },
  // Agent Wallet account wrapper (contracts/agent-account)
  9100: { name: "OwnerRuleProtected", plain: "The owner permission can't be removed or given an expiry." },
  9101: { name: "OwnerRuleLastSigner", plain: "The owner permission must keep at least one signer." },
  9102: { name: "RuleTypeNotAllowed", plain: "An app permission must name one contract." },
  9103: { name: "RuleTargetsAccount", plain: "An app can't get permission over the wallet itself." },
  9104: { name: "InvalidBatchSize", plain: "Too many permissions in one request." },
  // Recipient policy (contracts/recipient-policy)
  9204: { name: "NotAllowed", plain: "This app may only make plain payments from the wallet." },
  9205: { name: "RecipientNotAllowed", plain: "This app may only pay its own contracts." },
  // Stake policy (contracts/stake-policy)
  9400: { name: "NotInstalled", plain: "Staking is not set up for this app." },
  9402: { name: "InvalidParams", plain: "The stake limit is out of range." },
  9404: { name: "NotAllowed", plain: "The stake permission only allows a stake from this wallet." },
  9405: { name: "StakeLimitExceeded", plain: "This is over today's stake limit." },
  9406: { name: "HistoryFull", plain: "Too many stakes today." },
  // Sample apps
  9300: { name: "InvalidAmount", plain: "The amount must be more than zero." },
  9310: { name: "InvalidAmount", plain: "The bet must be between 0.1 and 2 XLM." },
  9311: { name: "BankEmpty", plain: "The game can't pay a win of that size right now." },
  9320: { name: "InvalidAmount", plain: "The bet must be between 0.1 and 1 XLM." },
  9321: { name: "InvalidGuess", plain: "Pick a face of the die, 1 to 6." },
  9322: { name: "BankEmpty", plain: "The game can't pay a hit of that size right now." },
  9330: { name: "InvalidAmount", plain: "The amount must be more than zero." },
  9331: { name: "InsufficientSavings", plain: "There is less than that in your savings." },
  9350: { name: "AlreadyCheckedIn", plain: "You already checked in today." },
};

/** Lets the app register the codes of its own contracts (account wrapper, recipient policy). */
export function registerContractErrors(errors: Record<number, { name: string; plain: string }>): void {
  Object.assign(CONTRACT_ERRORS, errors);
}

/** A contract call the chain refused. `code` is the contract error code when one was found. */
export class ChainError extends Error {
  constructor(
    message: string,
    readonly stage: "simulate" | "authorize" | "relay",
    readonly code?: number,
    readonly errorName?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ChainError";
  }

  /** True when the account's own rules refused the action (limit, scope, or expiry). */
  get refusedByAccount(): boolean {
    if (this.code === undefined) return false;
    return (this.code >= 3000 && this.code < 3300) || (this.code >= 9100 && this.code < 9300) || (this.code >= 9400 && this.code < 9500);
  }
}

/**
 * Finds the contract error code in a host error text.
 * When the account refuses to authorize, the transaction itself only reports
 * `Error(Auth, InvalidAction)`. The cause is in the event
 * "failed account authentication with error ... Error(Contract, #N)", so that one wins.
 */
export function contractErrorCode(text: string): number | undefined {
  const authFailure = /failed account authentication[^\n]*?Error\(Contract, #(\d+)\)/.exec(text);
  if (authFailure) return Number(authFailure[1]);
  const first = /Error\(Contract, #(\d+)\)/.exec(text);
  return first ? Number(first[1]) : undefined;
}

/** Collects contract error codes and text found anywhere inside one event value. */
function scan(value: xdr.ScVal, found: { codes: number[]; text: string[] }): void {
  switch (value.type) {
    case "scvError":
      if (value.error.type === "sceContract") found.codes.push(value.error.contractCode);
      break;
    case "scvString":
      found.text.push(value.str.toString());
      break;
    case "scvSymbol":
      found.text.push(value.sym.toString());
      break;
    case "scvVec":
      for (const item of value.vec ?? []) scan(item, found);
      break;
    case "scvMap":
      for (const entry of value.map ?? []) {
        scan(entry.key, found);
        scan(entry.val, found);
      }
      break;
  }
}

/**
 * Finds why a call failed from its diagnostic events.
 * A refusal by the account shows up as `Error(Auth, InvalidAction)` on the transaction.
 * The contract error of the rule or policy that refused it is only in these events.
 */
export function contractErrorFromEvents(events: xdr.DiagnosticEvent[]): number | undefined {
  let innermost: number | undefined;
  for (const event of events) {
    const found = { codes: [] as number[], text: [] as string[] };
    for (const topic of event.event.body.v0.topics) scan(topic, found);
    scan(event.event.body.v0.data, found);
    if (found.codes.length === 0) continue;
    if (found.text.some((text) => text.includes("failed account authentication"))) return found.codes[0];
    innermost ??= found.codes[0];
  }
  return innermost;
}

export function toChainError(
  stage: ChainError["stage"],
  raw: unknown,
  events: xdr.DiagnosticEvent[] = [],
): ChainError {
  if (raw instanceof ChainError) return raw;
  const text = raw instanceof Error ? raw.message : typeof raw === "string" ? raw : JSON.stringify(raw);
  const code = contractErrorFromEvents(events) ?? contractErrorCode(text);
  const known = code === undefined ? undefined : CONTRACT_ERRORS[code];
  const message = known?.plain ?? (code !== undefined ? `The contract refused this (error #${code}).` : firstLine(text));
  return new ChainError(message, stage, code, known?.name, text);
}

function firstLine(text: string): string {
  const line = text.split("\n").find((l) => l.trim().length > 0) ?? "The transaction failed.";
  return line.length > 240 ? `${line.slice(0, 240)}…` : line;
}
