import { useEffect } from "react";
import { Redirect, Route, Switch } from "wouter";
import { StatusLine } from "./components/StatusLine";
import { NETWORK } from "./config";
import { NETWORK_READY, switchNetwork } from "./network";
import { Activity } from "./screens/Activity";
import { Agent } from "./screens/Agent";
import { Apps } from "./screens/Apps";
import { Fund } from "./screens/Fund";
import { Home } from "./screens/Home";
import { Onboarding } from "./screens/Onboarding";
import { Publish } from "./screens/Publish";
import { Receive } from "./screens/Receive";
import { Settings } from "./screens/Settings";
import { clearResumeLogin, useWallet } from "./wallet/store";
import { walletConnection } from "./wallets/connection";

/** The wallet is on a network where this app's contracts are not deployed. */
function NetworkUnavailable() {
  const again = async () => {
    clearResumeLogin();
    await walletConnection.disconnect().catch(() => undefined);
    switchNetwork("testnet");
  };
  return (
    <main className="screen">
      <div className="grow" />
      <h1 className="title">Your wallet is on {NETWORK.name}.</h1>
      <p className="lede">
        This wallet does not work on {NETWORK.name} yet. Switch your wallet to Testnet, then log in again.
      </p>
      <div className="stack" style={{ marginTop: 28 }}>
        <button className="btn btn-primary btn-block" onClick={again}>
          Log in again
        </button>
      </div>
    </main>
  );
}

export function App() {
  const status = useWallet((state) => state.status);
  const boot = useWallet((state) => state.boot);

  useEffect(() => {
    if (NETWORK_READY) void boot();
  }, [boot]);

  if (!NETWORK_READY) return <NetworkUnavailable />;

  if (status === "booting") {
    return (
      <div className="boot" role="status" aria-label="Loading">
        <i />
      </div>
    );
  }

  if (status === "onboarding") {
    return (
      <>
        <Onboarding />
        <StatusLine />
      </>
    );
  }

  return (
    <>
      <Switch>
        <Route path="/" component={Home} />
        <Route path="/apps" component={Apps} />
        <Route path="/apps/publish" component={Publish} />
        <Route path="/agent" component={Agent} />
        <Route path="/activity" component={Activity} />
        <Route path="/settings" component={Settings} />
        <Route path="/receive" component={Receive} />
        <Route path="/fund" component={Fund} />
        <Route>
          <Redirect to="/" />
        </Route>
      </Switch>
      <StatusLine />
    </>
  );
}
