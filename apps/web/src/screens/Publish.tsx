import { type AppManifest, MANIFEST_LIMITS, NETWORK, parseXlm } from "@agent-wallet/core";
import { type FormEvent, useState } from "react";
import { useLocation } from "wouter";
import { BackBar } from "../components/TopBar";
import { api } from "../wallet/services";
import { plainError, useWallet } from "../wallet/store";

/** Open submission. Anyone can publish an app. It is listed as unverified. */
export function Publish() {
  const [, navigate] = useLocation();
  const refresh = useWallet((state) => state.refresh);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amount = parseXlm(String(form.get("amount") ?? ""));
    if (amount === null) return setError("Give the spending limit as an amount of XLM. Use 0 for an app that takes no payments.");
    setBusy(true);
    setError(null);
    try {
      await api<{ app: AppManifest }>("/apps", {
        method: "POST",
        body: JSON.stringify({
          name: form.get("name"),
          description: form.get("description"),
          contracts: String(form.get("contracts") ?? "")
            .split(/[\s,]+/)
            .filter(Boolean),
          skillUrl: form.get("skillUrl"),
          limit: { token: NETWORK.nativeToken, amount: amount.toString(), periodDays: Number(form.get("periodDays")) },
        }),
      });
      await refresh();
      navigate("/apps");
    } catch (err) {
      setError(plainError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="screen">
      <BackBar href="/apps" />
      <h1 className="title">Publish an app</h1>
      <p className="lede">
        Anyone can publish. Your app is listed as unverified, and each user approves its limit before the agent can use
        it.
      </p>

      <form className="stack" style={{ marginTop: 32, gap: 22 }} onSubmit={submit}>
        <div className="field">
          <label htmlFor="name">Name</label>
          <input id="name" name="name" required maxLength={MANIFEST_LIMITS.maxName} autoComplete="off" />
        </div>
        <div className="field">
          <label htmlFor="description">What it does</label>
          <input id="description" name="description" maxLength={MANIFEST_LIMITS.maxDescription} autoComplete="off" />
        </div>
        <div className="field">
          <label htmlFor="contracts">Contract addresses</label>
          <textarea id="contracts" name="contracts" required placeholder="C…" spellCheck={false} />
          <small>One per line, up to {MANIFEST_LIMITS.maxContracts}. The agent can call these and pay only these.</small>
        </div>
        <div className="field">
          <label htmlFor="skillUrl">skill.md URL</label>
          <input id="skillUrl" name="skillUrl" type="url" required placeholder="https://…/skill.md" autoComplete="off" />
          <small>Tells the agent what it can do. It can describe calls. It can't widen permissions.</small>
        </div>
        <div className="split">
          <div className="field">
            <label htmlFor="amount">Limit (XLM)</label>
            <input id="amount" name="amount" inputMode="decimal" required defaultValue="5" autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="periodDays">Every (days)</label>
            <input
              id="periodDays"
              name="periodDays"
              type="number"
              min={1}
              max={MANIFEST_LIMITS.maxPeriodDays}
              required
              defaultValue={1}
            />
          </div>
        </div>
        {error ? (
          <p className="warn" role="alert">
            {error}
          </p>
        ) : null}
        <button className="btn btn-primary btn-block" disabled={busy}>
          {busy ? "Publishing…" : "Publish"}
        </button>
      </form>
    </main>
  );
}
