/** The sample apps that ship with the wallet, and how each contract is deployed. */
export interface SampleContract {
  slug: string;
  wasm: string;
  /** Constructor arguments, as Stellar CLI flags. */
  args: (deployer: string, token: string) => string[];
  /** XLM the deployer sends to the contract so it can pay wins. */
  bankXlm?: number;
  /** Our sample apps stay on testnet. Mainnet lists apps of other teams only. */
  testnetOnly?: boolean;
}

export const SAMPLE_CONTRACTS: SampleContract[] = [
  { slug: "savings-jar", wasm: "savings_jar.wasm", args: (_deployer, token) => ["--token", token], testnetOnly: true },
  { slug: "daily-streak", wasm: "daily_streak.wasm", args: () => [], testnetOnly: true },
];
