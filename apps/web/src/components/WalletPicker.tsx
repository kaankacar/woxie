import { useEffect, useState } from "react";
import { type WalletChoice, type WalletId, walletChoices } from "../wallets/providers";
import { Sheet } from "./Sheet";

/** Lets the user reach Varial: on their phone through WalletConnect, or its extension when this browser has it. */
export function WalletPicker({
  onPick,
  onClose,
  title = "Log in with Varial",
  about = "Your Varial account becomes the owner of this wallet.",
}: {
  onPick: (id: WalletId) => void;
  onClose: () => void;
  title?: string;
  about?: string;
}) {
  const [choices, setChoices] = useState<WalletChoice[] | null>(null);

  useEffect(() => {
    // An extension this browser doesn't have is not a choice. On a phone, only WalletConnect is left.
    void walletChoices().then((all) => setChoices(all.filter((choice) => choice.available)));
  }, []);

  return (
    <Sheet label={title} onClose={onClose}>
      <h2>{title}</h2>
      <p className="lede">{about}</p>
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
