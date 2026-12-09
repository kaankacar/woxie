import "../polyfills";
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { IndexedDBStorage, SmartAccountKit } from "smart-account-kit";
import { NETWORK, OZ } from "@agent-wallet/core";
import { APP_NAME } from "../config";
import "../styles/base.css";
import "./spike.css";
import { type EnvironmentReport, collectEnvironment, describeError } from "./diagnostics";

type StepStatus = "running" | "ok" | "failed";

interface Step {
  name: string;
  status: StepStatus;
  ms?: number;
  detail?: string;
  hash?: string;
}

function makeKit(): SmartAccountKit {
  return new SmartAccountKit({
    rpcUrl: NETWORK.rpcUrl,
    networkPassphrase: NETWORK.passphrase,
    accountWasmHash: OZ.stockAccountWasmHash,
    webauthnVerifierAddress: OZ.webauthnVerifier,
    ed25519VerifierAddress: OZ.ed25519Verifier,
    storage: new IndexedDBStorage(),
    rpName: APP_NAME,
    // The spike always runs on testnet, whatever network the wallet app is set to.
    relayerUrl: `${window.location.origin}/api/testnet/relay`,
  });
}

function shortAddress(value: string): string {
  return `${value.slice(0, 6)}…${value.slice(-6)}`;
}

