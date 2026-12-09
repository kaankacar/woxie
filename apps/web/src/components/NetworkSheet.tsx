import { NETWORKS, type NetworkId } from "@agent-wallet/core";
import { NETWORK } from "../config";
import { switchNetwork } from "../network";
import { Sheet } from "./Sheet";

/**
 * Moves the app to the other network. Each network has its own Woxie account.
 * After the switch the user logs in there (or is still logged in from before).
 */
export function NetworkSheet({ onClose }: { onClose: () => void }) {
  const other: NetworkId = NETWORK.id === "testnet" ? "mainnet" : "testnet";
  return (
    <Sheet label="Network" onClose={onClose}>
      <h2>You're on {NETWORK.name}</h2>
      <p className="lede">
        Woxie follows your wallet app's network when you log in. Each network has its own Woxie account and apps:
        KALE Farm is on Mainnet, the games and the guestbook are on Testnet.
      </p>
      <p className="note" style={{ marginTop: 16 }}>
        {other === "mainnet"
          ? "Set your wallet app (Varial or LOBSTR) to Mainnet, then switch. Mainnet uses real XLM."
          : "Set your wallet app to Testnet, then switch. LOBSTR has no testnet; use Varial."}
      </p>
      <div className="stack" style={{ marginTop: 20 }}>
        <button className="btn btn-primary btn-block" onClick={() => switchNetwork(other)}>
          Switch to {NETWORKS[other].name}
        </button>
        <button className="btn btn-quiet btn-block" onClick={onClose}>
          Stay on {NETWORK.name}
        </button>
      </div>
    </Sheet>
  );
}
