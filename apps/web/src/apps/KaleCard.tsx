import { useEffect, useState } from "react";
import { countdown, timeAgo } from "../format";
import { plainError, useWallet } from "../wallet/store";
import { KALE_FARM, farmRound, kaleText, refreshStake, roundBusy, sendWorkNow, setAutofarm, useKale } from "./kale";
import { StakeSheet } from "./StakeSheet";
import { refreshCloud, turnOffCloud, turnOnCloud, useCloud } from "./tractor";

/** Re-renders every second while something is counting down. */
function useTicker(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active]);
  return Math.floor(now / 1000);
}

/** The KALE round on this device: plant, hashing, work, harvest. One tap starts a round. */
export function KaleCard({ compact = false }: { compact?: boolean }) {
  const round = useKale((state) => state.round);
  const pending = useKale((state) => state.pending);
  const balance = useKale((state) => state.balance);
  const lastHarvest = useKale((state) => state.lastHarvest);
  const auto = useKale((state) => state.auto);
  const autoRounds = useKale((state) => state.autoRounds);
  const installed = useWallet((state) => state.installed);
  const cloud = useCloud((state) => state.status);
  const cloudBusy = useCloud((state) => state.busy);
  const cloudError = useCloud((state) => state.error);
  const stakePerRound = useKale((state) => state.stakePerRound);
  const stakeLeft = useKale((state) => state.stakeLeft);
  const [staking, setStaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = roundBusy(round);

  // KaleFail Tractor runs on the server. Read what it did now and then.
  useEffect(() => {
    if (compact) return;
    void refreshCloud();
    const timer = setInterval(() => void refreshCloud(), 60_000);
    return () => clearInterval(timer);
  }, [compact]);
  const now = useTicker(busy || pending.length > 0);

  const view = installed.find((candidate) => candidate.manifest?.contracts.includes(KALE_FARM ?? ""));
  const stakeRuleId = view?.app.stakeRule?.id ?? null;
  useEffect(() => {
    if (!compact) void refreshStake(view);
    // The rule id is enough to know when to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact, stakeRuleId]);
  if (!KALE_FARM) return null;

  const start = async () => {
    if (!view) return;
    setError(null);
    try {
      await farmRound(view);
    } catch (err) {
      // A failed round already shows its reason in the status line. Show other errors once, here.
      if (useKale.getState().round?.phase !== "failed") setError(plainError(err));
    }
  };

  let status: string;
  let detail: string | null = null;
  switch (round?.phase) {
    case "waiting":
      status = "Waiting for a fresh block";
      detail = `Plants in ${countdown((round.plantAt ?? now) - now)}`;
      break;
    case "planting":
      status = "Planting…";
      break;
    case "working":
      status = round.zeros === null ? "Hashing on this device…" : `Hashing · best ${round.zeros} zeros`;
      detail = `Sends the work in ${countdown((round.sendAt ?? now) - now)}${round.rate ? ` · ${round.rate.toLocaleString("en-US")} hashes/s` : ""}`;
      break;
    case "sending":
      status = "Sending the work…";
      break;
    case "worked":
      status = `Worked block ${round.index} with ${round.zeros} zeros`;
      detail = pending.length > 0 ? "The harvest comes in when the block closes." : null;
      break;
    case "failed":
      status = round.error ?? "The round did not go through.";
      break;
    default:
      status = view ? "Ready to farm" : "Install KALE Farm to start";
  }

  return (
    <section className={`kale${compact ? " is-compact" : ""}`} aria-label="KALE Farm">
      <div className="kale-head">
        <span className="kale-icon" aria-hidden="true">
          🥬
        </span>
        <div className="kale-title">
          <p className="kale-name">KALE Farm</p>
          <p className="kale-balance">{balance === null ? "…" : kaleText(balance)}</p>
        </div>
        {view && !busy && !auto ? (
          <button className="btn btn-primary kale-go" onClick={start}>
            Farm a round
          </button>
        ) : null}
      </div>

      <p className="kale-status" data-phase={round?.phase ?? "idle"}>
        {status}
      </p>
      {detail ? <p className="kale-detail">{detail}</p> : null}
      {round?.phase === "working" ? (
        <button className="link kale-now" onClick={sendWorkNow}>
          Send the work now
        </button>
      ) : null}
      {pending.length > 0 && round?.phase !== "working" ? (
        <p className="kale-detail">
          {pending.length === 1 ? "1 block" : `${pending.length} blocks`} waiting for harvest
        </p>
      ) : null}
      {lastHarvest ? (
        <p className="kale-detail">
          Last harvest: +{kaleText(lastHarvest.reward)}{" "}
          {(lastHarvest.blocks ?? 1) > 1 ? `from ${lastHarvest.blocks} blocks` : `from block ${lastHarvest.index}`}
        </p>
      ) : null}
      {busy && !compact && !auto ? <p className="kale-note">Keep this app open until the work is sent.</p> : null}
      {view && !compact ? (
        <label className="switch-row">
          <span>
            <b>Autofarm{auto && autoRounds > 0 ? ` · ${autoRounds} ${autoRounds === 1 ? "round" : "rounds"}` : ""}</b>
            Plants, works, and harvests in every block while this app is open. The screen stays on.
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={auto}
            onChange={(event) => setAutofarm(event.target.checked)}
            aria-label="Autofarm"
          />
        </label>
      ) : null}
      {view && !compact ? (
        <div className="switch-row">
          <span>
            <b>Stake{view.app.stakeRule && stakePerRound > 0n ? ` · ${kaleText(stakePerRound)} a round` : ""}</b>
            {view.app.stakeRule
              ? stakePerRound > 0n
                ? `${stakeLeft !== null ? `${kaleText(stakeLeft)} left today. ` : ""}A stake earns a bigger share and comes back at harvest.`
                : "Staking is allowed but off. Rounds plant with no stake."
              : "Rounds plant with no stake. A stake earns a bigger share of each block."}
          </span>
          <button className="btn kale-go" onClick={() => setStaking(true)}>
            {view.app.stakeRule ? "Change" : "Stake"}
          </button>
        </div>
      ) : null}
      {staking && view ? <StakeSheet view={view} onClose={() => setStaking(false)} /> : null}
      {cloud && view && !compact ? (
        <label className="switch-row">
          <span>
            <b>
              KaleFail Tractor
              {cloud.enabled ? ` · ${cloud.rounds} ${cloud.rounds === 1 ? "round" : "rounds"} · ${kaleText(BigInt(cloud.harvested))}` : ""}
            </b>
            {cloudBusy ??
              (cloud.enabled
                ? cloud.lastNote && cloud.lastRun
                  ? `Last run ${timeAgo(Date.parse(cloud.lastRun)) === "now" ? "just now" : `${timeAgo(Date.parse(cloud.lastRun))} ago`}: ${cloud.lastNote}`
                  : `On. It runs ${cloud.schedule}, even when your phone is locked.`
                : `Keeps farming when your phone is locked. Runs ${cloud.schedule}. You approve it once in your wallet, and it can only use KALE Farm. KaleFail Tractor is by ElliotFriend.`)}
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={cloud.enabled}
            disabled={cloudBusy !== null}
            onChange={(event) => void (event.target.checked ? turnOnCloud() : turnOffCloud()).catch(() => undefined)}
            aria-label="KaleFail Tractor"
          />
        </label>
      ) : null}
      {cloudError ? (
        <p className="kale-status" data-phase="failed" role="alert">
          {cloudError}
        </p>
      ) : null}
      {error ? (
        <p className="kale-status" data-phase="failed" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
