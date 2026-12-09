import { formatXlm, shortAddress } from "@agent-wallet/core";
import { useEffect, useState } from "react";
import { refreshKaleBalance } from "../apps/kale";
import { NETWORK } from "../config";
import {
  type WithdrawToken,
  addTrustline,
  needsTrustline,
  ownerWallet,
  parseAmount,
  sendToOwner,
  tokenBalance,
  withdrawTokens,
} from "../wallet/withdraw";
import { plainError, useWallet } from "../wallet/store";
import { Sheet } from "./Sheet";

/** Sends XLM or KALE from the wallet to the owner's wallet app. Adds the KALE trustline first when it is missing. */
export function WithdrawSheet({
  onClose,
  token: initialToken = "XLM",
  amount: initialAmount = "",
}: {
  onClose: () => void;
  token?: WithdrawToken;
  amount?: string;
}) {
  const account = useWallet((state) => state.account);
  const refreshBalance = useWallet((state) => state.refreshBalance);
  const log = useWallet((state) => state.log);
  const owner = ownerWallet();
  const tokens = withdrawTokens();
  const [token, setToken] = useState<WithdrawToken>(tokens.includes(initialToken) ? initialToken : "XLM");
  const [amount, setAmount] = useState(initialAmount);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<string | null>(null);

  useEffect(() => {
    setBalance(null);
    if (account) void tokenBalance(account, token).then(setBalance).catch(() => setBalance(0n));
  }, [account, token]);

  if (!account) return null;
  const stroops = amount.trim().toLowerCase() === "all" ? balance : parseAmount(amount);
  const tooMuch = stroops !== null && balance !== null && stroops > balance;

  const send = async () => {
    if (!owner || stroops === null || tooMuch) return;
    setError(null);
    try {
      if (await needsTrustline(token, owner)) {
        setStep(`Your wallet can't hold ${token} yet. Approve adding ${token} in your wallet app…`);
        await addTrustline(owner);
      }
      setStep("Approve the transfer in your wallet app…");
      const sent = await sendToOwner(account, owner, token, stroops);
      setHash(sent);
      setStep(null);
      log({ kind: "paid", text: `Sent ${formatXlm(stroops)} ${token} to your wallet ${shortAddress(owner)}`, hash: sent });
      void refreshBalance().catch(() => undefined);
      if (token === "KALE") void refreshKaleBalance(account);
    } catch (err) {
      setStep(null);
      setError(plainError(err));
    }
  };

  return (
    <Sheet label="Send to your wallet" onClose={step ? () => undefined : onClose}>
      <h2>Send to your wallet</h2>
      {!owner ? (
        <p className="note">This wallet's owner is not a wallet app, so there is no address to send to.</p>
      ) : hash ? (
        <>
          <p className="lede">
            Sent {stroops !== null ? formatXlm(stroops) : ""} {token} to {shortAddress(owner)}.{" "}
            <a href={NETWORK.explorerTx(hash)} target="_blank" rel="noreferrer">
              View transaction
            </a>
          </p>
          <button className="btn btn-block" onClick={onClose}>
            Done
          </button>
        </>
      ) : (
        <>
          {tokens.length > 1 ? (
            <div className="btn-row" role="radiogroup" aria-label="Token">
              {tokens.map((item) => (
                <button
                  key={item}
                  role="radio"
                  aria-checked={token === item}
                  className={`btn${token === item ? " btn-primary" : ""}`}
                  disabled={step !== null}
                  onClick={() => setToken(item)}
                >
                  {item}
                </button>
              ))}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="withdraw-amount">Amount</label>
            <div className="field-row">
              <input
                id="withdraw-amount"
                inputMode="decimal"
                placeholder="0"
                value={amount}
                disabled={step !== null}
                onChange={(event) => setAmount(event.target.value)}
                aria-label="Amount"
              />
              <button className="link" disabled={balance === null || step !== null} onClick={() => balance !== null && setAmount(formatXlm(balance).replace(/,/g, ""))}>
                Max
              </button>
            </div>
            <small>
              {balance === null ? "Reading your balance…" : `You have ${formatXlm(balance)} ${token}.`}
              {tooMuch ? " That is more than you have." : ""}
            </small>
          </div>
          <p className="note">
            To your wallet app's account <span className="mono">{shortAddress(owner)}</span>. You approve it there.
            {token === "KALE" ? " If that account can't hold KALE yet, you approve adding it first." : ""}
          </p>
          {step ? <p className="note" role="status">{step}</p> : null}
          {error ? (
            <p className="warn" role="alert">
              {error}
            </p>
          ) : null}
          <button className="btn btn-primary btn-block" disabled={stroops === null || tooMuch || step !== null} onClick={() => void send()}>
            {step ? "Waiting for your wallet…" : `Send ${stroops !== null ? formatXlm(stroops) : ""} ${token}`}
          </button>
        </>
      )}
    </Sheet>
  );
}
