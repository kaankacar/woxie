import { NETWORKS, type NetworkConfig, type NetworkId } from "@agent-wallet/core";

/** Backend settings of one network. Values come from the environment, read when used. */
export interface NetworkEnv {
  id: NetworkId;
  config: NetworkConfig;
  rpcUrl: string;
  channelsBaseUrl: string;
  /** Null when no key is set. The relayer then answers that the network is not set up. */
  channelsApiKey: string | null;
  /** Our own fee payers. Testnet: funded by Friendbot. Mainnet: only when FALLBACK_FEE_PAYERS_MAINNET is set. */
  fallbackFeePayers: string[];
  /** "fallback" skips Channels and uses only our own fee payers. */
  relayMode: "channels" | "fallback";
}

const list = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

export function networkEnv(id: NetworkId): NetworkEnv {
  const config = NETWORKS[id];
  if (id === "mainnet") {
    return {
      id,
      config,
      rpcUrl: process.env.STELLAR_RPC_URL_MAINNET ?? config.rpcUrl,
      channelsBaseUrl: process.env.CHANNELS_BASE_URL_MAINNET ?? config.channelsBaseUrl,
      channelsApiKey: process.env.CHANNELS_API_KEY_MAINNET || null,
      // Off unless set: these accounts pay real XLM fees when Channels has no capacity left.
      fallbackFeePayers: list(process.env.FALLBACK_FEE_PAYERS_MAINNET),
      relayMode: "channels",
    };
  }
  return {
    id,
    config,
    rpcUrl: process.env.STELLAR_RPC_URL ?? config.rpcUrl,
    channelsBaseUrl: process.env.CHANNELS_BASE_URL ?? config.channelsBaseUrl,
    channelsApiKey: process.env.CHANNELS_API_KEY || null,
    fallbackFeePayers: list(process.env.FALLBACK_FEE_PAYERS),
    relayMode: process.env.RELAY_MODE === "fallback" ? "fallback" : "channels",
  };
}
