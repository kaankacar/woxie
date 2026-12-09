import { APP_RULE_DAYS, type AppManifest, type InstallPlan, formatXlm, isFreeApp } from "@agent-wallet/core";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Sheet } from "../components/Sheet";
import { TabBar } from "../components/TabBar";
import { NETWORK } from "../config";
import { dateInDays, periodText } from "../format";
import { dep } from "../wallet/services";
import { type InstalledView, plainError, useWallet } from "../wallet/store";

/** What the owner is about to allow. Every value comes from the rules that will be signed. */
function PermissionSheet({ plan, onClose }: { plan: InstallPlan; onClose: () => void }) {
  const install = useWallet((state) => state.install);
  const [busy, setBusy] = useState(false);
  const { manifest } = plan;

  const approve = async () => {
    setBusy(true);
    try {
      await install(plan);
      onClose();
    } catch {
      setBusy(false);
    }
  };

  const free = plan.limit === 0n;
  const limitText = `${formatXlm(plan.limit)} XLM ${periodText(manifest.limit.periodDays)}`;

  return (
    <Sheet label={`Install ${manifest.name}`} onClose={busy ? () => undefined : onClose}>
      <div className="sheet-app">
        <span className="app-icon is-large" aria-hidden="true">
          {manifest.icon ?? manifest.name.slice(0, 1)}
        </span>
        <div>
          <h2>Install {manifest.name}?</h2>
          {manifest.description ? <p className="lede">{manifest.description}</p> : null}
        </div>
      </div>

      <ul className="perm-list">
        <li data-ok="yes">Your agent can use {manifest.name} for you</li>
        {free ? (
          <li data-ok="no">It can't spend any of your funds</li>
        ) : (
          <>
            <li data-ok="yes">It can pay this app up to {limitText}</li>
            <li data-ok="no">It can't pay anyone else</li>
          </>
        )}
        <li data-ok="no">It can't change your wallet or your other apps</li>
        <li data-ok="yes">Ends {dateInDays(APP_RULE_DAYS)}, or when you remove it</li>
      </ul>

      <p className="note">
        Your account contract enforces these limits, not the agent.
        {plan.rules.length > 1 && dep?.account === "stock" ? ` Your wallet asks you ${plan.rules.length} times.` : ""}
      </p>

      {manifest.verified ? null : (
        <p className="warn" style={{ marginBottom: 20 }}>
          <b>Not verified</b>
          Anyone can publish an app. Nobody has checked this one.
        </p>
      )}

      <details className="perm-details">
        <summary>Details</summary>
        <dl className="facts">
          {manifest.contracts.map((contract) => (
            <div key={contract}>
              <dt>Can use this contract</dt>
              <dd className="mono">{contract}</dd>
            </div>
          ))}
          <div>
            <dt>Spending limit</dt>
            <dd>{free ? "None. No token rule is added." : limitText}</dd>
          </div>
        </dl>
      </details>

      <div className="stack">
        <button className="btn btn-primary btn-block" disabled={busy} onClick={approve}>
          {busy ? "Waiting for approval…" : "Approve"}
        </button>
        <button className="btn btn-quiet btn-block" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </Sheet>
  );
}

function allowanceText(view: InstalledView): string {
  const parts: string[] = [];
  if (view.allowance) {
    const period = view.manifest ? periodText(view.manifest.limit.periodDays) : "in this period";
    parts.push(`${formatXlm(view.allowance.remaining)} of ${formatXlm(view.allowance.limit)} XLM left ${period}`);
  } else if (view.manifest && isFreeApp(view.manifest)) {
    parts.push("No payments");
  }
  if (view.expiresInDays !== null) {
    parts.push(view.expiresInDays > 0 ? `${view.expiresInDays} days left` : "expired");
  }
  if (!view.usableHere) parts.push("installed on another device");
  return parts.join(" · ");
}

