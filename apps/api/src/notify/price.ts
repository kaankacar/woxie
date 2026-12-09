/**
 * Every price feed Woxie can watch, and the reads behind them. Alerts on both networks use mainnet prices.
 *
 * Sources, all read by simulation (free, no key):
 *  - Reflector: four oracles (crypto, fiat, and two for Stellar DEX assets). They update every 5 minutes
 *    (one Stellar DEX oracle every minute).
 *  - Chainlink Data Feeds: one proxy, ten feeds. A feed updates when the price moves 0.1 to 0.5 %, or once a day.
 *
 * The list starts from feeds.snapshot.json (written by scripts/feeds-snapshot.ts). `refreshFeeds` adds
 * assets an oracle listed later.
 */
import { Chain, NETWORKS } from "@agent-wallet/core";
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { backendFeePayer } from "../relay/route.js";
import snapshotJson from "./feeds.snapshot.json" with { type: "json" };

interface Snapshot {
  createdAt: string;
  reflector: {
    id: string;
    name: string;
    quote: string;
    assets: { type: string; code?: string; contract?: string; symbol?: string | null }[];
  }[];
  chainlink: { proxy: string; feeds: { key: string; name: string; id: string; deviation: number }[] };
}
const snapshot = snapshotJson as Snapshot;

export type PriceSource = "reflector" | "chainlink";

interface ReflectorRef {
  kind: "reflector";
  oracle: string;
  oracleName: string;
  asset: { type: "Other"; code: string } | { type: "Stellar"; contract: string };
}
interface ChainlinkRef {
  kind: "chainlink";
  dataId: string;
  name: string;
}
type Ref = ReflectorRef | ChainlinkRef;

export interface Feed {
  /** What a user or an alert names it by, for example XLM, KALE, TRY, XAUM. */
  key: string;
  /** A short description for the agent. */
  name: string;
  refs: Ref[];
}

export interface Price {
  key: string;
  /** USD per unit (Stellar DEX prices are in USDC). */
  usd: number;
  /** When the source recorded it. */
  at: Date;
  /** Which oracle answered. */
  source: string;
}

const DECIMALS = 14;
const CACHE_MS = 60_000;
const REFRESH_MS = 6 * 3600_000;
const NATIVE_MAINNET = NETWORKS.mainnet.nativeToken;

/** Names people use for some feeds. */
const ALIASES: Record<string, string> = {
  // Reflector's fiat oracle prices gold as XAU (USD per troy ounce), every 5 minutes.
  GOLD: "XAU",
  ALTIN: "XAU",
  BITCOIN: "BTC",
  ETHEREUM: "ETH",
  ETHER: "ETH",
  STELLAR: "XLM",
  LUMEN: "XLM",
  LUMENS: "XLM",
  TL: "TRY",
  EURO: "EUR",
  SOLANA: "SOL",
};

const feeds = new Map<string, Feed>();
/** Stellar token contract -> feed key, so a token listed by two oracles is one feed. */
const byContract = new Map<string, string>();
const chainlinkProxy: string = snapshot.chainlink.proxy;

function add(key: string, name: string, ref: Ref): void {
  const feed = feeds.get(key);
  if (feed) feed.refs.push(ref);
  else feeds.set(key, { key, name, refs: [ref] });
}

function addStellar(oracle: string, oracleName: string, contract: string, symbol: string | null): void {
  if (!symbol) return; // A token whose contract can't be read: nobody can name it.
  const ref: ReflectorRef = { kind: "reflector", oracle, oracleName, asset: { type: "Stellar", contract } };
  if (contract === NATIVE_MAINNET) return add("XLM", "Stellar Lumens", ref);
  const known = byContract.get(contract);
  if (known) return add(known, feeds.get(known)!.name, ref);
  const code = symbol.toUpperCase();
  const key = feeds.has(code) ? `${code}-${contract.slice(0, 4)}` : code;
  byContract.set(contract, key);
  add(key, `${symbol} (Stellar token ${contract.slice(0, 4)}…${contract.slice(-4)})`, ref);
}

// Reflector's crypto and fiat oracles first, so a plain code means the global price.
for (const oracle of snapshot.reflector) {
  for (const asset of oracle.assets) {
    if (asset.type !== "Other" || !asset.code) continue;
    const fiat = oracle.name.includes("fiat");
    add(asset.code.toUpperCase(), fiat ? `${asset.code} (fiat currency)` : asset.code, {
      kind: "reflector",
      oracle: oracle.id,
      oracleName: oracle.name,
      asset: { type: "Other", code: asset.code },
    });
  }
}
for (const feed of snapshot.chainlink.feeds) {
  add(feed.key, feed.name, { kind: "chainlink", dataId: `${feed.id}${"0".repeat(48)}`, name: feed.name });
}
for (const oracle of snapshot.reflector) {
  for (const asset of oracle.assets) {
    if (asset.type === "Stellar" && asset.contract) addStellar(oracle.id, oracle.name, asset.contract, asset.symbol ?? null);
  }
}

