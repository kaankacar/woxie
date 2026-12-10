import { type PqStatus, confirmationWords, isRecoveryCode, newRecoveryCode } from "@agent-wallet/core";
import { useEffect, useState } from "react";
import { HomeScreenSheet } from "../components/HomeScreenSheet";
import { Sheet } from "../components/Sheet";
import { inAppBrowser } from "../notify/homeScreen";
import { IN_APP_MESSAGE } from "../signer/pqPasskey";
import { APP_NAME } from "../config";
import { plainError } from "../wallet/store";
import {
  hasPasskey,
  isThisWalletsCode,
  pqAvailable,
  pqStatus,
  preparePasskey,
  recoverPq,
  removeRecoveryRule,
  turnOffPq,
  turnOnPq,
  useExistingPasskey,
} from "./pqActions";

type Step = "about" | "passkey" | "code" | "confirm" | "enter" | "approve" | "done";

/**
 * Turning protection on: what changes, the passkey, the recovery code, then the wallet app's approvals.
 * `resumeKey`: a setup that stopped after its first approval. The recovery rule is there already, so the
 * user types its code instead of getting a new one, and only the second approval is left.
 */
function TurnOnSheet({ onClose, onDone, resumeKey }: { onClose: () => void; onDone: () => void; resumeKey?: Uint8Array }) {
  const resume = resumeKey !== undefined;
  const [step, setStep] = useState<Step>(resume ? "passkey" : "about");
  const [newCode] = useState(newRecoveryCode);
  const [typed, setTyped] = useState("");
  const code = resume ? typed : newCode;
  // The words to type back. Only a new code is checked this way; a resumed setup checks against the rule.
  const [asked] = useState(() => confirmationWords(newCode));
  const [answers, setAnswers] = useState<string[]>(asked.map(() => ""));
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (task: () => Promise<void>, next: Step) => {
    setError(null);
    try {
      await task();
      setStep(next);
    } catch (err) {
      setError(plainError(err));
    } finally {
      setBusy(null);
    }
  };

  const matches = asked.every((item, i) => answers[i].trim().toLowerCase() === item.word);

  return (
    <Sheet label="Post-quantum protection" onClose={busy ? () => undefined : onClose}>
      <h2>Post-quantum protection</h2>
      {step === "about" ? (
        <>
          <ul className="intro-rules">
            <li>Your wallet app's key is not safe from a future quantum computer. This adds a second, post-quantum key (ML-DSA) next to it.</li>
            <li>After this, every owner action needs both: your wallet app and a passkey on this device.</li>
            <li>You get a 24-word recovery code. If you lose the passkey, the code turns the protection off. Anyone with the code controls this wallet, so keep it offline.</li>
            <li>Your address, balance, apps and KaleFail Tractor stay the same. The agent keeps working inside its limits.</li>
          </ul>
          <button className="btn btn-primary btn-block" onClick={() => setStep("passkey")}>
            Continue
          </button>
        </>
      ) : null}

      {step === "passkey" ? (
        <>
          <p className="lede">
            {resume
              ? "Finish the setup you started. First the passkey, then your recovery code, then one approval."
              : `Make a passkey for ${APP_NAME}. Its post-quantum key is made from it each time and never stored.`}
          </p>
          <p className="note">It needs a passkey manager with PRF: iCloud Keychain (iOS 18 or later), Google Password Manager, or 1Password.</p>
          {resume && hasPasskey() ? (
            <button
              className="btn btn-primary btn-block"
              disabled={busy !== null}
              onClick={() => {
                setBusy("passkey");
                void run(useExistingPasskey, "enter");
              }}
            >
              {busy ? "Waiting for the passkey…" : "Use my passkey"}
            </button>
          ) : null}
          <button
            className={`btn btn-block${resume && hasPasskey() ? "" : " btn-primary"}`}
            disabled={busy !== null}
            onClick={() => {
              setBusy("passkey");
              // No await before this: the browser asks for the passkey only during the tap.
              void run(preparePasskey, resume ? "enter" : "code");
            }}
          >
            {busy ? "Waiting for the passkey…" : resume && hasPasskey() ? "Make a new passkey" : "Make a passkey"}
          </button>
        </>
      ) : null}

      {step === "code" ? (
        <>
          <p className="lede">Write these 24 words down, in order, on paper. Don't take a screenshot.</p>
          <ol className="recovery-words">
            {code.split(" ").map((word, i) => (
              <li key={i}>
                <span className="word-n">{i + 1}</span>
                {word}
              </li>
            ))}
          </ol>
          <label className="check-row">
            <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} />
            I wrote them down. Anyone with them controls this wallet.
          </label>
          <button className="btn btn-primary btn-block" disabled={!saved} onClick={() => setStep("confirm")}>
            Continue
          </button>
        </>
      ) : null}

      {step === "confirm" ? (
        <>
          <p className="lede">Type two of the words, to check.</p>
          {asked.map((item, i) => (
            <div className="field" key={item.index}>
              <label htmlFor={`pq-word-${item.index}`}>Word {item.index + 1}</label>
              <input
                id={`pq-word-${item.index}`}
                autoCapitalize="none"
                autoComplete="off"
                value={answers[i]}
                onChange={(event) => setAnswers(answers.map((value, j) => (j === i ? event.target.value : value)))}
              />
            </div>
          ))}
          <button className="btn btn-primary btn-block" disabled={!matches} onClick={() => setStep("approve")}>
            Continue
          </button>
          <button className="btn btn-quiet btn-block" onClick={() => setStep("code")}>
            Show the words again
          </button>
        </>
      ) : null}

      {step === "enter" ? (
        <>
          <p className="lede">Type the 24-word recovery code you wrote down when you started.</p>
          <div className="field">
            <label htmlFor="pq-resume-code">Recovery code</label>
            <textarea id="pq-resume-code" rows={4} autoCapitalize="none" autoComplete="off" spellCheck={false} value={typed} onChange={(event) => setTyped(event.target.value)} />
          </div>
          {typed.trim() && isRecoveryCode(typed) && resumeKey && !isThisWalletsCode(typed, resumeKey) ? (
            <p className="warn">That is a valid code, but not this wallet's.</p>
          ) : null}
          <button className="btn btn-primary btn-block" disabled={!resumeKey || !isThisWalletsCode(typed, resumeKey)} onClick={() => setStep("approve")}>
            Continue
          </button>
        </>
      ) : null}

      {step === "approve" ? (
        <>
          <p className="lede">
            {resume ? "One approval in your wallet app: the passkey's key." : "Two approvals in your wallet app: the recovery code, then the passkey's key."}
          </p>
          <p className="note">After you approve in your wallet app, come back to {APP_NAME}. If nothing happens within five minutes, it stops and you can try again.</p>
          {busy ? (
            <p className="note" role="status">
              {busy}
            </p>
          ) : null}
          <button
            className="btn btn-primary btn-block"
            disabled={busy !== null}
            onClick={() => {
              setBusy("Starting…");
              void run(() => turnOnPq(code, setBusy), "done");
            }}
          >
            {busy ? "Waiting for your wallet app…" : "Turn on protection"}
          </button>
        </>
      ) : null}

      {step === "done" ? (
        <>
          <p className="lede">Post-quantum protection is on. Owner actions now ask your wallet app and then your passkey.</p>
          <button
            className="btn btn-primary btn-block"
            onClick={() => {
              onDone();
              onClose();
            }}
          >
            Done
          </button>
        </>
      ) : null}

      {error ? (
        <p className="warn" role="alert">
          {error}
        </p>
      ) : null}
    </Sheet>
  );
}

