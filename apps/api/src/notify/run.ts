/**
 * Checks alerts and reminders, and sends the notifications that are due.
 *  - The queue checks prices and balances every 5 minutes and sends each reminder at its time.
 *  - The 15-minute schedule runs everything as a fallback, in case a queue message was lost.
 *  - "Check now" runs one device.
 */
import { Chain, NETWORKS, type NetworkId, address } from "@agent-wallet/core";
import { backendFeePayer } from "../relay/route.js";
import { farmedSince, getFarmer } from "../tractor/store.js";
import { prices, refreshFeeds, usdText } from "./price.js";
import { type PushMessage, sendPush } from "./push.js";
import type { BalanceAlert, FarmingSummary, PriceAlert, Reminder } from "./spec.js";
import { type Device, type Routine, activeRoutines, claimReminder, unclaimReminder, updateRoutine } from "./store.js";

const DAY_MS = 24 * 3600_000;
/** The KALE token on mainnet. */
const KALE_TOKEN = "CB23WRDQWGSP6YPMY4UV5C4OW5CBTXKYN3XEATG7KJEZCXMJBYEHOUOV";

export type RoutineKind = "price" | "balance" | "reminder" | "summary";

export interface RunResult {
  checked: number;
  sent: number;
  notes: string[];
}

const crossed = (spec: { direction: "above" | "below"; target: number }, value: number) =>
  spec.direction === "above" ? value >= spec.target : value <= spec.target;

const chains = new Map<NetworkId, Chain>();
const chainFor = (network: NetworkId) => {
  let chain = chains.get(network);
  if (!chain) {
    const rpcUrl = (network === "mainnet" ? process.env.STELLAR_RPC_URL_MAINNET : process.env.STELLAR_RPC_URL) ?? NETWORKS[network].rpcUrl;
    chain = new Chain({ network: NETWORKS[network], rpcUrl, feePayer: backendFeePayer(network) });
    chains.set(network, chain);
  }
  return chain;
};

/** A wallet's balance of XLM or KALE, in whole tokens. An account that never held the token has 0. */
async function balance(spec: BalanceAlert): Promise<number> {
  const token = spec.token === "KALE" ? KALE_TOKEN : NETWORKS[spec.network].nativeToken;
  const stroops = await chainFor(spec.network)
    .read<bigint>(token, "balance", [address(spec.account)])
    .catch((err) => {
      if (/MissingValue|#13|trustline/i.test(String(err))) return 0n;
      throw err;
    });
  return Number(BigInt(stroops)) / 1e7;
}

const amountText = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 4 });

/** The next daily time after now. */
function nextDaily(from: string, now: number): string {
  let next = new Date(from).getTime();
  while (next <= now) next += DAY_MS;
  return new Date(next).toISOString();
}

/** Sends one reminder if it is still due at `dueAt`. Safe to call twice: only one call sends. */
export async function fireReminder(routine: Routine, device: Device, dueAt: string): Promise<boolean> {
  const spec = routine.spec as Reminder;
  const next = spec.repeat === "daily" ? nextDaily(dueAt, Date.now()) : null;
  if (!(await claimReminder(routine.id, dueAt, next))) return false;
  const sent = await sendPush(device, { title: "Reminder", body: spec.text, url: "/agent", tag: `routine-${routine.id}` });
  if (!sent) await unclaimReminder(routine.id, dueAt);
  return sent;
}

const kaleText = (stroops: bigint) => `${amountText(Number(stroops) / 1e7)} KALE`;

/** The morning report for a wallet. Null when the tractor is off and did nothing: then there is nothing to tell. */
export async function farmingReport(spec: FarmingSummary, now = Date.now()): Promise<PushMessage | null> {
  const [farmer, farmed] = await Promise.all([getFarmer(spec.account), farmedSince(spec.account, new Date(now - DAY_MS))]);
  const enabled = farmer?.enabled === true && farmer.network === "mainnet";
  if (!enabled && farmed.worked === 0 && farmed.harvested === 0n) return null;
  const held = await balance({ kind: "balance", account: spec.account, network: "mainnet", token: "KALE", direction: "above", target: 0 }).catch(
    () => null,
  );
  const blocks = farmed.worked === 1 ? "1 block" : `${farmed.worked} blocks`;
  const lines = [
    farmed.worked === 0 && farmed.harvested === 0n
      ? `KaleFail Tractor farmed no blocks in the last 24 hours.${farmer?.lastNote ? ` Last run: ${farmer.lastNote.slice(0, 120)}` : ""}`
      : `In the last 24 hours KaleFail Tractor farmed ${blocks} and harvested ${kaleText(farmed.harvested)}.`,
    held === null ? null : `You hold ${amountText(held)} KALE now.`,
    enabled ? null : "KaleFail Tractor is off now.",
  ];
  return { title: "Morning KALE report", body: lines.filter(Boolean).join(" ") };
}

