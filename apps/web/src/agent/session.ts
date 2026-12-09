/**
 * The conversation with the agent. It lives outside any screen, so it keeps going while the
 * user looks at another tab, and it is still there when they come back.
 */
import { formatXlm } from "@agent-wallet/core";
import { create } from "zustand";
import { applyFarming, isFarmingMode } from "../apps/farming";
import {
  KALE_FARM,
  beforePlant,
  harvestReady,
  isKaleFarm,
  kaleText,
  plantFailed,
  plantLanded,
  startWork,
  useKale,
} from "../apps/kale";
import { useNotify } from "../notify/notify";
import { chain } from "../wallet/services";
import { plainError, useWallet } from "../wallet/store";
import {
  type AlertAction,
  type ChatTurn,
  type PreparedAction,
  askAgent,
  describeBlocked,
  execute,
  prepare,
  readForAgent,
  returnedBy,
} from "./agent";

export type PlanState = "running" | "done" | "blocked" | "cancelled" | "failed";

export type Item =
  | { kind: "user"; text: string }
  | { kind: "agent"; text: string }
  | { kind: "note"; text: string }
  | { kind: "plan"; id: number; action: PreparedAction; state: PlanState; hash?: string; error?: string }
  /** The live KALE round, while the wallet works on it. */
  | { kind: "kale" }
  /** An alert or reminder the agent set, or one that waits for notifications to be turned on. */
  | { kind: "alert"; id: number; label: string; spec: unknown; state: AlertState; error?: string }
  /** A send to the owner's wallet app, waiting for the owner to approve it. */
  | { kind: "withdraw"; token: "XLM" | "KALE"; amount: string };

export type AlertState = "saved" | "needs-notifications" | "needs-home-screen" | "failed";
export type PlanItem = Extract<Item, { kind: "plan" }>;
export type AlertItem = Extract<Item, { kind: "alert" }>;

/** Most reads the agent may chain before it must answer. */
const MAX_READS = 3;
/** Most actions the agent runs for one request. The account's limits apply to every one of them. */
const MAX_ACTIONS = 10;

export const lineText = (action: PreparedAction) => action.lines.map((line) => line.text).join("; ");

/** "+0.2 XLM" or "-1 XLM", for the figures the wallet reports to the agent. */
const signed = (stroops: bigint) => `${stroops < 0n ? "-" : "+"}${formatXlm(stroops < 0n ? -stroops : stroops)} XLM`;

interface Session {
  items: Item[];
  /** True while the agent works on a request. */
  busy: boolean;
  send(text: string): void;
  /** Stops the run after the current step. */
  stop(): void;
  /** The owner approves a call the account blocked for the agent. */
  approve(id: number): Promise<void>;
  cancel(id: number): void;
  /** Turns notifications on (from a tap on the card) and saves the alert that waited for them. */
  saveAlert(id: number): Promise<void>;
  clear(): void;
}

let history: ChatTurn[] = [];
let stopRequested = false;
let nextId = 1;

