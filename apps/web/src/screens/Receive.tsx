import { useMemo, useState } from "react";
import { Link } from "wouter";
import { renderSVG } from "uqr";
import { Icon } from "../components/Icon";
import { BackBar } from "../components/TopBar";
import { NETWORK } from "../config";
import { useWallet } from "../wallet/store";

export function Receive() {
  const account = useWallet((state) => state.account);
  const [copied, setCopied] = useState(false);
  // The QR code is drawn from the address alone. No outside service sees it.
  const qr = useMemo(
    () => (account ? renderSVG(account, { pixelSize: 8, border: 2, whiteColor: "#ffffff", blackColor: "#0a0a0b" }) : ""),
    [account],
  );

  if (!account) return null;

  // The phone's own share sheet (Messages, WhatsApp, Mail). Not every browser has one.
  const canShare = typeof navigator.share === "function";
  const share = async () => {
    try {
      await navigator.share({
        title: "My Woxie address",
        text: `My Woxie wallet address on Stellar ${NETWORK.name}:\n${account}\n\nSend from a wallet that supports C addresses, not from an exchange.`,
      });
    } catch {
      // The user closed the share sheet.
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(account);
      setCopied(true);
      setTimeout(() => setCopied(false), 2_000);
    } catch {
      // Some in-app browsers block the clipboard. The address stays selectable on screen.
    }
  };

  return (
    <main className="screen">
      <BackBar />
      <h1 className="title">Receive</h1>
      <p className="lede">Your wallet address on Stellar {NETWORK.name}.</p>

      <div className="qr" aria-label="QR code of your address" role="img" dangerouslySetInnerHTML={{ __html: qr }} />

      <p className="address" data-testid="address">
        {account}
      </p>

      <div className="stack">
        <button className="btn btn-primary btn-block" onClick={copy}>
          <Icon name={copied ? "check" : "copy"} size={18} />
          <span style={{ marginLeft: 8 }}>{copied ? "Copied" : "Copy address"}</span>
        </button>
        {canShare ? (
          <button className="btn btn-block" onClick={() => void share()}>
            <Icon name="share" size={18} />
            <span style={{ marginLeft: 8 }}>Share address</span>
          </button>
        ) : null}
        <Link href="/fund" className="btn btn-block">
          Add funds from your wallet app
        </Link>
      </div>

      <p className="warn" style={{ marginTop: 28 }}>
        <b>Do not withdraw from an exchange to this address</b>
        Exchanges can't send to it directly. The sender must use a wallet that supports contract addresses, the ones that
        start with C.
      </p>
    </main>
  );
}