/** Sends one morning report if it is still due at `dueAt`. Safe to call twice: only one call sends. */
async function fireSummary(routine: Routine, device: Device, dueAt: string): Promise<"sent" | "taken" | "nothing" | "failed"> {
  if (!(await claimReminder(routine.id, dueAt, nextDaily(dueAt, Date.now())))) return "taken";
  // Not delivered, or the report could not be made: the next run tries again.
  let retry = true;
  try {
    const report = await farmingReport(routine.spec as FarmingSummary);
    if (!report) {
      retry = false;
      return "nothing";
    }
    const sent = await sendPush(device, { ...report, url: "/", tag: `routine-${routine.id}` });
    retry = !sent;
    return sent ? "sent" : "failed";
  } finally {
    if (retry) await unclaimReminder(routine.id, dueAt).catch(() => undefined);
  }
}

/** Checks active alerts. `kinds` limits which ones; `deviceId` limits to one device. */
export async function runRoutines(options: { deviceId?: string; kinds?: RoutineKind[] } = {}): Promise<RunResult> {
  void refreshFeeds().catch(() => undefined);
  const kinds = new Set<RoutineKind>(options.kinds ?? ["price", "balance", "reminder", "summary"]);
  const due = (await activeRoutines(options.deviceId)).filter(({ routine }) => kinds.has(routine.spec.kind));
  const result: RunResult = { checked: due.length, sent: 0, notes: [] };
  if (due.length === 0) return result;

  const wanted = due.flatMap(({ routine }) =>
    routine.spec.kind === "price" ? [{ asset: routine.spec.asset, source: routine.spec.source }] : [],
  );
  const quotes = wanted.length > 0 ? await prices(wanted) : new Map();
  const now = Date.now();

  for (const { routine, device } of due) {
    const spec = routine.spec;
    try {
      if (spec.kind === "price") {
        const quote = quotes.get(`${spec.asset}|${spec.source ?? "any"}`);
        if (!quote) {
          result.notes.push(`#${routine.id}: no ${spec.asset} price now`);
          continue;
        }
        if (!crossed(spec, quote.usd)) {
          await updateRoutine(routine.id, { lastValue: quote.usd });
          continue;
        }
        const sent = await sendPush(device, {
          title: `${spec.asset} is ${spec.direction} ${usdText(spec.target)}`,
          body: `${spec.asset} is ${usdText(quote.usd)} now (${quote.source}). This alert is done.`,
          url: "/settings#alerts",
          tag: `routine-${routine.id}`,
        });
        // A price alert fires once. If the device did not get it, the next check tries again.
        if (sent) {
          await updateRoutine(routine.id, { lastValue: quote.usd, fired: true, active: false });
          result.sent += 1;
        }
        result.notes.push(`#${routine.id}: ${spec.asset} ${usdText(quote.usd)}, ${sent ? "sent" : "not delivered"}`);
        continue;
      }

      if (spec.kind === "balance") {
        const value = await balance(spec);
        if (!crossed(spec, value)) {
          await updateRoutine(routine.id, { lastValue: value });
          continue;
        }
        const sent = await sendPush(device, {
          title: `Your ${spec.token} balance is ${spec.direction} ${amountText(spec.target)}`,
          body: `It is ${amountText(value)} ${spec.token} now. This alert is done.`,
          url: "/",
          tag: `routine-${routine.id}`,
        });
        if (sent) {
          await updateRoutine(routine.id, { lastValue: value, fired: true, active: false });
          result.sent += 1;
        }
        result.notes.push(`#${routine.id}: ${amountText(value)} ${spec.token}, ${sent ? "sent" : "not delivered"}`);
        continue;
      }

      if (!routine.nextAt || new Date(routine.nextAt).getTime() > now) continue;
      if (spec.kind === "summary") {
        const outcome = await fireSummary(routine, device, routine.nextAt);
        if (outcome === "sent") result.sent += 1;
        result.notes.push(`#${routine.id}: morning report ${outcome}`);
        continue;
      }
      const sent = await fireReminder(routine, device, routine.nextAt);
      if (sent) result.sent += 1;
      result.notes.push(`#${routine.id}: reminder ${sent ? "sent" : "already sent or not delivered"}`);
    } catch (err) {
      result.notes.push(`#${routine.id}: ${String((err as Error).message ?? err).slice(0, 120)}`);
    }
  }
  return result;
}
