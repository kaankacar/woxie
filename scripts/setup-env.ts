// Fills the root .env with the values the backend needs on testnet.
// It only adds missing keys. It never prints a secret.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";

const ENV_PATH = resolve(import.meta.dirname, "../.env");
const CHANNELS_BASE_URL = "https://channels.openzeppelin.com/testnet";
const FRIENDBOT_URL = "https://friendbot.stellar.org";
const FALLBACK_POOL_SIZE = 2;

function readEnv(): Map<string, string> {
  const values = new Map<string, string>();
  if (!existsSync(ENV_PATH)) return values;
  for (const line of readFileSync(ENV_PATH, "utf8").split("\n")) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) values.set(match[1], match[2]);
  }
  return values;
}

function writeEnv(values: Map<string, string>): void {
  const body = [...values.entries()].map(([k, v]) => `${k}=${v}`).join("\n");
  writeFileSync(ENV_PATH, `${body}\n`, { mode: 0o600 });
}

async function newChannelsKey(): Promise<string> {
  const res = await fetch(`${CHANNELS_BASE_URL}/gen`);
  if (!res.ok) throw new Error(`Channels key request failed: ${res.status}`);
  const body = (await res.json()) as { apiKey?: string };
  if (!body.apiKey) throw new Error("Channels key response has no apiKey");
  return body.apiKey;
}

async function newFundedSecret(): Promise<string> {
  const keypair = Keypair.random();
  const res = await fetch(`${FRIENDBOT_URL}?addr=${keypair.publicKey()}`);
  if (!res.ok) throw new Error(`Friendbot failed: ${res.status}`);
  return keypair.secret();
}

const env = readEnv();
const added: string[] = [];

if (!env.has("STELLAR_RPC_URL")) {
  env.set("STELLAR_RPC_URL", "https://soroban-testnet.stellar.org");
  added.push("STELLAR_RPC_URL");
}
if (!env.has("CHANNELS_BASE_URL")) {
  env.set("CHANNELS_BASE_URL", CHANNELS_BASE_URL);
  added.push("CHANNELS_BASE_URL");
}
if (!env.has("CHANNELS_API_KEY")) {
  env.set("CHANNELS_API_KEY", await newChannelsKey());
  added.push("CHANNELS_API_KEY");
}
if (!env.has("FALLBACK_FEE_PAYERS")) {
  const secrets: string[] = [];
  for (let i = 0; i < FALLBACK_POOL_SIZE; i++) secrets.push(await newFundedSecret());
  env.set("FALLBACK_FEE_PAYERS", secrets.join(","));
  added.push("FALLBACK_FEE_PAYERS");
}

// Mainnet is opt-in: `pnpm setup:env --mainnet` adds a key for the hosted mainnet relayer.
if (process.argv.includes("--mainnet") && !env.has("CHANNELS_API_KEY_MAINNET")) {
  const res = await fetch("https://channels.openzeppelin.com/gen");
  if (!res.ok) throw new Error(`Mainnet Channels key request failed: ${res.status}`);
  const body = (await res.json()) as { apiKey?: string };
  if (!body.apiKey) throw new Error("Mainnet Channels key response has no apiKey");
  env.set("CHANNELS_API_KEY_MAINNET", body.apiKey);
  added.push("CHANNELS_API_KEY_MAINNET");
}

writeEnv(env);
console.log(added.length ? `Added: ${added.join(", ")}` : "Nothing to add. .env is complete.");