let chain: Chain | null = null;
const mainnet = () =>
  // Only reads go through this chain. The fee payer is there because the type asks for one.
  (chain ??= new Chain({
    network: NETWORKS.mainnet,
    rpcUrl: process.env.STELLAR_RPC_URL_MAINNET ?? NETWORKS.mainnet.rpcUrl,
    feePayer: backendFeePayer("mainnet"),
  }));

let lastRefresh = Date.parse(snapshot.createdAt) || 0;
let refreshing: Promise<void> | null = null;

/** Adds assets an oracle listed after the snapshot. Reads slowly: the public RPC limits bursts. */
export function refreshFeeds(): Promise<void> {
  if (Date.now() - lastRefresh < REFRESH_MS) return Promise.resolve();
  refreshing ??= (async () => {
    for (const oracle of snapshot.reflector) {
      const assets = await mainnet()
        .read<[string, string][]>(oracle.id, "assets", [])
        .catch(() => [] as [string, string][]);
      for (const [type, value] of assets) {
        if (type === "Other" && !feeds.has(value.toUpperCase())) {
          add(value.toUpperCase(), value, { kind: "reflector", oracle: oracle.id, oracleName: oracle.name, asset: { type: "Other", code: value } });
        } else if (type === "Stellar" && value !== NATIVE_MAINNET && !byContract.has(value)) {
          const symbol = await mainnet().read<string>(value, "symbol", []).catch(() => null);
          addStellar(oracle.id, oracle.name, value, symbol);
        }
      }
    }
    lastRefresh = Date.now();
  })().finally(() => (refreshing = null));
  return refreshing;
}

/** The feed a name refers to, or null. Case does not matter, and common names work ("gold", "TL"). */
export function findFeed(name: string): Feed | null {
  const upper = name.trim().toUpperCase();
  return feeds.get(upper) ?? feeds.get(ALIASES[upper] ?? "") ?? null;
}

export const allFeeds = (): Feed[] => [...feeds.values()];

/** Feed keys with the sources they have, for the agent: "BTC (Reflector, Chainlink)". */
export function feedSummary(): string {
  return allFeeds()
    .map((feed) => {
      const sources = new Set(feed.refs.map((ref) => (ref.kind === "chainlink" ? "Chainlink" : "Reflector")));
      return sources.has("Chainlink") ? `${feed.key} (${[...sources].join("+")})` : feed.key;
    })
    .join(", ");
}

const cache = new Map<string, { price: Price | null; until: number }>();

async function readRef(key: string, ref: Ref): Promise<Price | null> {
  if (ref.kind === "chainlink") {
    const round = await mainnet().read<{ answer: bigint; timestamp: bigint }>(chainlinkProxy, "latest_round", [
      xdr.ScVal.scvBytes(Buffer.from(ref.dataId, "hex")),
      nativeToScVal(18, { type: "u32" }),
    ]);
    return { key, usd: Number(BigInt(round.answer)) / 1e18, at: new Date(Number(round.timestamp) * 1000), source: `Chainlink ${ref.name}` };
  }
  const arg =
    ref.asset.type === "Other"
      ? xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Other"), xdr.ScVal.scvSymbol(ref.asset.code)])
      : xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Stellar"), new Address(ref.asset.contract).toScVal()]);
  const record = await mainnet().read<{ price: bigint; timestamp: bigint } | null>(ref.oracle, "lastprice", [arg]);
  return record
    ? { key, usd: Number(BigInt(record.price)) / 10 ** DECIMALS, at: new Date(Number(record.timestamp) * 1000), source: ref.oracleName }
    : null;
}

/**
 * The latest price of a feed. With no source: Reflector first (it updates every 5 minutes), then Chainlink.
 * Null when no source has a price. Cached for a minute.
 */
export async function price(name: string, source?: PriceSource): Promise<Price | null> {
  const feed = findFeed(name);
  if (!feed) return null;
  const cacheKey = `${feed.key}|${source ?? "any"}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.until > Date.now()) return hit.price;
  const refs = feed.refs.filter((ref) => !source || ref.kind === source);
  let found: Price | null = null;
  for (const ref of refs) {
    found = await readRef(feed.key, ref).catch(() => null);
    if (found) break;
  }
  cache.set(cacheKey, { price: found, until: Date.now() + CACHE_MS });
  return found;
}

/** Several prices at once, keyed by "KEY|source". A feed that fails is left out. */
export async function prices(wanted: { asset: string; source?: PriceSource }[]): Promise<Map<string, Price>> {
  const unique = [...new Map(wanted.map((item) => [`${item.asset}|${item.source ?? "any"}`, item])).values()];
  const found = new Map<string, Price>();
  const results = await Promise.allSettled(unique.map((item) => price(item.asset, item.source)));
  results.forEach((result, i) => {
    if (result.status === "fulfilled" && result.value) found.set(`${unique[i].asset}|${unique[i].source ?? "any"}`, result.value);
  });
  return found;
}

/** A price as people read it: enough digits to see a change, and no more. */
export function usdText(usd: number): string {
  if (usd >= 1000) return `$${usd.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (usd >= 1) return `$${usd.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  return `$${Number(usd.toPrecision(4)).toString()}`;
}
