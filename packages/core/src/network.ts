export type NetworkId = "testnet" | "mainnet";

/** Everything that differs between Stellar networks. */
export interface NetworkConfig {
  id: NetworkId;
  /** Name shown to people. */
  name: string;
  rpcUrl: string;
  passphrase: string;
  /** Test funds. Only testnet has it. */
  friendbotUrl: string | null;
  /** Native XLM Stellar Asset Contract. */
  nativeToken: string;
  explorerTx: (hash: string) => string;
  explorerContract: (id: string) => string;
  /**
   * Shared deployments of the OpenZeppelin v0.8.0 contracts
   * (smart-account-kit, docs/deployments-stellar-accounts-0.8-2026-10-25.md).
   * The mainnet addresses were checked against their code hashes on 2026-12-02.
   */
  oz: {
    webauthnVerifier: string;
    ed25519Verifier: string;
    spendingLimitPolicy: string;
  };
  /** Hosted OpenZeppelin Channels relayer. */
  channelsBaseUrl: string;
}

export const NETWORKS: Record<NetworkId, NetworkConfig> = {
  testnet: {
    id: "testnet",
    name: "Testnet",
    rpcUrl: "https://soroban-testnet.stellar.org",
    passphrase: "Test SDF Network ; September 2015",
    friendbotUrl: "https://friendbot.stellar.org",
    nativeToken: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    explorerTx: (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`,
    explorerContract: (id) => `https://stellar.expert/explorer/testnet/contract/${id}`,
    oz: {
      webauthnVerifier: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
      ed25519Verifier: "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4",
      spendingLimitPolicy: "CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5",
    },
    channelsBaseUrl: "https://channels.openzeppelin.com/testnet",
  },
  mainnet: {
    id: "mainnet",
    name: "Mainnet",
    rpcUrl: "https://mainnet.sorobanrpc.com",
    passphrase: "Public Global Stellar Network ; September 2015",
    friendbotUrl: null,
    nativeToken: "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA",
    explorerTx: (hash) => `https://stellar.expert/explorer/public/tx/${hash}`,
    explorerContract: (id) => `https://stellar.expert/explorer/public/contract/${id}`,
    oz: {
      webauthnVerifier: "CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR",
      ed25519Verifier: "CBOOZV2BK5OETGL4Q4KGEBESPRLJFN7DOFWDT7OZGLD7EQEZUVOWUEMC",
      spendingLimitPolicy: "CDB2CVES2QMAL73US4EEAM43B4V3MBEP4K6I2UM7XZ25O4GGQE5CY3UG",
    },
    channelsBaseUrl: "https://channels.openzeppelin.com",
  },
};

export const isNetworkId = (value: unknown): value is NetworkId => value === "testnet" || value === "mainnet";

/** Testnet. Scripts and tests use these. The app picks a network at run time. */
export const NETWORK = NETWORKS.testnet;
export const OZ = {
  ...NETWORKS.testnet.oz,
  /** Stock v0.8.0 account on testnet. Only the passkey spike uses it. */
  stockAccountWasmHash: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
} as const;

/**
 * smart-account-kit's shared deployer. Its key is public by design: it only salts
 * wallet addresses and signs the deploy auth entry. It never controls a wallet.
 * The account exists on both networks.
 */
export const SHARED_DEPLOYER_SEED = "openzeppelin-smart-account-kit";

/**
 * Source account for simulations. The all-zero account never signs and need not exist.
 * It must differ from every real signer, so auth entries come back with address
 * credentials that a relayer can carry.
 */
export const SIMULATION_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export const LEDGERS_PER_DAY = 17_280;
export const STROOPS_PER_XLM = 10_000_000n;

/** Owner rule. It is created by the account constructor and can never be removed. */
export const OWNER_RULE_ID = 0;

/** How long an app permission lasts. */
export const APP_RULE_DAYS = 30;

/** How far ahead a signed auth entry stays valid. About 5 minutes. */
export const AUTH_VALID_LEDGERS = 60;