/** A lost passkey: the recovery code alone takes the protection off. */
function RecoverSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const valid = isRecoveryCode(words);
  return (
    <Sheet label="Use your recovery code" onClose={busy ? () => undefined : onClose}>
      <h2>Use your recovery code</h2>
      <p className="lede">For a lost passkey. The 24 words take the post-quantum key and the recovery code off your wallet. Your wallet app stays the owner.</p>
      <div className="field">
        <label htmlFor="pq-recovery">Recovery code</label>
        <textarea id="pq-recovery" rows={4} autoCapitalize="none" autoComplete="off" spellCheck={false} value={words} onChange={(event) => setWords(event.target.value)} />
      </div>
      {busy ? <p className="note" role="status">{busy}</p> : null}
      {error ? (
        <p className="warn" role="alert">
          {error}
        </p>
      ) : null}
      <button
        className="btn btn-primary btn-block"
        disabled={!valid || busy !== null}
        onClick={() => {
          setError(null);
          setBusy("Checking the code…");
          void recoverPq(words, setBusy)
            .then(() => {
              onDone();
              onClose();
            })
            .catch((err) => setError(plainError(err)))
            .finally(() => setBusy(null));
        }}
      >
        {busy ? "Working…" : "Turn protection off"}
      </button>
    </Sheet>
  );
}

