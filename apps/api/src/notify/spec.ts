/**
 * What an alert is, and the one place that checks it. The agent's tool and the API both use it,
 * so nothing the model or a client sends is stored without these checks.
 */
import { type NetworkId, isNetworkId } from "@agent-wallet/core";
import { StrKey } from "@stellar/stellar-sdk";
import { type PriceSource, findFeed, usdText } from "./price.js";

export interface PriceAlert {
  kind: "price";
  /** A feed key, for example XLM, KALE, TRY, XAUM. */
  asset: string;
  direction: "above" | "below";
  /** USD. */
  target: number;
  /** Only this source. With none, Reflector first, then Chainlink. */
  source?: PriceSource;
}

/** Fires when a wallet's balance of a token crosses an amount. */
export interface BalanceAlert {
  kind: "balance";
  account: string;
  network: NetworkId;
  token: "XLM" | "KALE";
  direction: "above" | "below";
  /** In whole tokens. */
  target: number;
}

export interface Reminder {
  kind: "reminder";
  text: string;
  /** ISO time of the first reminder. */
  at: string;
  repeat: "none" | "daily";
  /** IANA time zone the user set it in. Used for the label only. */
  timeZone: string;
}

/** Each morning: what KaleFail Tractor farmed for a wallet in the last 24 hours. */
export interface FarmingSummary {
  kind: "summary";
  account: string;
  network: "mainnet";
  /** ISO time of the first report. It repeats every day. */
  at: string;
  /** IANA time zone the user set it in. Used for the label only. */
  timeZone: string;
}

export type AlertSpec = PriceAlert | BalanceAlert | Reminder | FarmingSummary;

const MAX_TEXT = 140;
const YEAR_MS = 366 * 24 * 3600_000;

function validTimeZone(value: unknown): string {
  if (typeof value !== "string" || value.length > 64) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return "UTC";
  }
}

const direction = (value: unknown) => (value === "above" || value === "below" ? value : null);

/**
 * A time in whole seconds. The database gives times back without milliseconds, and sending
 * compares the stored time with the one read back, so a time with milliseconds would never match.
 */
function wholeSeconds(value: unknown): Date {
  const at = new Date(typeof value === "string" ? value : NaN);
  at.setMilliseconds(0);
  return at;
}

/** Checks an alert. Returns the clean alert, or a sentence that says what is wrong. */
export function parseAlert(raw: unknown, now = new Date()): AlertSpec | string {
  const input = (raw ?? {}) as Record<string, unknown>;
  if (input.kind === "price") {
    const feed = typeof input.asset === "string" ? findFeed(input.asset) : null;
    if (!feed) return `There is no price feed for ${typeof input.asset === "string" && input.asset ? input.asset : "that asset"}.`;
    const dir = direction(input.direction);
    if (!dir) return 'The direction must be "above" or "below".';
    const target = Number(input.target);
    if (!Number.isFinite(target) || target <= 0 || target > 1e12) return "The price must be a positive number in USD.";
    const source = input.source === "chainlink" || input.source === "reflector" ? input.source : undefined;
    if (source && !feed.refs.some((ref) => ref.kind === source)) return `${feed.key} has no ${source === "chainlink" ? "Chainlink" : "Reflector"} feed.`;
    return { kind: "price", asset: feed.key, direction: dir, target, ...(source ? { source } : {}) };
  }
  if (input.kind === "balance") {
    const account = typeof input.account === "string" ? input.account : "";
    if (!StrKey.isValidContract(account) && !StrKey.isValidEd25519PublicKey(account)) return "That is not a Stellar address.";
    if (!isNetworkId(input.network)) return "The network must be testnet or mainnet.";
    const token = typeof input.token === "string" ? input.token.toUpperCase() : "";
    if (token !== "XLM" && token !== "KALE") return "A balance alert can watch XLM or KALE.";
    if (token === "KALE" && input.network !== "mainnet") return "KALE is on mainnet only.";
    const dir = direction(input.direction);
    if (!dir) return 'The direction must be "above" or "below".';
    const target = Number(input.target);
    if (!Number.isFinite(target) || target < 0 || target > 1e15) return "The amount must be zero or more.";
    return { kind: "balance", account, network: input.network, token, direction: dir, target };
  }
  if (input.kind === "reminder") {
    const text = typeof input.text === "string" ? input.text.trim().replace(/\s+/g, " ") : "";
    if (!text) return "A reminder needs a text.";
    if (text.length > MAX_TEXT) return `A reminder can have up to ${MAX_TEXT} characters.`;
    const at = wholeSeconds(input.at);
    if (Number.isNaN(at.getTime())) return "The reminder needs a time, as an ISO date and time with its offset.";
    if (at.getTime() < now.getTime() - 60_000) return "That time is in the past.";
    if (at.getTime() > now.getTime() + YEAR_MS) return "A reminder can be at most a year ahead.";
    const repeat = input.repeat === "daily" ? "daily" : "none";
    return { kind: "reminder", text, at: at.toISOString(), repeat, timeZone: validTimeZone(input.timeZone) };
  }
  if (input.kind === "summary") {
    const account = typeof input.account === "string" ? input.account : "";
    if (!StrKey.isValidContract(account)) return "The morning report needs a wallet's C address.";
    if (input.network !== "mainnet") return "The morning report is for KALE on mainnet only.";
    const at = wholeSeconds(input.at);
    if (Number.isNaN(at.getTime())) return "The morning report needs a time, as an ISO date and time with its offset.";
    if (at.getTime() < now.getTime() - 60_000) return "That time is in the past.";
    if (at.getTime() > now.getTime() + YEAR_MS) return "The first report can be at most a year ahead.";
    return { kind: "summary", account, network: "mainnet", at: at.toISOString(), timeZone: validTimeZone(input.timeZone) };
  }
  return 'The kind must be "price", "balance", "reminder", or "summary".';
}

function timeText(iso: string, timeZone: string, withDate: boolean): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    ...(withDate ? { day: "numeric", month: "short" } : {}),
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

const amountText = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 7 });

/** What the user sees in the list and on the card. */
export function alertLabel(spec: AlertSpec): string {
  if (spec.kind === "price") return `${spec.asset} ${spec.direction} ${usdText(spec.target)}${spec.source === "chainlink" ? " (Chainlink)" : ""}`;
  if (spec.kind === "balance") return `${spec.token} balance ${spec.direction} ${amountText(spec.target)}`;
  if (spec.kind === "summary") return `Morning KALE report, every day at ${timeText(spec.at, spec.timeZone, false)}`;
  const when = spec.repeat === "daily" ? `every day at ${timeText(spec.at, spec.timeZone, false)}` : timeText(spec.at, spec.timeZone, true);
  return `"${spec.text}" ${when}`;
}