export const useSession = create<Session>((set, get) => {
  const push = (item: Item) => set((state) => ({ items: [...state.items, item] }));
  const patchPlan = (id: number, patch: Partial<PlanItem>) =>
    set((state) => ({
      items: state.items.map((item) => (item.kind === "plan" && item.id === id ? { ...item, ...patch } : item)),
    }));
  const patchAlert = (id: number, patch: Partial<AlertItem>) =>
    set((state) => ({
      items: state.items.map((item) => (item.kind === "alert" && item.id === id ? { ...item, ...patch } : item)),
    }));
  /** What the wallet software tells the agent. The agent sees it as a "[wallet]" message. */
  const tell = (text: string) => history.push({ role: "user", content: `[wallet] ${text}` });

  /** Sets or removes an alert for the agent. Returns what to tell the agent. */
  const applyAlert = async (alert: AlertAction): Promise<string> => {
    if (useNotify.getState().state === "loading") await useNotify.getState().refresh();
    if (alert.action === "invalid") return `The alert was not set: ${alert.reason} Tell the user.`;
    if (alert.action === "cancel") {
      const known = useNotify.getState().alerts.find((item) => item.id === alert.id);
      try {
        await useNotify.getState().removeAlert(alert.id);
      } catch (err) {
        return `Alert #${alert.id} could not be removed: ${plainError(err)} Tell the user.`;
      }
      push({ kind: "note", text: `Alert removed: ${known?.label ?? `#${alert.id}`}` });
      return `Alert #${alert.id} is removed. Tell the user in one sentence.`;
    }
    const id = nextId++;
    const state = useNotify.getState().state;
    if (state !== "on") {
      const home = state === "needs-home-screen" || state === "unsupported";
      push({ kind: "alert", id, label: alert.label, spec: alert.alert, state: home ? "needs-home-screen" : "needs-notifications" });
      return home
        ? `This browser can't show notifications, so the alert (${alert.label}) is not saved. On iPhone, notifications work only in Woxie on the Home Screen. The card shows how. Tell the user in one or two sentences.`
        : `Notifications are off on this device, so the alert (${alert.label}) is not saved yet. The card has a button that turns them on and saves it. Tell the user in one sentence.`;
    }
    try {
      const saved = await useNotify.getState().addAlert(alert.alert);
      push({ kind: "alert", id, label: saved.label, spec: alert.alert, state: "saved" });
      return `The alert is saved as #${saved.id}: ${saved.label}. It notifies this device. Alerts are checked about every 15 minutes. Tell the user in one sentence.`;
    } catch (err) {
      push({ kind: "alert", id, label: alert.label, spec: alert.alert, state: "failed", error: plainError(err) });
      return `The alert could not be saved: ${plainError(err)} Tell the user.`;
    }
  };

  /**
   * Works on the request at the end of the history until the agent has nothing more to do.
   * The agent may read app data, and it may act: a call inside an app's limits runs at once,
   * with the agent's own key. A call the account refuses stops the run and waits for the owner.
   * `mayAct` is false when the agent should only explain something.
   */
  const runAgent = async (mayAct: boolean) => {
    let reads = 0;
    let actions = 0;
    // The wallet measures what each call did to the balance. The agent reports these figures
    // and does not have to add anything up itself.
    const account = useWallet.getState().account;
    const balanceNow = async () => (account ? chain.xlmBalance(account).catch(() => null) : null);
    let balanceAtStart: bigint | null = null;
    // Set after the wallet asked "is there more to do?". The answer to that is not shown when it is just "done".
    let checking = false;
    for (;;) {
      if (stopRequested) {
        push({ kind: "note", text: "Stopped." });
        tell("The user stopped the run.");
        return;
      }

      const kale = useKale.getState().balance;
      const tokens = KALE_FARM && kale !== null ? [{ code: "KALE", amount: formatXlm(kale) }] : [];
      const { reply, proposal, read, farming, alert, withdraw } = await askAgent(history, tokens);

      // A send to the owner's wallet app: the wallet shows a card, and the owner approves it in their wallet app.
      if (withdraw && actions < MAX_ACTIONS) {
        actions += 1;
        history.push({ role: "assistant", content: reply || `(send ${withdraw.amount} ${withdraw.token} to the owner)` });
        if (reply) push({ kind: "agent", text: reply });
        push({ kind: "withdraw", token: withdraw.token, amount: withdraw.amount });
        tell(
          `The wallet shows a card to send ${withdraw.amount} ${withdraw.token} to the owner's wallet app. Nothing is sent until the user taps it and approves in their wallet app (first adding the KALE trustline if their account needs one). Tell the user in one sentence.`,
        );
        mayAct = false;
        continue;
      }

      // An alert or reminder: the wallet saves it on this device (or asks for notifications) and reports back.
      if (alert && actions < MAX_ACTIONS) {
        actions += 1;
        history.push({ role: "assistant", content: reply || "(alert)" });
        if (reply) push({ kind: "agent", text: reply });
        tell(await applyAlert(alert));
        mayAct = false;
        continue;
      }

      // A farming mode: the wallet switches it (the cloud tractor asks the owner once) and reports back.
      if (farming && isFarmingMode(farming.mode) && actions < MAX_ACTIONS) {
        actions += 1;
        history.push({ role: "assistant", content: reply || `(farming: ${farming.mode})` });
        if (reply) push({ kind: "agent", text: reply });
        if (farming.mode !== "status") push({ kind: "kale" });
        try {
          tell(await applyFarming(farming.mode));
        } catch (err) {
          tell(`That did not work: ${plainError(err)} Tell the user.`);
        }
        mayAct = false;
        continue;
      }

      if (read && reads < MAX_READS) {
        reads += 1;
        history.push({ role: "assistant", content: reply || `(reading ${read.function})` });
        try {
          tell(`${read.function} returned ${await readForAgent(read)}`);
        } catch (err) {
          tell(`${read.function} could not be read: ${plainError(err)}`);
        }
        continue;
      }

      const saysDone = /^\W*done\W*$/i.test(reply);
      if (reply && !(checking && saysDone)) push({ kind: "agent", text: reply });
      history.push({ role: "assistant", content: reply || (proposal ? "(made a call)" : "(no answer)") });

      if (!proposal || !mayAct) {
        // A reply that asks the user something waits for the user.
        const asksUser = /\?\s*$/.test(reply);
        if (checking || !mayAct || asksUser) {
          // The chat never goes quiet: an empty answer is said out loud.
          if (!reply) push({ kind: "agent", text: "I have no answer for that. Try saying it another way." });
          return;
        }
        // A model sometimes says what it will do ("I'm sending the tip") and forgets to do it, at the
        // start of a request or in the middle of a series. Ask once whether the request is finished,
        // so the call happens in this request and not later, in another one.
        checking = true;
        tell("You made no call in that reply. If the user's request still needs a call, make it now. If the request is complete, reply with exactly: DONE");
        continue;
      }
      checking = false;
      if (actions >= MAX_ACTIONS) {
        push({ kind: "note", text: `Paused after ${MAX_ACTIONS} actions. Ask again to go on.` });
        tell(`The wallet paused the run after ${MAX_ACTIONS} actions.`);
        return;
      }
      actions += 1;
      reads = 0;

      // KALE Farm: the agent starts a round. The wallet does the work step and the harvest itself.
      const kalePlant = isKaleFarm(proposal.contract) && proposal.function === "plant";
      if (isKaleFarm(proposal.contract) && proposal.function === "work") {
        tell("The wallet sends the work step itself after each plant. Do not call work. Tell the user what is happening.");
        mayAct = false;
        continue;
      }
      if (isKaleFarm(proposal.contract) && proposal.function === "harvest") {
        try {
          const done = await harvestReady(account!);
          tell(
            done.length > 0
              ? `Harvested ${done.map((item) => `${kaleText(item.reward)} from block ${item.index}`).join(", ")}.`
              : "Nothing to harvest yet. A block can be harvested only after it closes, and only if this wallet planted and worked in it.",
          );
        } catch (err) {
          tell(`The harvest did not go through: ${plainError(err)} Tell the user.`);
        }
        mayAct = false;
        continue;
      }
      if (kalePlant) {
        try {
          push({ kind: "note", text: "KALE Farm: finding a good moment in the current block…" });
          await beforePlant(account!);
        } catch (err) {
          tell(`The plant can't go out now: ${plainError(err)} Tell the user.`);
          mayAct = false;
          continue;
        }
      }

      let action: PreparedAction;
      try {
        action = await prepare(proposal);
      } catch (err) {
        if (kalePlant) plantFailed(plainError(err));
        tell(`The call could not be prepared: ${plainError(err)} Tell the user.`);
        mayAct = false;
        continue;
      }

      const id = nextId++;
      if (action.mode === "owner") {
        // The account's rules refuse this for the agent. Only the owner can approve it.
        if (kalePlant) plantFailed(describeBlocked(action));
        push({ kind: "plan", id, action, state: "blocked" });
        useWallet.getState().log({ kind: "blocked", text: `${action.appName}: ${action.blocked ?? "blocked"}` });
        tell(
          `The account blocked this call (${lineText(action)}): ${describeBlocked(action)} The user can approve it themselves with the button. Tell the user.`,
        );
        mayAct = false;
        continue;
      }

      push({ kind: "plan", id, action, state: "running" });
      try {
        const before = await balanceNow();
        balanceAtStart ??= before;
        const { hash } = await execute(action, false);
        patchPlan(id, { state: "done", hash });
        if (kalePlant) {
          const round = await startWork(account!);
          push({ kind: "kale" });
          tell(`The plant was sent. ${round}`);
          continue;
        }
        const [returned, after] = await Promise.all([returnedBy(hash), balanceNow()]);
        const figures =
          before !== null && after !== null && balanceAtStart !== null
            ? ` The wallet's balance changed by ${signed(after - before)} in this call, and by ${signed(after - balanceAtStart)} since this request started. It is now ${formatXlm(after)} XLM. Use these figures as they are.`
            : "";
        tell(`The call was sent (${lineText(action)})${returned === null ? "" : ` and returned ${returned}`}.${figures}`);
      } catch (err) {
        const message = plainError(err);
        // The relayer can report an error after a plant went out. Then the round goes on.
        if (kalePlant && (await plantLanded(account!))) {
          patchPlan(id, { state: "done" });
          const round = await startWork(account!);
          push({ kind: "kale" });
          tell(`The plant was sent. ${round}`);
          continue;
        }
        if (kalePlant) plantFailed(message);
        patchPlan(id, { state: "failed", error: message });
        tell(`The call was not sent (${lineText(action)}): ${message} Tell the user.`);
        mayAct = false;
      }
    }
  };

  /** Runs the agent and keeps the chat usable whatever happens. */
  const work = async (mayAct: boolean) => {
    set({ busy: true });
    stopRequested = false;
    try {
      await runAgent(mayAct);
    } catch (err) {
      const message = plainError(err);
      push({ kind: "agent", text: message });
      history.push({ role: "assistant", content: `(the wallet reported: ${message})` });
    } finally {
      set({ busy: false });
    }
  };

  return {
    items: [],
    busy: false,

    send(text) {
      const value = text.trim();
      if (!value || get().busy) return;
      push({ kind: "user", text: value });
      history.push({ role: "user", content: value });
      void work(true);
    },

    stop() {
      stopRequested = true;
    },

    async approve(id) {
      const item = get().items.find((candidate): candidate is PlanItem => candidate.kind === "plan" && candidate.id === id);
      if (!item || get().busy) return;
      set({ busy: true });
      patchPlan(id, { state: "running" });
      try {
        const { hash } = await execute(item.action, true);
        patchPlan(id, { state: "done", hash });
        const returned = await returnedBy(hash);
        tell(
          `The user approved the blocked call themselves. It was sent (${lineText(item.action)})${returned === null ? "" : ` and returned ${returned}`}. Tell the user the outcome.`,
        );
      } catch (err) {
        const message = plainError(err);
        // A cancelled approval leaves the choice open. Anything else is shown as the reason.
        patchPlan(id, message === "Cancelled." ? { state: "blocked" } : { state: "failed", error: message });
        set({ busy: false });
        return;
      }
      await work(false);
    },

    async saveAlert(id) {
      const item = get().items.find((candidate): candidate is AlertItem => candidate.kind === "alert" && candidate.id === id);
      if (!item || item.state === "saved") return;
      try {
        // The first thing awaited: iPhone asks for permission only during the tap.
        if (useNotify.getState().state !== "on") await useNotify.getState().enable();
        const saved = await useNotify.getState().addAlert(item.spec);
        patchAlert(id, { state: "saved", label: saved.label, error: undefined });
        tell(`The user turned on notifications. The alert is saved as #${saved.id}: ${saved.label}.`);
      } catch (err) {
        patchAlert(id, { error: plainError(err) });
      }
    },

    cancel(id) {
      const item = get().items.find((candidate): candidate is PlanItem => candidate.kind === "plan" && candidate.id === id);
      if (!item) return;
      patchPlan(id, { state: "cancelled" });
      tell(`The user cancelled the blocked call (${lineText(item.action)}).`);
    },

    clear() {
      if (get().busy) return;
      history = [];
      set({ items: [] });
    },
  };
});
