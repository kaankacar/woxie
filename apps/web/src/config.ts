import { ACTIVE_NETWORK } from "./network";

/** The active network. Everything in the app reads addresses and endpoints from here. */
export const NETWORK = ACTIVE_NETWORK;
export const OZ = ACTIVE_NETWORK.oz;

/** The product name. Change it here and in index.html and vite.config.ts. */
export const APP_NAME = "Woxie";

/** Backend base path of the active network. */
export const apiBase = () => `/api/${NETWORK.id}`;

/** Backend relayer proxy. It holds the Channels key and pays every fee. */
export const relayerUrl = () => `${window.location.origin}${apiBase()}/relay`;

/**
 * Reown (WalletConnect) project id. Phone wallets connect through it.
 * It is a public identifier, not a secret: it ships in the page either way.
 */
export const WALLETCONNECT_PROJECT_ID: string =
  import.meta.env.VITE_WALLETCONNECT_PROJECT_ID || "e01a0a4c73b76bd427ec6989fbf5b3cd";
