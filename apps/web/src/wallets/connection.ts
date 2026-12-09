import { type NetworkId, type WalletConnection, isNetworkId, keypairWallet } from "@agent-wallet/core";
import { Keypair } from "@stellar/stellar-sdk";
import { NETWORK } from "../config";
import { type WalletId, type WalletSession, connectWallet, disconnectWallet, signWithWallet } from "./providers";

/** The connected wallet is not tied to a network: the network comes from it. */
const SESSION_KEY = "aw:wallet";
const TEST_WALLET_KEY = "aw:test-wallet";

function load(): WalletSession | null {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null") as WalletSession | null;
  } catch {
    return null;
  }
}

/**
 * The wallet session, on the app's network when the wallet approved that network too (WalletConnect
 * approves several). Switching network in the app then needs no new login.
 */
function current(): WalletSession | null {
  const session = load();
  if (session && session.network !== NETWORK.id && session.networks?.includes(NETWORK.id)) {
    const moved = { ...session, network: NETWORK.id };
    localStorage.setItem(SESSION_KEY, JSON.stringify(moved));
    return moved;
  }
  return session;
}

/** The wallet this device is logged in with. Null when there is none. */
export const walletSession = (): WalletSession | null => current();

/**
 * Development only: a throwaway key that plays the wallet, so the login flow can be tested
 * without a browser extension or a phone. Turned on by `?wallet=test` on the dev server.
 */
function testKeypair(): Keypair | null {
  if (!import.meta.env.DEV) return null;
  if (new URLSearchParams(window.location.search).get("wallet") === "test" && !localStorage.getItem(TEST_WALLET_KEY)) {
    localStorage.setItem(TEST_WALLET_KEY, Keypair.random().secret());
  }
  const secret = localStorage.getItem(TEST_WALLET_KEY);
  return secret ? Keypair.fromSecret(secret) : null;
}

export const usingTestWallet = () => testKeypair() !== null;

const TEST_NETWORK_KEY = "aw:test-wallet-network";

/** Development only: `&walletNetwork=mainnet` makes the stand-in wallet say it is on mainnet. */
function testWalletNetwork(): NetworkId {
  const fromLink = new URLSearchParams(window.location.search).get("walletNetwork");
  if (isNetworkId(fromLink)) localStorage.setItem(TEST_NETWORK_KEY, fromLink);
  const stored = localStorage.getItem(TEST_NETWORK_KEY);
  return isNetworkId(stored) ? stored : NETWORK.id;
}

/** Connects a wallet and remembers it. Returns the account and the network the wallet is on. */
export async function logInWithWallet(id: WalletId): Promise<WalletSession> {
  const test = testKeypair();
  let session: WalletSession;
  if (test) {
    if (NETWORK.friendbotUrl) await fetch(`${NETWORK.friendbotUrl}?addr=${test.publicKey()}`).catch(() => undefined);
    session = { id: "varial", address: test.publicKey(), network: testWalletNetwork() };
  } else {
    session = await connectWallet(id);
  }
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return session;
}

/** The page's wallet, as the owner signer and the add-funds flow use it. */
export const walletConnection: WalletConnection = {
  async address() {
    const session = current();
    if (!session) throw new Error("Log in with your wallet first.");
    return session.address;
  },

  async signTransaction(envelopeXdr) {
    const session = current();
    if (!session) throw new Error("Log in with your wallet first.");
    if (session.network !== NETWORK.id) throw new Error(`Your wallet is on ${session.network}. Log in again.`);
    const test = testKeypair();
    if (test) return keypairWallet(test, NETWORK.passphrase).signTransaction(envelopeXdr);
    return signWithWallet(session, envelopeXdr);
  },

  async disconnect() {
    const session = load();
    localStorage.removeItem(SESSION_KEY);
    if (session && !testKeypair()) await disconnectWallet(session);
  },
};

export type { NetworkId };
