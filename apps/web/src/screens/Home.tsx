import { formatXlm, isFreeApp, shortAddress } from "@agent-wallet/core";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { agentSeen } from "../agent/Intro";
import { KaleCard } from "../apps/KaleCard";
import { KALE_FARM, kaleText, resumeKale, useKale } from "../apps/kale";
import { Icon } from "../components/Icon";
import { NetworkSheet } from "../components/NetworkSheet";
import { WithdrawSheet } from "../components/WithdrawSheet";
import { ownerWallet } from "../wallet/withdraw";
import { TabBar } from "../components/TabBar";
import { APP_NAME, NETWORK } from "../config";
import { useWallet } from "../wallet/store";
import { ActivityRows } from "./Activity";

const BALANCE_POLL_MS = 8_000;

/** A stable color for an address, so the avatar looks the same on every visit. */
function avatarColor(account: string): string {
  let hash = 0;
  for (const char of account) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 55% 42%)`;
}

export function Home() {
  const account = useWallet((state) => state.account);
  const balance = useWallet((state) => state.balance);
  const activity = useWallet((state) => state.activity);
  const installed = useWallet((state) => state.installed);
  const working = useWallet((state) => state.working);
  const getTestFunds = useWallet((state) => state.getTestFunds);
  const refreshBalance = useWallet((state) => state.refreshBalance);
  const kaleBalance = useKale((state) => state.balance);
  const [choosingNetwork, setChoosingNetwork] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  // Points new users at the agent until they open it once.
  const [agentNew] = useState(() => !agentSeen());

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refreshBalance().catch(() => undefined);
    }, BALANCE_POLL_MS);
    return () => clearInterval(timer);
  }, [refreshBalance]);

  // KALE: show the balance, harvest closed blocks, and finish a round a reload cut off.
  useEffect(() => {
    if (account && KALE_FARM) void resumeKale(account);
  }, [account]);

  if (!account) return null;
  const apps = installed.filter((view) => view.manifest);
  const kaleInstalled = KALE_FARM !== null && apps.some((view) => view.manifest!.contracts.includes(KALE_FARM!));
  const showAgentInvite = agentNew && apps.length > 0;

  return (
    <main className="screen has-tabs">
      <header className="topbar">
        <Link href="/settings" className="account-chip" aria-label="Settings">
          <span className="avatar" style={{ background: avatarColor(account) }} aria-hidden="true">
            {account.slice(1, 3)}
          </span>
          <span className="account-text">
            <b>{APP_NAME}</b>
            <small className="mono">{shortAddress(account)}</small>
          </span>
        </Link>
        <button className="net-pill" data-net={NETWORK.id} onClick={() => setChoosingNetwork(true)} aria-label={`Network: ${NETWORK.name}. Change`}>
          {NETWORK.name} ▾
        </button>
      </header>

      <section className="balance" aria-label="Balance">
        <div className={`balance-amount${balance === null ? " is-loading" : ""}`}>{balance === null ? "0" : formatXlm(balance)}</div>
        <p className="balance-meta">XLM</p>
      </section>

      <nav className="actions" aria-label="Wallet actions">
        <Link href="/fund" className="action">
          <span className="action-icon">
            <Icon name="plus" />
          </span>
          Add funds
        </Link>
        <Link href="/receive" className="action">
          <span className="action-icon">
            <Icon name="receive" />
          </span>
          Receive
        </Link>
        {NETWORK.friendbotUrl ? (
          <button className="action" aria-label="Get test XLM" disabled={working !== null} onClick={getTestFunds}>
            <span className="action-icon">
              <Icon name="drop" />
            </span>
            Test XLM
          </button>
        ) : null}
        <Link href="/agent" className="action">
          <span className="action-icon is-accent">
            <Icon name="agent" />
          </span>
          Agent
        </Link>
      </nav>

      {showAgentInvite ? (
        <Link href="/agent" className="kale-invite agent-invite">
          <span className="agent-invite-icon" aria-hidden="true">
            <Icon name="agent" size={22} />
          </span>
          <span>
            <b>Meet your agent</b>
            Tell it what to do in your apps, in your own words. See what it can do.
          </span>
        </Link>
      ) : null}

      {kaleInstalled ? <KaleCard /> : null}
      {KALE_FARM && !kaleInstalled ? (
        <Link href="/apps" className="kale-invite">
          <span aria-hidden="true">🥬</span>
          <span>
            <b>Farm KALE for free</b>
            Install KALE Farm. Your phone does the work, the agent does the rest.
          </span>
        </Link>
      ) : null}

      <section className="group">
        <div className="section-head">
          <p className="section-label">Tokens</p>
          {ownerWallet() ? (
            <button className="link" onClick={() => setWithdrawing(true)}>
              Send to wallet
            </button>
          ) : null}
        </div>
        <ul className="rows">
          <li className="row">
            <span className="row-icon token" aria-hidden="true">
              ✦
            </span>
            <span className="row-main">
              Stellar Lumens
              <small>XLM</small>
            </span>
            <span className="row-side strong">{balance === null ? "…" : formatXlm(balance)}</span>
          </li>
          {KALE_FARM ? (
            <li className="row">
              <span className="row-icon token" aria-hidden="true">
                🥬
              </span>
              <span className="row-main">
                KALE
                <small>Farmed on Stellar</small>
              </span>
              <span className="row-side strong">{kaleBalance === null ? "…" : kaleText(kaleBalance).replace(" KALE", "")}</span>
            </li>
          ) : null}
        </ul>
      </section>

      <section className="group">
        <div className="section-head">
          <p className="section-label">Your apps</p>
          <Link href="/apps" className="link">
            {apps.length > 0 ? "Manage" : "Browse"}
          </Link>
        </div>
        {apps.length === 0 ? (
          <Link href="/apps" className="empty-card">
            Install an app, and your agent can act in it within limits your account enforces.
          </Link>
        ) : (
          <div className="tiles">
            {apps.map((view) => {
              const manifest = view.manifest!;
              const example = manifest.examples?.[0];
              const note = isFreeApp(manifest)
                ? "No payments"
                : view.allowance
                  ? `${formatXlm(view.allowance.remaining)} XLM left`
                  : "";
              return (
                <Link
                  key={manifest.id}
                  href={example ? `/agent?ask=${encodeURIComponent(example)}` : "/agent"}
                  className="tile"
                >
                  <span className="tile-icon" aria-hidden="true">
                    {manifest.icon ?? manifest.name.slice(0, 1)}
                  </span>
                  <span className="tile-name">{manifest.name}</span>
                  <small>{note}</small>
                </Link>
              );
            })}
          </div>
        )}
      </section>

      {activity.length > 0 ? (
        <section className="group">
          <div className="section-head">
            <p className="section-label">Recent</p>
            <Link href="/activity" className="link">
              See all
            </Link>
          </div>
          <ActivityRows items={activity.slice(0, 4)} />
        </section>
      ) : null}

      {choosingNetwork ? <NetworkSheet onClose={() => setChoosingNetwork(false)} /> : null}
      {withdrawing ? <WithdrawSheet onClose={() => setWithdrawing(false)} token={kaleInstalled ? "KALE" : "XLM"} /> : null}
      <TabBar />
    </main>
  );
}
