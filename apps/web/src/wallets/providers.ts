import { NETWORKS, type NetworkId } from "@agent-wallet/core";
import { APP_NAME, NETWORK, WALLETCONNECT_PROJECT_ID } from "../config";
import { NETWORK_CHOSEN } from "../network";

/** How Varial is reached: its browser extension (also inside Varial's own app browser), or WalletConnect. */
export type WalletId = "varial" | "walletconnect";

/** A connected wallet: its account, and the network that account is on. */
export interface WalletSession {
  id: WalletId;
  address: string;
  /** The network the wallet is set to. The app follows it. */
  network: NetworkId;
  /** WalletConnect: every network the wallet approved. The wallet can sign on each of them. */
  networks?: NetworkId[];
  /** WalletConnect session topic. */
  topic?: string;
}

/**
 * WalletConnect does not say which network a wallet is on: the wallet approves the networks the app
 * offers, often both. With both, take the one the user chose in the app, and mainnet when they chose none.
 */
export function pickWalletConnectNetwork(approved: NetworkId[], appNetwork: NetworkId, chosen: boolean): NetworkId | null {
  if (approved.length === 0) return null;
  if (approved.length === 1) return approved[0];
  if (chosen && approved.includes(appNetwork)) return appNetwork;
  return approved.includes("mainnet") ? "mainnet" : approved[0];
}

export interface WalletChoice {
  id: WalletId;
  name: string;
  note: string;
  available: boolean;
}

/** Where the app is running. Inside a wallet's own browser there is no wallet to pick. */
export type WalletEnvironment = "varial-in-app" | "browser";

export function detectEnvironment(): WalletEnvironment {
  // Varial's in-app browser injects this object. Its provider field still says "freighter".
  const injected = (window as unknown as { stellar?: { platform?: string } }).stellar;
  if (injected?.platform === "mobile") return "varial-in-app";
  return "browser";
}

export const environmentName = (environment: WalletEnvironment) => (environment === "varial-in-app" ? "Varial" : null);

const CHAINS: Record<NetworkId, string> = { mainnet: "stellar:pubnet", testnet: "stellar:testnet" };
const SIGN_METHOD = "stellar_signXDR";

// Each provider loads on first use. They are large, and most visits need one of them at most.
const varial = () => import("@creit-tech/stellar-wallets-kit/modules/varial").then((m) => new m.VarialModule());

/** Varial's listing in the WalletConnect (Reown) wallet directory. See docs.varialwallet.com, "Featuring Varial". */
const VARIAL_WALLETCONNECT_ID = "997a355c8f682468706a76cff1b004a7115f505fb962dac54b6e9b442dd1c380";

type WalletConnect = InstanceType<typeof import("@creit-tech/stellar-wallets-kit/modules/wallet-connect").WalletConnectModule>;
let walletConnectPromise: Promise<WalletConnect> | null = null;

