import { shortAddress } from "@agent-wallet/core";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { describeBlocked } from "../agent/agent";
import { AgentIntro, markAgentSeen } from "../agent/Intro";
import { type AlertItem, type Item, type PlanItem, useSession } from "../agent/session";
import { KaleCard } from "../apps/KaleCard";
import { HomeScreenSheet } from "../components/HomeScreenSheet";
import { WithdrawSheet } from "../components/WithdrawSheet";
import { ownerWallet } from "../wallet/withdraw";
import { Icon } from "../components/Icon";
import { TabBar } from "../components/TabBar";
import { NETWORK } from "../config";
import { isStandalone } from "../notify/homeScreen";
import { useNotify } from "../notify/notify";

/** One action of the agent: what it does, and what became of it. */
function Plan({ item }: { item: PlanItem }) {
  const approve = useSession((state) => state.approve);
  const cancel = useSession((state) => state.cancel);
  const { action, state } = item;
  // Money first: the payment lines are what the user must see before anything else.
  const lines = [...action.lines].sort((a, b) => Number(a.kind === "call") - Number(b.kind === "call"));
  const hasPayment = lines.some((line) => line.kind === "payment");
  const blocked = state === "blocked";

  let status: string;
  if (state === "running") status = "Sending…";
  else if (state === "done") status = "Sent.";
  else if (state === "blocked") status = `Blocked by your wallet. ${describeBlocked(action)}`;
  else if (state === "failed") status = item.error ?? "It did not go through.";
  else status = "Cancelled.";

  return (
    <div className="plan" data-state={blocked || state === "failed" ? "blocked" : "ok"}>
      <p className="plan-app">
        {action.view.manifest?.icon ? <span aria-hidden="true">{action.view.manifest.icon} </span> : null}
        {action.appName}
      </p>
      {lines.map((line, index) => (
        // A call line is the small print under a payment. With no payment, it is the headline.
        <p key={index} className={`plan-line${line.kind === "call" && hasPayment ? " is-minor" : ""}`}>
          {line.text}
          {line.detail ? <span className="mono"> · {line.detail}</span> : null}
        </p>
      ))}
      <p className="plan-status">
        {status}
        {state === "done" && item.hash ? (
          <>
            {" "}
            <a href={NETWORK.explorerTx(item.hash)} target="_blank" rel="noreferrer">
              View transaction
            </a>
          </>
        ) : null}
      </p>
      {blocked ? (
        <div className="plan-actions">
          <button className="btn" onClick={() => void approve(item.id)}>
            Approve it myself
          </button>
          <button className="btn btn-quiet" onClick={() => cancel(item.id)}>
            Cancel
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** A send to the owner's wallet app that the agent prepared. The owner approves it. */
function WithdrawCard({ item }: { item: Extract<Item, { kind: "withdraw" }> }) {
  const [open, setOpen] = useState(false);
  const owner = ownerWallet();
  return (
    <div className="plan alert-card" data-state="ok">
      <p className="plan-app">
        <span aria-hidden="true">↗ </span>
        Send to your wallet
      </p>
      <p className="plan-line">
        {item.amount === "all" ? "All your" : item.amount} {item.token} to {owner ? shortAddress(owner) : "your wallet app"}
      </p>
      <p className="plan-status">Nothing moves until you approve it in your wallet app.</p>
      <div className="plan-actions">
        <button className="btn btn-primary" onClick={() => setOpen(true)}>
          Review and send
        </button>
      </div>
      {open ? <WithdrawSheet onClose={() => setOpen(false)} token={item.token} amount={item.amount} /> : null}
    </div>
  );
}

/** An alert the agent set, or one that waits until notifications are on. */
function AlertCard({ item }: { item: AlertItem }) {
  const saveAlert = useSession((state) => state.saveAlert);
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState(false);

  let status: string;
  if (item.state === "saved") status = "Saved. You'll get a notification on this device.";
  else if (item.state === "needs-notifications") status = "Not saved yet: notifications are off on this device.";
  else if (item.state === "needs-home-screen") status = "This browser can't show notifications. On iPhone, add Woxie to your Home Screen and set it there.";
  else status = item.error ?? "It was not saved.";

  const turnOn = () => {
    setBusy(true);
    // No await before saveAlert: iPhone asks for permission only during the tap.
    void saveAlert(item.id).finally(() => setBusy(false));
  };

  return (
    <div className="plan alert-card" data-state={item.state === "failed" ? "blocked" : "ok"}>
      <p className="plan-app">
        <span aria-hidden="true">🔔 </span>
        {{ reminder: "Reminder", balance: "Balance alert" }[(item.spec as { kind?: string } | null)?.kind ?? ""] ?? "Price alert"}
      </p>
      <p className="plan-line">{item.label}</p>
      <p className="plan-status">
        {status}
        {item.state !== "failed" && item.error ? ` ${item.error}` : ""}
      </p>
      {item.state === "needs-notifications" ? (
        <div className="plan-actions">
          <button className="btn btn-primary" disabled={busy} onClick={turnOn}>
            {busy ? "Turning on…" : "Turn on notifications"}
          </button>
        </div>
      ) : null}
      {item.state === "needs-home-screen" && !isStandalone() ? (
        <div className="plan-actions">
          <button className="btn" onClick={() => setSteps(true)}>
            Add to Home Screen
          </button>
        </div>
      ) : null}
      {steps ? <HomeScreenSheet onClose={() => setSteps(false)} /> : null}
    </div>
  );
}

export function Agent() {
  const items = useSession((state) => state.items);
  const busy = useSession((state) => state.busy);
  const send = useSession((state) => state.send);
  const stop = useSession((state) => state.stop);
  const clear = useSession((state) => state.clear);
  const [draft, setDraft] = useState(() => new URLSearchParams(window.location.search).get("ask") ?? "");
  const end = useRef<HTMLDivElement>(null);

  useEffect(markAgentSeen, []);
  // The agent needs this device's alerts and whether it can get notifications.
  useEffect(() => {
    if (useNotify.getState().state === "loading") void useNotify.getState().refresh();
  }, []);

  useEffect(() => {
    // An empty chat shows the intro, which is read from the top.
    if (items.length === 0) return;
    end.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [items, busy]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) {
      // While the agent works, the button stops it after the current step.
      stop();
      return;
    }
    if (!draft.trim()) return;
    send(draft);
    setDraft("");
  };

  return (
    <main className="screen has-tabs agent-screen">
      <header className="topbar">
        <h1 className="screen-title">Agent</h1>
        {items.length > 0 && !busy ? (
          <button className="link" onClick={clear}>
            New chat
          </button>
        ) : null}
      </header>

      {items.length === 0 ? (
        <AgentIntro onAsk={send} />
      ) : (
        <section className="thread" aria-live="polite">
          {items.map((item, index) => {
            if (item.kind === "user") return <p key={index} className="turn turn-user">{item.text}</p>;
            if (item.kind === "agent") return <p key={index} className="turn turn-agent">{item.text}</p>;
            if (item.kind === "note") return <p key={index} className="turn turn-note">{item.text}</p>;
            if (item.kind === "kale") return <KaleCard key={index} compact />;
            if (item.kind === "alert") return <AlertCard key={index} item={item} />;
            if (item.kind === "withdraw") return <WithdrawCard key={index} item={item} />;
            return <Plan key={index} item={item} />;
          })}
          {busy ? (
            <span className="thinking" aria-label="The agent is working">
              <i />
              <i />
              <i />
            </span>
          ) : null}
        </section>
      )}

      {/* Leave room for the pinned input, so the newest message is never hidden behind it. */}
      <div className="grow" ref={end} style={{ scrollMarginBottom: 200 }} />

      <div className="ask">
        <form onSubmit={submit}>
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={busy ? "The agent is working…" : "Ask the agent"}
            aria-label="Ask the agent"
            autoComplete="off"
            enterKeyHint="send"
          />
          {busy ? (
            <button type="submit" className="is-stop" aria-label="Stop">
              <Icon name="stop" size={18} />
            </button>
          ) : (
            <button type="submit" disabled={!draft.trim()} aria-label="Send">
              <Icon name="send" size={20} />
            </button>
          )}
        </form>
      </div>
      <TabBar />
    </main>
  );
}