/** Settings: post-quantum protection, for wallets owned by a wallet app. */
export function PqSection() {
  const [status, setStatus] = useState<PqStatus | null | undefined>(undefined);
  const [sheet, setSheet] = useState<"on" | "resume" | "recover" | "home" | null>(null);
  // Inside Varial's or LOBSTR's browser the passkey can't be used: setting up and owner actions happen elsewhere.
  const inApp = inAppBrowser();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () =>
    void pqStatus()
      .then(setStatus)
      .catch(() => setStatus(null));
  useEffect(refresh, []);

  if (!pqAvailable() || status === null) return null;

  const partial = status !== undefined && status !== null && !status.enabled && status.recovery !== null;

  const removeRecovery = () => {
    setError(null);
    setBusy("Starting…");
    void removeRecoveryRule(setBusy)
      .then(refresh)
      .catch((err) => setError(plainError(err)))
      .finally(() => setBusy(null));
  };

  const turnOff = () => {
    setError(null);
    setBusy("Starting…");
    void turnOffPq(setBusy)
      .then(refresh)
      .catch((err) => setError(plainError(err)))
      .finally(() => setBusy(null));
  };

  return (
    <section className="group" id="post-quantum">
      <p className="section-label">Post-quantum protection</p>
      <p className="lede notify-status">
        {status === undefined
          ? "Checking…"
          : partial
            ? "Half set up: your recovery code is on the wallet, but the passkey's key is not. Finish the setup, or remove the recovery code."
            : status.enabled
            ? "On. Owner actions need your wallet app and your passkey. Your 24-word recovery code can turn it off if you lose the passkey."
            : "Off. Adds a post-quantum key (ML-DSA) next to your wallet app's key, so a future quantum computer can't take over this wallet."}
      </p>
      {status !== undefined && inApp ? (
        <>
          <p className="note">
            {IN_APP_MESSAGE}
            {status.enabled ? " While protection is on, owner actions (installing apps, sending to your wallet) need it too." : ""}
          </p>
          <div className="btn-row">
            <button className="btn" onClick={() => setSheet("home")}>
              Add to Home Screen
            </button>
            {status.recovery ? (
              // The recovery code needs no passkey, so it works here too.
              <button className="btn" onClick={() => setSheet("recover")}>
                Use recovery code
              </button>
            ) : null}
          </div>
        </>
      ) : status === undefined ? null : partial ? (
        <div className="btn-row">
          <button className="btn btn-primary" disabled={busy !== null} onClick={() => setSheet("resume")}>
            Finish setup
          </button>
          <button className="btn" disabled={busy !== null} onClick={removeRecovery}>
            {busy ? "Waiting…" : "Remove recovery code"}
          </button>
        </div>
      ) : status.enabled ? (
        <div className="btn-row">
          <button className="btn" disabled={busy !== null} onClick={turnOff}>
            {busy ? "Waiting…" : "Turn off"}
          </button>
          <button className="btn" disabled={busy !== null} onClick={() => setSheet("recover")}>
            Use recovery code
          </button>
        </div>
      ) : (
        <div className="btn-row">
          <button className="btn btn-primary" onClick={() => setSheet("on")}>
            Turn on
          </button>
        </div>
      )}
      {busy ? (
        <p className="note" role="status">
          {busy}
        </p>
      ) : null}
      {error ? (
        <p className="warn" role="alert">
          {error}
        </p>
      ) : null}
      {sheet === "home" ? <HomeScreenSheet onClose={() => setSheet(null)} /> : null}
      {sheet === "on" ? <TurnOnSheet onClose={() => setSheet(null)} onDone={refresh} /> : null}
      {sheet === "resume" && status?.recovery ? (
        <TurnOnSheet onClose={() => setSheet(null)} onDone={refresh} resumeKey={status.recovery.signer.key} />
      ) : null}
      {sheet === "recover" ? <RecoverSheet onClose={() => setSheet(null)} onDone={refresh} /> : null}
    </section>
  );
}
