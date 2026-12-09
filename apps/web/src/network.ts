import { NETWORKS, type NetworkConfig, type NetworkId, isDeployed, isNetworkId } from "@agent-wallet/core";

const NETWORK_KEY = "aw:network";

/** The network this page load runs on. `?network=mainnet` in a link selects it. */
function readActive(): NetworkId {
  try {
    const fromLink = new URLSearchParams(window.location.search).get("network");
    if (isNetworkId(fromLink)) localStorage.setItem(NETWORK_KEY, fromLink);
    const stored = localStorage.getItem(NETWORK_KEY);
    return isNetworkId(stored) ? stored : "testnet";
  } catch {
    return "testnet";
  }
}

export const ACTIVE_NETWORK_ID: NetworkId = readActive();

const CHOSEN_KEY = "aw:network-chosen";

/**
 * True when the user chose the network (a link, or the network switch). Not when the app moved by
 * itself to follow a wallet, and not for the testnet default.
 */
export const NETWORK_CHOSEN: boolean = (() => {
  try {
    return isNetworkId(new URLSearchParams(window.location.search).get("network")) || localStorage.getItem(CHOSEN_KEY) === "1";
  } catch {
    return false;
  }
})();

/** Mainnet can use another RPC endpoint without a code change. */
const mainnetRpc: string | undefined = import.meta.env.VITE_MAINNET_RPC_URL || undefined;

export const ACTIVE_NETWORK: NetworkConfig =
  ACTIVE_NETWORK_ID === "mainnet" && mainnetRpc ? { ...NETWORKS.mainnet, rpcUrl: mainnetRpc } : NETWORKS[ACTIVE_NETWORK_ID];

/** True when our contracts exist on the active network. Without them the wallet can't work there. */
export const NETWORK_READY = isDeployed(ACTIVE_NETWORK_ID);

/**
 * Switches network. Each network has its own wallet, keys, and apps, so the page
 * starts again from the top instead of trying to carry state across.
 */
export function switchNetwork(id: NetworkId, chosenByUser = true): void {
  localStorage.setItem(NETWORK_KEY, id);
  if (chosenByUser) localStorage.setItem(CHOSEN_KEY, "1");
  window.location.assign("/");
}

/** Storage names carry the network, so a testnet wallet and a mainnet wallet never mix. */
export const scoped = (name: string) => (ACTIVE_NETWORK_ID === "testnet" ? name : `${name}:${ACTIVE_NETWORK_ID}`);