function Spike() {
  const kit = useMemo(makeKit, []);
  const [environment, setEnvironment] = useState<EnvironmentReport | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [wallet, setWallet] = useState<string | null>(null);
  const [restored, setRestored] = useState<"checking" | "yes" | "no">("checking");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<"idle" | "copied" | "manual">("idle");
  const reportRef = useRef<HTMLTextAreaElement>(null);
  const startedAt = useRef(new Date().toISOString());

  /** Runs one step, records how long it took, and never throws. */
  const run = useCallback(
    async <T,>(name: string, task: () => Promise<{ value: T; detail?: string; hash?: string }>) => {
      const started = performance.now();
      setSteps((all) => [...all, { name, status: "running" }]);
      const finish = (patch: Partial<Step>) =>
        setSteps((all) => {
          const copy = [...all];
          const index = copy.findLastIndex((s) => s.name === name && s.status === "running");
          if (index >= 0) copy[index] = { ...copy[index], ...patch, ms: Math.round(performance.now() - started) };
          return copy;
        });
      try {
        const result = await task();
        finish({ status: "ok", detail: result.detail, hash: result.hash });
        return result.value;
      } catch (err) {
        finish({ status: "failed", detail: describeError(err) });
        return undefined;
      }
    },
    [],
  );

  useEffect(() => {
    void collectEnvironment().then(setEnvironment);
    void kit
      .connectWallet()
      .then((session) => {
        setWallet(session?.contractId ?? null);
        setRestored(session ? "yes" : "no");
      })
      .catch(() => setRestored("no"));
  }, [kit]);

  const createWallet = async () => {
    setBusy(true);
    const userName = `wallet-${Math.random().toString(36).slice(2, 6)}`;

    // The kit creates the passkey, then deploys. Its "credentialCreated" event marks the boundary,
    // so the report can time the passkey sheet and the deployment separately.
    let passkeyDone: (credentialId: string) => void = () => undefined;
    const passkeyCreated = new Promise<string>((resolve) => (passkeyDone = resolve));
    const onCredential = ({ credential }: { credential: { credentialId: string } }) =>
      passkeyDone(credential.credentialId);
    kit.events.on("credentialCreated", onCredential);

    const creation = kit.createWallet(APP_NAME, userName, { autoSubmit: true });
    // If creation fails before the event, this rejection ends the first step.
    const firstOutcome = Promise.race([passkeyCreated, creation.then((r) => r.credentialId)]);

    const credentialId = await run("Create passkey", async () => {
      const value = await firstOutcome;
      return { value, detail: `credential ${value.slice(0, 10)}…` };
    });

    if (credentialId) {
      const contractId = await run("Deploy smart account (relayer)", async () => {
        const result = await creation;
        const submitted = result.submitResult;
        if (!submitted) throw new Error("The kit did not submit the deployment");
        if (!submitted.success) throw submitted.error;
        return { value: result.contractId, hash: submitted.hash, detail: shortAddress(result.contractId) };
      });
      if (contractId) setWallet(contractId);
    } else {
      // Keep the rejected promise from surfacing as an unhandled rejection.
      creation.catch(() => undefined);
    }

    kit.events.off("credentialCreated", onCredential);
    setBusy(false);
  };

  const signTransaction = async (label: string) => {
    setBusy(true);
    await run(label, async () => {
      // An owner-only call on the account itself. It needs no balance.
      const name = `owner ${Date.now().toString(36).slice(-6)}`;
      const transaction = await kit.rules.updateName(0, name);
      const result = await kit.signAndSubmitAdmin(transaction);
      if (!result.success) throw result.error;
      return { value: true, hash: result.hash, detail: `rule 0 renamed to "${name}"` };
    });
    setBusy(false);
  };

  const findPasskey = async () => {
    setBusy(true);
    const found = await run("Find passkey on this device", async () => {
      const session = await kit.connectWallet({ fresh: true });
      if (!session) throw new Error("No wallet found for the chosen passkey");
      return { value: session.contractId, detail: shortAddress(session.contractId) };
    });
    if (found) setWallet(found);
    setBusy(false);
  };

  const reset = async () => {
    await kit.disconnect();
    setWallet(null);
    setRestored("no");
    setSteps([]);
  };

  const report = useMemo(
    () =>
      JSON.stringify(
        {
          spike: "agent-wallet passkey spike v1",
          startedAt: startedAt.current,
          environment,
          sessionRestoredOnLoad: restored,
          wallet,
          steps,
        },
        null,
        2,
      ),
    [environment, restored, wallet, steps],
  );

  const copyReport = async () => {
    try {
      await navigator.clipboard.writeText(report);
      setCopied("copied");
    } catch {
      // Some in-app browsers block the clipboard. Select the text so the user can copy by hand.
      reportRef.current?.focus();
      reportRef.current?.select();
      setCopied("manual");
    }
  };

  return (
    <main className="spike">
      <header>
        <p className="eyebrow">Passkey spike · testnet</p>
        <h1>Can this browser own a wallet?</h1>
        <p className="muted">{environment ? environment.guess : "Checking this browser…"}</p>
      </header>

      <section className="actions">
        {wallet ? (
          <>
            <p className="wallet">
              Wallet <span className="mono">{shortAddress(wallet)}</span>
              {restored === "yes" && steps.length === 0 ? <span className="muted"> · found on this device</span> : null}
            </p>
            <button className="btn btn-primary" disabled={busy} onClick={() => signTransaction(restored === "yes" ? "Sign again" : "Sign test transaction")}>
              {restored === "yes" ? "Sign again" : "Sign test transaction"}
            </button>
            <button className="btn" disabled={busy} onClick={reset}>
              Forget wallet on this device
            </button>
          </>
        ) : (
          <>
            <button className="btn btn-primary" disabled={busy || restored === "checking"} onClick={createWallet}>
              Create wallet
            </button>
            <button className="btn" disabled={busy || restored === "checking"} onClick={findPasskey}>
              I already made one here
            </button>
          </>
        )}
      </section>

      {steps.length > 0 ? (
        <ol className="steps" aria-live="polite">
          {steps.map((step, index) => (
            <li key={index} data-status={step.status}>
              <span className="dot" aria-hidden="true" />
              <div>
                <p className="step-name">
                  {step.name}
                  {step.ms !== undefined ? <span className="muted"> · {(step.ms / 1000).toFixed(1)} s</span> : null}
                </p>
                {step.detail ? <p className="step-detail">{step.detail}</p> : null}
                {step.hash ? (
                  <a className="step-detail mono" href={NETWORK.explorerTx(step.hash)} target="_blank" rel="noreferrer">
                    tx {step.hash.slice(0, 12)}…
                  </a>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      ) : null}

      <section className="report">
        <button className="btn" onClick={copyReport}>
          {copied === "copied" ? "Copied" : "Copy report"}
        </button>
        {copied === "manual" ? <p className="muted">Clipboard is blocked here. The text is selected: copy it by hand.</p> : null}
        <textarea ref={reportRef} className="mono" readOnly value={report} rows={10} aria-label="Report" />
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Spike />
  </StrictMode>,
);
