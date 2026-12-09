import { useEffect, useState } from "react";
import { type WalletChoice, type WalletId, walletChoices } from "../wallets/providers";
import { Sheet } from "./Sheet";

/** Lets the user choose how to reach their wallet: an extension here, or a wallet on their phone. */
export function WalletPicker({ onPick, onClose }: { onPick: (id: WalletId) => void; onClose: () => void }) {
  const [choices, setChoices] = useState<WalletChoice[] | null>(null);

  useEffect(() => {
    void walletChoices().then(setChoices);
  }, []);

  return (
    <Sheet label="Choose a wallet" onClose={onClose}>
      <h2>Choose a wallet</h2>
      <p className="lede">Your wallet's account becomes the owner of this wallet.</p>
      <div className="choices">
        {choices === null ? <p className="note">Looking for wallets…</p> : null}
        {choices?.map((choice) => (
          <button key={choice.id} className="choice" disabled={!choice.available} onClick={() => onPick(choice.id)}>
            <span className="choice-name">{choice.name}</span>
            <span className="choice-about">{choice.note}</span>
          </button>
        ))}
      </div>
    </Sheet>
  );
}