export function Apps() {
  const catalog = useWallet((state) => state.catalog);
  const installed = useWallet((state) => state.installed);
  const refresh = useWallet((state) => state.refresh);
  const planInstall = useWallet((state) => state.planInstall);
  const uninstall = useWallet((state) => state.uninstall);
  const working = useWallet((state) => state.working);
  const getTestFunds = useWallet((state) => state.getTestFunds);

  const [plan, setPlan] = useState<InstallPlan | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [checking, setChecking] = useState<string | null>(null);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const open = async (manifest: AppManifest) => {
    setMessage(null);
    setChecking(manifest.id);
    try {
      setPlan(await planInstall(manifest));
    } catch (err) {
      setMessage(plainError(err));
    } finally {
      setChecking(null);
    }
  };

  const installedIds = new Set(installed.map((view) => view.manifest?.id).filter(Boolean));
  const available = catalog.filter((manifest) => !installedIds.has(manifest.id));

  return (
    <main className="screen has-tabs">
      <header className="topbar">
        <h1 className="screen-title">Apps</h1>
        {NETWORK.id === "testnet" ? (
          <Link href="/apps/publish" className="link">
            Publish
          </Link>
        ) : null}
      </header>
      <p className="lede" style={{ marginTop: 8 }}>
        Your agent can act only inside apps you install here. Each one gets a limit your account enforces.
      </p>

      {NETWORK.friendbotUrl ? (
        <section className="group">
          <article className="app">
            <div className="app-head">
              <h2 className="app-name">
                Friendbot
                <span className="tag">testnet</span>
              </h2>
              <button className="btn btn-primary" disabled={working !== null} onClick={getTestFunds}>
                Get XLM
              </button>
            </div>
            <p>Free test funds. Sends 10,000 test XLM to this wallet. Nothing to install.</p>
          </article>
        </section>
      ) : null}

      {installed.length > 0 ? (
        <section className="group">
          <p className="section-label">Installed</p>
          {installed.map((view) => {
            const used =
              view.allowance && view.allowance.limit > 0n
                ? Number((view.allowance.spent * 100n) / view.allowance.limit)
                : 0;
            return (
              <article key={view.app.idPrefix} className="app">
                <div className="app-head">
                  <h2 className="app-name">
                    {view.manifest?.icon ? (
                      <span className="app-icon" aria-hidden="true">
                        {view.manifest.icon}
                      </span>
                    ) : null}
                    {view.manifest?.name ?? "Unlisted app"}
                  </h2>
                  <button className="btn btn-danger" disabled={working !== null} onClick={() => uninstall(view)}>
                    Remove
                  </button>
                </div>
                <p>
                  {view.manifest ? "" : "Woxie no longer lists this app. Remove it to end its permission. "}
                  {allowanceText(view)}
                </p>
                {view.allowance ? (
                  <div className="meter" aria-hidden="true">
                    <i style={{ width: `${Math.min(100, used)}%` }} />
                  </div>
                ) : null}
              </article>
            );
          })}
        </section>
      ) : null}

      <section className="group">
        <p className="section-label">Browse</p>
        {available.length === 0 ? <p className="lede">Nothing else to install yet.</p> : null}
        {available.map((manifest) => (
          <article key={manifest.id} className="app">
            <div className="app-head">
              <h2 className="app-name">
                {manifest.icon ? (
                  <span className="app-icon" aria-hidden="true">
                    {manifest.icon}
                  </span>
                ) : null}
                {manifest.name}
                <span className="tag">{manifest.verified ? "listed" : "unverified"}</span>
              </h2>
              <button className="btn" disabled={checking !== null || working !== null} onClick={() => open(manifest)}>
                {checking === manifest.id ? "Checking…" : "Install"}
              </button>
            </div>
            <p>
              {manifest.description ? `${manifest.description} ` : ""}
              {isFreeApp(manifest)
                ? "Takes no payments."
                : `Asks for up to ${formatXlm(BigInt(manifest.limit.amount))} XLM ${periodText(manifest.limit.periodDays)}.`}
            </p>
          </article>
        ))}
        {message ? (
          <p className="warn" role="alert">
            {message}
          </p>
        ) : null}
      </section>

      {plan ? <PermissionSheet plan={plan} onClose={() => setPlan(null)} /> : null}
      <TabBar />
    </main>
  );
}
