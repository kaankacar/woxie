import { scValToNative } from "@stellar/stellar-sdk";
import { type AuthContext, transferOf } from "./auth.js";
import { STROOPS_PER_XLM } from "./network.js";

/** Formats stroops as XLM without trailing zeros: 25000000n -> "2.5". */
export function formatXlm(stroops: bigint): string {
  const negative = stroops < 0n;
  const value = negative ? -stroops : stroops;
  const whole = value / STROOPS_PER_XLM;
  const fraction = (value % STROOPS_PER_XLM).toString().padStart(7, "0").replace(/0+$/, "");
  const text = fraction ? `${whole.toLocaleString("en-US")}.${fraction}` : whole.toLocaleString("en-US");
  return negative ? `-${text}` : text;
}

/** Parses an XLM amount typed by a person into stroops. Null when it is not a valid amount. */
export function parseXlm(text: string): bigint | null {
  const match = /^\s*(\d+)(?:\.(\d{1,7}))?\s*$/.exec(text.replace(/,/g, ""));
  if (!match) return null;
  return BigInt(match[1]) * STROOPS_PER_XLM + BigInt((match[2] ?? "").padEnd(7, "0") || "0");
}

export const shortAddress = (value: string) => `${value.slice(0, 4)}…${value.slice(-4)}`;

export interface PlanLine {
  kind: "payment" | "call";
  text: string;
  /** Raw call arguments, for people who want to check them. */
  detail?: string;
}

function argText(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return /^[GC][A-Z2-7]{55}$/.test(value) ? shortAddress(value) : value;
  if (value instanceof Uint8Array) return `${value.length} bytes`;
  return JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v));
}

/**
 * Describes what a set of authorized calls will do, in plain words.
 * The text comes from the calls the wallet is about to sign. It never comes from
 * the agent's reply or from an app's skill.md, so neither can misdescribe an action.
 */
export function describeContexts(
  contexts: AuthContext[],
  names: { wallet: string; token: string; contractName: (contract: string) => string | null },
): PlanLine[] {
  return contexts.map((context) => {
    const transfer = context.contract === names.token ? transferOf(context) : null;
    if (transfer) {
      const to = names.contractName(transfer.to) ?? shortAddress(transfer.to);
      return { kind: "payment", text: `Pay ${formatXlm(transfer.amount)} XLM to ${to}` };
    }
    const target = names.contractName(context.contract) ?? shortAddress(context.contract);
    const args = context.args
      .map((arg) => {
        try {
          return scValToNative(arg);
        } catch {
          return "?";
        }
      })
      .filter((value) => value !== names.wallet)
      .map(argText);
    return { kind: "call", text: `Use ${target}: ${context.fn}`, detail: args.length ? args.join(", ") : undefined };
  });
}

/** Total XLM the calls move out of the wallet, in stroops. */
export function totalPaid(contexts: AuthContext[], wallet: string, token: string): bigint {
  let total = 0n;
  for (const context of contexts) {
    const transfer = context.contract === token ? transferOf(context) : null;
    if (transfer && transfer.from === wallet) total += transfer.amount;
  }
  return total;
}
