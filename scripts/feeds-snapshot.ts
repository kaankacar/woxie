// Writes apps/api/src/notify/feeds.snapshot.json: every asset of the four Reflector oracles on
// mainnet with its symbol, and Chainlink's Stellar mainnet Data Feeds. The backend starts from
// this file and only looks up assets that an oracle added later.
//
//   pnpm --filter @agent-wallet/scripts exec tsx --env-file-if-exists=../.env feeds-snapshot.ts
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Chain, NETWORKS } from "@agent-wallet/core";

const OUT = resolve(import.meta.dirname, "../apps/api/src/notify/feeds.snapshot.json");

/** Reflector's oracles on mainnet. `quote` is what the prices are in. */
const REFLECTOR = [
  { id: "CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN", name: "Reflector CEX & DEX", quote: "USD" },
  { id: "CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC", name: "Reflector fiat", quote: "USD" },
  { id: "CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M", name: "Reflector Stellar DEX", quote: "USDC" },
  { id: "CCRVIC2R4W5XZTVBPQR4UNGZAFSVIFDLD64B6RPX2262F36P4ISEE2F7", name: "Reflector Stellar DEX (1 min)", quote: "USDC" },
];

/** Chainlink Data Feeds on Stellar mainnet (docs.chain.link, network "stellar-mainnet"). One proxy serves all. */
const CHAINLINK_PROXY = "CDQBHEUGLDHMSUHG4IH33RJBUTMNCZOT4JIAQR4WZFRDZW6DR6S32ZLZ";
const CHAINLINK = [
  { key: "XLM", name: "XLM / USD", id: "017be2f55a000332", deviation: 0.5 },
  { key: "BTC", name: "BTC / USD", id: "01a0b4d920000332", deviation: 0.5 },
  { key: "ETH", name: "ETH / USD", id: "01d585327c000332", deviation: 0.5 },
  { key: "LINK", name: "LINK / USD", id: "0101199b3b000332", deviation: 0.5 },
  { key: "USDT", name: "USDT / USD", id: "016d06ebb6000332", deviation: 0.5 },
  { key: "USDC", name: "USDC / USD", id: "01a80ff216000332", deviation: 0.5 },
  { key: "EURC", name: "EURC / USD", id: "01962615c3000332", deviation: 0.5 },
  { key: "XAUM", name: "XAUM Reference Rate (gold)", id: "0197aabf9c000332", deviation: 0.1 },
  { key: "FLHY", name: "FLHY / USD", id: "0142ac24bc000332", deviation: 0.5 },
  { key: "USPC", name: "USPC NAV", id: "016e06407e000332", deviation: 0.5 },
];

const chain = new Chain({
  network: NETWORKS.mainnet,
  rpcUrl: process.env.STELLAR_RPC_URL_MAINNET ?? NETWORKS.mainnet.rpcUrl,
  feePayer: { submit: async () => Promise.reject(new Error("read only")) },
} as never);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A read that waits and tries again when the public RPC says "too many requests". */
async function read<T>(contract: string, fn: string): Promise<T | null> {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await chain.read<T>(contract, fn, []);
    } catch (err) {
      if (!/429/.test(String(err))) return null;
      await sleep(1_500 * (attempt + 1));
    }
  }
  return null;
}

const reflector = [];
for (const oracle of REFLECTOR) {
  const assets = (await read<[string, string][]>(oracle.id, "assets")) ?? [];
  const rows = [];
  for (const [type, value] of assets) {
    if (type === "Other") rows.push({ type, code: value });
    else {
      // One at a time: the public RPC allows only a few reads per second.
      const symbol = (await read<string>(value, "symbol")) ?? null;
      rows.push({ type, contract: value, symbol: symbol === "native" ? "XLM" : symbol });
      await sleep(250);
    }
  }
  console.log(`${oracle.name}: ${rows.length} assets`);
  reflector.push({ ...oracle, assets: rows });
}

writeFileSync(
  OUT,
  `${JSON.stringify({ createdAt: new Date().toISOString(), reflector, chainlink: { proxy: CHAINLINK_PROXY, feeds: CHAINLINK } }, null, 2)}\n`,
);
console.log(`wrote ${OUT}`);
