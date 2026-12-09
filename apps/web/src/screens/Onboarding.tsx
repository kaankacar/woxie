import { useState } from "react";
import { WalletPicker } from "../components/WalletPicker";
import { Intro } from "../intro/Intro";
import { ownerKind } from "../signer";
import { useWallet } from "../wallet/store";
import { usingTestWallet } from "../wallets/connection";
import { type WalletId, detectEnvironment, environmentName } from "../wallets/providers";

/** The login. The user's own wallet (Varial or LOBSTR) is the only way in. */
export function Onboarding() {
  const loginWithWallet = useWallet((state) => state.loginWithWallet);
  const createWallet = useWallet((state) => state.createWallet);
  const working = useWallet((state) => state.working);
  const [picking, setPicking] = useState(false);
  const busy = working !== null;

  // Inside Varial's or LOBSTR's own browser there is nothing to pick.
  const inWallet = environmentName(detectEnvironment());
  // Developer path only: `?owner=passkey` or `?owner=device-key` keeps the other owner kinds testable.
  const developerKind = ownerKind();

  const start = () => {
    if (inWallet) return void loginWithWallet("walletconnect");
    if (usingTestWallet()) return void loginWithWallet("varial");
    setPicking(true);
  };

  const pick = (id: WalletId) => {
    setPicking(false);
    void loginWithWallet(id);
  };

  return (
    <main className="screen onboarding">
      <Intro />
      <div>
        <h1 className="title">Meet Woxie.</h1>
        <p className="lede">
          A Stellar wallet with an agent that plays, pays, and farms for you. It acts only inside apps you install, within
          limits your account enforces.
        </p>
      </div>

      <div className="stack">
        <button className="btn btn-primary btn-block" disabled={busy} onClick={start}>
          {working ?? (inWallet ? `Continue with ${inWallet}` : "Continue with Varial or LOBSTR")}
        </button>
        {developerKind !== "wallet" ? (
          <button className="btn btn-quiet btn-block" disabled={busy} onClick={() => createWallet(developerKind)}>
            Create wallet
          </button>
        ) : null}
      </div>

      <p className="fine">Your wallet's account becomes the owner. Nothing new to write down.</p>

      {picking ? <WalletPicker onPick={pick} onClose={() => setPicking(false)} /> : null}
    </main>
  );
}
