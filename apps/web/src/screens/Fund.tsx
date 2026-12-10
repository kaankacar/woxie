import { formatXlm, parseXlm, shortAddress } from "@agent-wallet/core";
import { useState } from "react";
import { useLocation } from "wouter";
import { BackBar } from "../components/TopBar";
import { WalletPicker } from "../components/WalletPicker";
import { sendFunds } from "../fund/fund";
import { plainError, useWallet } from "../wallet/store";
import { logInWithWallet, walletSession } from "../wallets/connection";
import type { WalletId } from "../wallets/providers";

/**
 * Add funds from the user's own wallet: one signed token transfer
 * from its G account to this wallet's C address.
 */
export function Fund() {
  const [, navigate] = useLocation();
  const account = useWallet((state) => state.account);
  const refreshBalance = useWallet((state) => state.refreshBalance);

  const [amount, setAmount] = useState("10");
  const [from, setFrom] = useState<string | null>(() => walletSession()?.address ?? null);
  const [picking, setPicking] = useState(false);
  const [phase, setPhase] = useState<"idle" | "connecting" | "signing" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  const stroops = parseXlm(amount);
  const valid = stroops !== null && stroops > 0n;

  const connect = async (id: WalletId) => {
    setPicking(false);
    setError(null);
    setPhase("connecting");
    try {
      setFrom((await logInWithWallet(id)).address);
    } catch (err) {
      setError(plainError(err));
    } finally {
      setPhase("idle");
    }
  };

  const send = async () => {
    if (!account || !from || !valid) return;
    setError(null);
    setPhase("signing");
    try {
      await sendFunds(from, account, stroops);
      setPhase("done");
      await refreshBalance();
      setTimeout(() => navigate("/"), 1_200);
    } catch (err) {
      setError(plainError(err));
      setPhase("idle");
    }
  };

  return (
    <main className="screen">
      <BackBar />
      <h1 className="title">Add funds</h1>
      <p className="lede">Send XLM from your own wallet to this one. One approval.</p>

      <div className="amount-input">
        <input
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          inputMode="decimal"
          aria-label="Amount in XLM"
          autoComplete="off"
        />
        <span>XLM</span>
      </div>

      <div className="stack">
        {from ? (
          <>
            <button className="btn btn-primary btn-block" disabled={!valid || phase !== "idle"} onClick={send}>
              {phase === "signing"
                ? "Approve it in your wallet…"
                : phase === "done"
                  ? "Received"
                  : `Send ${valid ? formatXlm(stroops) : ""} XLM`}
            </button>
            <p className="fine">
              From <span className="mono">{shortAddress(from)}</span>
            </p>
          </>
        ) : (
          <button className="btn btn-primary btn-block" disabled={phase !== "idle"} onClick={() => setPicking(true)}>
            {phase === "connecting" ? "Connecting…" : "Connect Varial"}
          </button>
        )}
      </div>

      {error ? (
        <p className="warn" role="alert" style={{ marginTop: 20 }}>
          {error}
        </p>
      ) : null}

      {picking ? (
        <WalletPicker onPick={connect} onClose={() => setPicking(false)} title="Add funds from Varial" about="Varial sends XLM to this wallet. You approve it there." />
      ) : null}
    </main>
  );
}
