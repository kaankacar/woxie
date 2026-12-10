import { useEffect, useState } from "react";
import { HomeScreenSheet } from "../components/HomeScreenSheet";
import { NETWORK } from "../config";
import { useWallet } from "../wallet/store";
import { isStandalone, promptInstall, useInstallPrompt } from "./homeScreen";
import { type AlertView, type PushState, nextMorning, timeZone, useNotify } from "./notify";

const STATUS: Record<PushState, string> = {
  loading: "Checking this device…",
  on: "On for this device. Alerts and reminders arrive here even when Woxie is closed.",
  off: "Get price alerts and reminders on this device, even when Woxie is closed.",
  denied: "Notifications are blocked for Woxie. Allow them in your phone's settings, then try again.",
  "needs-home-screen": "On iPhone, notifications work only in Woxie on your Home Screen. Add it, open it from there, then turn them on.",
  unsupported: "This browser can't show notifications. Try Safari on iPhone, or Chrome.",
};

function alertStatus(alert: AlertView): string {
  if (alert.active && (alert.kind === "reminder" || alert.kind === "summary") && alert.nextAt) {
    return `Next: ${new Date(alert.nextAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
  }
  if (alert.active) return "Watching";
  return alert.lastFiredAt ? `Sent ${new Date(alert.lastFiredAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "Done";
}

/** Settings: turn notifications on, add the app to the Home Screen, and see the alerts. */
export function NotificationsSection() {
  const { state, alerts, refresh, enable, disable, test, addAlert, removeAlert, checkNow } = useNotify();
  const account = useWallet((store) => store.account);
  const installEvent = useInstallPrompt((store) => store.event);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [showSteps, setShowSteps] = useState(false);
  const standalone = isStandalone();

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (label: string, task: () => Promise<string | void>) => {
    setBusy(label);
    setMessage(null);
    try {
      const done = await task();
      if (done) setMessage(done);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const turnOn = () => {
    if (state === "needs-home-screen") {
      setShowSteps(true);
      return;
    }
    // No await before this call: iPhone asks for permission only during the tap.
    void run("on", async () => {
      await enable();
      return "Notifications are on. Tap “Send a test” to see one.";
    });
  };

  const addToHomeScreen = () => {
    if (installEvent) void run("install", async () => ((await promptInstall()) ? "Woxie is on your Home Screen." : undefined));
    else setShowSteps(true);
  };

  const active = alerts.filter((alert) => alert.active);
  // KALE and KaleFail Tractor are on mainnet only.
  const reportAvailable = state === "on" && NETWORK.id === "mainnet" && account !== null;
  const report = active.find((alert) => alert.kind === "summary" && alert.account === account) ?? null;

  const toggleReport = (on: boolean) =>
    void run("report", async () => {
      if (on) {
        await addAlert({ kind: "summary", account, network: "mainnet", at: nextMorning(), timeZone: timeZone() });
        return "The morning report is on. The first one comes at 08:00.";
      }
      if (report) await removeAlert(report.id);
      return "The morning report is off.";
    });

  return (
    <>
      <section className="group" id="notifications">
        <p className="section-label">Notifications</p>
        <p className="lede notify-status">{STATUS[state]}</p>
        <div className="btn-row">
          {state === "on" ? (
            <>
              <button className="btn btn-primary" disabled={busy !== null} onClick={() => void run("test", async () => (await test(), "Sent. It should show up in a few seconds."))}>
                {busy === "test" ? "Sending…" : "Send a test"}
              </button>
              <button className="btn" disabled={busy !== null} onClick={() => void run("off", async () => (await disable(), "Notifications are off. Your alerts were removed."))}>
                Turn off
              </button>
            </>
          ) : (
            <button className="btn btn-primary" disabled={busy !== null || state === "loading" || state === "unsupported"} onClick={turnOn}>
              {busy === "on" ? "Turning on…" : "Turn on notifications"}
            </button>
          )}
          {standalone ? null : (
            <button className="btn" disabled={busy !== null} onClick={addToHomeScreen}>
              Add to Home Screen
            </button>
          )}
        </div>
        {reportAvailable ? (
          <label className="switch-row">
            <span>
              <b>Morning KALE report</b>
              Each morning around 08:00: what KaleFail Tractor farmed in the last 24 hours, and your KALE balance.
            </span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={report !== null}
              disabled={busy !== null}
              onChange={(event) => toggleReport(event.target.checked)}
              aria-label="Morning KALE report"
            />
          </label>
        ) : null}
        {message ? (
          <p className="note" role="status">
            {message}
          </p>
        ) : null}
      </section>

      <section className="group" id="alerts">
        <div className="section-head">
          <p className="section-label">Alerts</p>
          {state === "on" && active.length > 0 ? (
            <button
              className="link"
              disabled={busy !== null}
              onClick={() =>
                void run("check", async () => {
                  const sent = await checkNow();
                  return sent > 0 ? `Sent ${sent === 1 ? "1 notification" : `${sent} notifications`}.` : "Checked. Nothing is due yet.";
                })
              }
            >
              {busy === "check" ? "Checking…" : "Check now"}
            </button>
          ) : null}
        </div>
        {alerts.length === 0 ? (
          <p className="lede notify-status">
            No alerts yet. Ask the agent, for example: "Tell me when XLM is above $0.15" or "Remind me tomorrow at 9 to check
            my KALE".
          </p>
        ) : (
          <ul className="rows">
            {alerts.map((alert) => (
              <li key={alert.id} className="row">
                <span className="row-main">
                  {alert.label}
                  <small>{alertStatus(alert)}</small>
                </span>
                <button className="link" disabled={busy !== null} onClick={() => void run(`remove-${alert.id}`, async () => removeAlert(alert.id))}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {showSteps ? <HomeScreenSheet onClose={() => setShowSteps(false)} /> : null}
    </>
  );
}
