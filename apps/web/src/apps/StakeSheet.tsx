import { formatXlm, parseXlm } from "@agent-wallet/core";
import { useState } from "react";
import { Sheet } from "../components/Sheet";
import { type InstalledView, plainError } from "../wallet/store";
import { allowStaking, setStakePerRound, useKale } from "./kale";

/**
 * Staking KALE: a bigger share of each block. The stake is burned at plant and comes back
 * at harvest with the reward, when the work step lands in time.
 */
export function StakeSheet({ view, onClose }: { view: InstalledView; onClose: () => void }) {
  const stakePerRound = useKale((state) => state.stakePerRound);
  const balance = useKale((state) => state.balance);
  const hasRule = view.app.stakeRule !== null;
  const [perRound, setPerRound] = useState(stakePerRound > 0n ? formatXlm(stakePerRound).replace(/,/g, "") : "1");
  const [dailyLimit, setDailyLimit] = useState("10");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const round = parseXlm(perRound);
    const limit = parseXlm(dailyLimit);
    if (round === null || round <= 0n) return setError("Give the stake of a round in KALE.");
    setBusy(true);
    setError(null);
    try {
      if (hasRule) setStakePerRound(round);
      else {
        if (limit === null || limit < round) throw new Error("The daily limit must be at least the stake of a round.");
        await allowStaking(view, round, limit);
      }
      onClose();
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  };

  return (
    <Sheet label="Stake KALE" onClose={busy ? () => undefined : onClose}>
      <h2>Stake KALE</h2>
      <p className="lede">
        A stake earns a bigger share of each block. It is burned when the round plants and comes back with the reward at
        harvest. If the work step does not land in time, the stake is lost.
      </p>

      <div className="split" style={{ marginTop: 22 }}>
        <div className="field">
          <label htmlFor="per-round">Each round (KALE)</label>
          <input id="per-round" inputMode="decimal" value={perRound} onChange={(event) => setPerRound(event.target.value)} />
        </div>
        {hasRule ? null : (
          <div className="field">
            <label htmlFor="daily-limit">Daily limit (KALE)</label>
            <input id="daily-limit" inputMode="decimal" value={dailyLimit} onChange={(event) => setDailyLimit(event.target.value)} />
          </div>
        )}
      </div>
      <p className="note" style={{ marginTop: 14 }}>
        {balance !== null ? `You hold ${formatXlm(balance)} KALE. ` : ""}A round stakes only when the wallet holds enough.
        {hasRule
          ? " The daily limit is already set in your account."
          : " Your account will let the agent burn at most the daily limit, and never send KALE anywhere. You approve this once in your wallet."}
        {" "}The cloud tractor farms with no stake for now.
      </p>

      {error ? (
        <p className="warn" role="alert" style={{ marginBottom: 16 }}>
          {error}
        </p>
      ) : null}

      <div className="stack">
        <button className="btn btn-primary btn-block" disabled={busy} onClick={save}>
          {busy ? "Waiting for approval…" : hasRule ? "Save" : "Allow staking"}
        </button>
        {hasRule && stakePerRound > 0n ? (
          <button
            className="btn btn-block"
            disabled={busy}
            onClick={() => {
              setStakePerRound(0n);
              onClose();
            }}
          >
            Stop staking
          </button>
        ) : null}
        <button className="btn btn-quiet btn-block" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </Sheet>
  );
}
