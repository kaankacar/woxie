import { shortAddress } from "@agent-wallet/core";
import { useState } from "react";
import { Link } from "wouter";
import { NetworkSheet } from "../components/NetworkSheet";
import { BackBar } from "../components/TopBar";
import { APP_NAME, NETWORK } from "../config";
import { NotificationsSection } from "../notify/NotificationsSection";
import { PqSection } from "../pq/PqSection";
import { dep } from "../wallet/services";
import { useWallet } from "../wallet/store";
import { walletSession } from "../wallets/connection";

export function Settings() {
  const account = useWallet((state) => state.account);
  const forget = useWallet((state) => state.forget);
  const [confirming, setConfirming] = useState(false);
  const [choosingNetwork, setChoosingNetwork] = useState(false);
  const owner = walletSession()?.address ?? null;
  if (!account) return null;

  return (
    <main className="screen">
      <BackBar />
      <h1 className="title">Settings</h1>

      <dl className="facts">
        <div>
          <dt>Wallet address</dt>
          <dd className="mono">{account}</dd>
        </div>
        <div>
          <dt>Network</dt>
          <dd>
            {NETWORK.name}
            <small className="muted"> · follows your wallet app at login</small>{" "}
            <button className="link" style={{ display: "inline", minHeight: 0, padding: 0, color: "var(--accent)" }} onClick={() => setChoosingNetwork(true)}>
              Switch
            </button>
          </dd>
        </div>
        {owner ? (
          <div>
            <dt>Owner</dt>
            <dd>
              Your wallet account <span className="mono">{shortAddress(owner)}</span>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Account contract</dt>
          <dd>{dep?.account === "stock" ? "OpenZeppelin smart account v0.8.0" : `${APP_NAME} account (OpenZeppelin v0.8.0 with an owner guard)`}</dd>
        </div>
      </dl>

      <NotificationsSection />

      <PqSection />

      <section className="explain">
        <h2>How the limits work</h2>
        <p>
          Each app you install gets its own permission in your account contract: which contract the agent may call, how
          much XLM it may pay that app, and for how long. The account checks every action against it. The agent can't
          change a permission, pay anyone else, or move funds outside an app.
        </p>
        <p>The owner, your own wallet app, can still approve anything. Removing an app removes its permission.</p>
      </section>

      <div className="stack" style={{ marginTop: 28 }}>
        <Link href="/receive" className="btn btn-block">
          Show my address
        </Link>
        {NETWORK.id === "testnet" ? (
          <Link href="/apps/publish" className="btn btn-block">
            Publish an app
          </Link>
        ) : null}
      </div>

      <div className="grow" />
      {choosingNetwork ? <NetworkSheet onClose={() => setChoosingNetwork(false)} /> : null}

      {confirming ? (
        <div className="stack" style={{ marginTop: 32 }}>
          <p className="note" style={{ margin: 0 }}>
            This removes the wallet from this device only. The account and its funds stay on Stellar. Log in with the same
            wallet to open it again.
          </p>
          <button className="btn btn-danger btn-block" onClick={forget}>
            Remove from this device
          </button>
          <button className="btn btn-quiet btn-block" onClick={() => setConfirming(false)}>
            Keep it
          </button>
        </div>
      ) : (
        <button className="link" style={{ alignSelf: "center", marginTop: 32 }} onClick={() => setConfirming(true)}>
          Remove wallet from this device
        </button>
      )}
    </main>
  );
}