/** One WalletConnect client per page. It restores earlier sessions from its own storage. */
function walletConnect(): Promise<WalletConnect> {
  walletConnectPromise ??= (async () => {
    const { WalletConnectModule, WalletConnectTargetChain } = await import(
      "@creit-tech/stellar-wallets-kit/modules/wallet-connect"
    );
    const module = new WalletConnectModule({
      projectId: WALLETCONNECT_PROJECT_ID,
      metadata: {
        name: APP_NAME,
        description: "A wallet with an agent that can't overspend",
        url: window.location.origin,
        icons: [`${window.location.origin}/icon-192.png`],
      },
      allowedChains: [WalletConnectTargetChain.PUBLIC, WalletConnectTargetChain.TESTNET],
      // The modal lists Varial only: no other wallets, no "All wallets", no browser wallets.
      appKitOptions: {
        featuredWalletIds: [VARIAL_WALLETCONNECT_ID],
        includeWalletIds: [VARIAL_WALLETCONNECT_ID],
        allWallets: "HIDE",
        enableWalletGuide: false,
        enableInjected: false,
        enableEIP6963: false,
        enableCoinbase: false,
      } as unknown as ConstructorParameters<typeof WalletConnectModule>[0]["appKitOptions"],
    });
    // The client is ready a moment after the module is made.
    for (let waited = 0; !(await module.isAvailable()); waited += 100) {
      if (waited > 15_000) throw new Error("WalletConnect did not start.");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return module;
  })();
  walletConnectPromise.catch(() => (walletConnectPromise = null));
  return walletConnectPromise;
}

function networkOfPassphrase(passphrase: string): NetworkId {
  const match = (Object.keys(NETWORKS) as NetworkId[]).find((id) => NETWORKS[id].passphrase === passphrase);
  if (!match) throw new Error("Your wallet is on a network this app does not support. Use Mainnet or Testnet.");
  return match;
}

/** The wallets a normal browser can use, and whether each one is present. */
export async function walletChoices(): Promise<WalletChoice[]> {
  const hasVarial = await varial()
    .then((m) => m.isAvailable())
    .catch(() => false);
  return [
    { id: "walletconnect", name: "Varial on your phone", note: "Through WalletConnect", available: true },
    { id: "varial", name: "Varial extension", note: hasVarial ? "In this browser" : "Not found in this browser", available: hasVarial },
  ];
}

/** Connects a wallet and reads which network it is on. */
export async function connectWallet(id: WalletId): Promise<WalletSession> {
  if (id === "varial") {
    const module = await varial();
    const { address } = await module.getAddress({});
    const { networkPassphrase } = await module.getNetwork();
    return { id, address, network: networkOfPassphrase(networkPassphrase) };
  }

  const module = await walletConnect();
  // Both networks are offered and none is required. The wallet answers with the one it is on.
  const { uri, approval } = await module.signClient.connect({
    optionalNamespaces: {
      stellar: { methods: [SIGN_METHOD], chains: Object.values(CHAINS), events: [] },
    },
  });
  if (uri) module.modal.open({ uri });
  try {
    const session = await approval();
    // Accounts look like "stellar:pubnet:G…". A wallet may approve both networks.
    const approved = (session.namespaces.stellar?.accounts ?? [])
      .map((account) => {
        const [, chain, address] = account.split(":");
        const network = (Object.keys(CHAINS) as NetworkId[]).find((key) => CHAINS[key] === `stellar:${chain}`);
        return network && address ? { network, address } : null;
      })
      .filter((item): item is { network: NetworkId; address: string } => item !== null);
    const network = pickWalletConnectNetwork([...new Set(approved.map((item) => item.network))], NETWORK.id, NETWORK_CHOSEN);
    const address = approved.find((item) => item.network === network)?.address;
    if (!network || !address) throw new Error("The wallet did not share a Stellar account.");
    return { id, address, network, networks: [...new Set(approved.map((item) => item.network))], topic: session.topic };
  } finally {
    void module.modal.close();
  }
}

/** How long a WalletConnect signing request waits for the wallet app. */
const WALLET_REQUEST_SECONDS = 300;

/** Asks the connected wallet to sign one transaction. Returns the signed envelope. */
export async function signWithWallet(session: WalletSession, envelopeXdr: string): Promise<string> {
  const networkPassphrase = NETWORKS[session.network].passphrase;
  if (session.id === "varial") {
    const { signedTxXdr } = await (await varial()).signTransaction(envelopeXdr, { networkPassphrase, address: session.address });
    return signedTxXdr;
  }
  const module = await walletConnect();
  if (!session.topic || !module.signClient.session.keys.includes(session.topic)) {
    throw new Error("The wallet connection has ended. Log in again.");
  }
  // The user approves in another app. On iPhone a Home Screen app loses its connection meanwhile, and
  // the answer can wait on the relay. Coming back reopens the connection so the answer arrives.
  const reconnect = () => {
    if (document.visibilityState === "visible") void module.signClient.core.relayer.restartTransport().catch(() => undefined);
  };
  document.addEventListener("visibilitychange", reconnect);
  try {
    const { signedXDR } = await module.signClient.request<{ signedXDR: string }>({
      topic: session.topic,
      chainId: CHAINS[session.network],
      request: { method: SIGN_METHOD, params: { xdr: envelopeXdr } },
      expiry: WALLET_REQUEST_SECONDS,
    });
    return signedXDR;
  } catch (err) {
    if (/expired|timeout/i.test(String((err as Error)?.message ?? err))) {
      throw new Error("No answer came back from your wallet app. Nothing was sent. Try again.");
    }
    throw err;
  } finally {
    document.removeEventListener("visibilitychange", reconnect);
  }
}

export async function disconnectWallet(session: WalletSession): Promise<void> {
  if (session.id !== "walletconnect" || !session.topic) return;
  const module = await walletConnect();
  await module.signClient
    .disconnect({ topic: session.topic, reason: { code: 6000, message: "User disconnected" } })
    .catch(() => undefined);
}
