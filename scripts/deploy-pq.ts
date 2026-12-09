// Builds and deploys the ML-DSA-65 verifier (contracts/ml-dsa-verifier) and writes its address to
// deployment/<network>.json as `pqVerifier`. It has no state and no admin: one copy per network.
//
//   tsx --env-file-if-exists=../.env deploy-pq.ts testnet
//   tsx --env-file-if-exists=../.env deploy-pq.ts mainnet --estimate             spends nothing
//   tsx --env-file-if-exists=../.env deploy-pq.ts mainnet --confirm-real-funds   spends real XLM
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { NETWORKS, isNetworkId } from "@agent-wallet/core";
import { Keypair } from "@stellar/stellar-sdk";

const ROOT = resolve(import.meta.dirname, "..");
const STELLAR = resolve(ROOT, ".tools/stellar");
const CRATE = resolve(ROOT, "contracts/ml-dsa-verifier");
const WASM = resolve(CRATE, "target/wasm32v1-none/release/ml_dsa_verifier.wasm");

const [networkId, ...flags] = process.argv.slice(2);
if (!isNetworkId(networkId)) throw new Error("Usage: deploy-pq.ts <testnet|mainnet> [--estimate | --confirm-real-funds]");
const network = NETWORKS[networkId];
const rpcUrl = (networkId === "mainnet" ? process.env.STELLAR_RPC_URL_MAINNET : process.env.STELLAR_RPC_URL) ?? network.rpcUrl;
const secret = networkId === "mainnet" ? process.env.DEPLOYER_SECRET_MAINNET : process.env.DEPLOYER_SECRET;
if (!secret) throw new Error(`No deployer key for ${networkId} in .env.`);
const deployer = Keypair.fromSecret(secret).publicKey();

const OUT = resolve(ROOT, `deployment/${networkId}.json`);
const record = JSON.parse(readFileSync(OUT, "utf8")) as Record<string, unknown>;
if (record.pqVerifier && !flags.includes("--fresh")) {
  console.log(`${networkId} already has the ML-DSA verifier: ${record.pqVerifier}`);
  process.exit(0);
}

console.log("Building the ML-DSA verifier…");
execFileSync(STELLAR, ["contract", "build", "--optimize=true"], { cwd: CRATE, stdio: ["ignore", "ignore", "inherit"] });
const hash = execFileSync("shasum", ["-a", "256", WASM], { encoding: "utf8" }).split(" ")[0];
console.log(`wasm ${hash} (${readFileSync(WASM).length} bytes)`);

const HORIZON = networkId === "mainnet" ? "https://horizon.stellar.org" : "https://horizon-testnet.stellar.org";
const xlmOf = async (): Promise<number | null> => {
  const account = await fetch(`${HORIZON}/accounts/${deployer}`).then((r) => r.json()).catch(() => null);
  const native = (account?.balances as { asset_type: string; balance: string }[] | undefined)?.find((b) => b.asset_type === "native");
  return native ? Number(native.balance) : null;
};

if (networkId === "mainnet" && !flags.includes("--confirm-real-funds")) {
  console.log(`Deployer ${deployer} holds ${await xlmOf()} XLM. Uploading 2 KB of code and one instance costs a few tenths of an XLM to about 2 XLM in fees and rent.`);
  console.log("Nothing was spent. Run again with --confirm-real-funds to deploy.");
  process.exit(0);
}

// The key goes to the CLI through the environment, never through arguments.
const env = { ...process.env, STELLAR_ACCOUNT: secret, STELLAR_RPC_URL: rpcUrl, STELLAR_NETWORK_PASSPHRASE: network.passphrase };
const before = await xlmOf();
const out = execFileSync(STELLAR, ["contract", "deploy", "--wasm", WASM], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const id = out.trim().split("\n").at(-1)!.trim();
if (!/^C[A-Z2-7]{55}$/.test(id)) throw new Error(`Unexpected deploy output: ${out.slice(0, 300)}`);
const after = await xlmOf();

record.pqVerifier = id;
record.pqVerifierWasmHash = hash;
writeFileSync(OUT, `${JSON.stringify(record, null, 2)}\n`);
console.log(`ML-DSA verifier on ${networkId}: ${id}`);
if (before !== null && after !== null) console.log(`Spent ${(before - after).toFixed(7)} XLM.`);
