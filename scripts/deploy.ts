// Builds and deploys our contracts, then writes deployment/<network>.json.
//  - agent_account.wasm is uploaded only. Every wallet is its own instance.
//  - recipient_policy is deployed once and shared by all wallets.
//  - tip_jar is a test app. The wallet does not list it. Testnet also gets a second one that is never installed.
// A network whose record says "account": "stock" uses the OpenZeppelin account that is already
// there. Mainnet does: nothing of ours is uploaded, so this script has nothing to do for it.
//
//   pnpm deploy:testnet                         deploys only what deployment/testnet.json lacks
//   pnpm deploy:testnet --fresh                 deploys everything again
//   pnpm deploy:mainnet --estimate              shows the cost and spends nothing
//   pnpm deploy:mainnet --confirm-real-funds    spends real XLM from DEPLOYER_SECRET_MAINNET
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { NETWORKS, type NetworkId, SIMULATION_SOURCE, formatXlm, isNetworkId } from "@agent-wallet/core";
import { Account, BASE_FEE, Keypair, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { SAMPLE_CONTRACTS } from "./samples.js";

const ROOT = resolve(import.meta.dirname, "..");
const STELLAR = resolve(ROOT, ".tools/stellar");
const WASM_DIR = resolve(ROOT, "contracts/target/wasm32v1-none/release");
const ENV_PATH = resolve(ROOT, ".env");

const [networkArg, ...flags] = process.argv.slice(2);
if (!isNetworkId(networkArg)) {
  console.error("Usage: tsx deploy.ts <testnet|mainnet> [--estimate] [--confirm-real-funds]");
  process.exit(1);
}
const networkId: NetworkId = networkArg;
const network = NETWORKS[networkId];
const rpcUrl = (networkId === "mainnet" ? process.env.STELLAR_RPC_URL_MAINNET : process.env.STELLAR_RPC_URL) ?? network.rpcUrl;
const OUT_PATH = resolve(ROOT, `deployment/${networkId}.json`);
const STOCK_NETWORK =
  existsSync(OUT_PATH) && (JSON.parse(readFileSync(OUT_PATH, "utf8")) as { account?: string }).account === "stock";
const CONTRACTS = STOCK_NETWORK ? ["stake_policy"] : [
  "stake_policy",
  "agent_account",
  "recipient_policy",
  "tip_jar",
  ...SAMPLE_CONTRACTS.filter((sample) => networkId === "testnet" || !sample.testnetOnly).map((sample) =>
    sample.wasm.replace(".wasm", ""),
  ),
];

console.log("Building contracts…");
execFileSync(resolve(ROOT, "contracts/build.sh"), { stdio: "inherit" });

/** What the three uploads cost, from a simulation. Nothing is sent. */
async function estimate(): Promise<bigint> {
  const server = new rpc.Server(rpcUrl);
  let total = 0n;
  for (const name of CONTRACTS) {
    const wasm = readFileSync(resolve(WASM_DIR, `${name}.wasm`));
    const tx = new TransactionBuilder(new Account(SIMULATION_SOURCE, "0"), { fee: BASE_FEE, networkPassphrase: network.passphrase })
      .addOperation(Operation.uploadContractWasm({ wasm }))
      .setTimeout(60)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`Could not estimate ${name}: ${sim.error}`);
    const fee = BigInt(sim.minResourceFee);
    total += fee;
    console.log(`  upload ${name}.wasm (${wasm.length} bytes): about ${formatXlm(fee)} XLM`);
  }
  console.log(`  total for uploads: about ${formatXlm(total)} XLM. Creating the contract instances adds well under 1 XLM.`);
  return total;
}

if (flags.includes("--estimate")) {
  console.log(`\nEstimated cost on ${network.name}:`);
  await estimate();
  process.exit(0);
}

/** Testnet: reads the deployer key from .env, or makes one and funds it with Friendbot. Mainnet: the key must be given. */
async function deployerSecret(): Promise<string> {
  if (networkId === "mainnet") {
    const secret = process.env.DEPLOYER_SECRET_MAINNET;
    if (!secret) {
      console.error("\nMainnet needs a funded account. Put its secret key in .env as DEPLOYER_SECRET_MAINNET.");
      console.error('Run "pnpm deploy:mainnet --estimate" to see how much XLM it needs.');
      process.exit(1);
    }
    if (!flags.includes("--confirm-real-funds")) {
      console.log(`\nThis spends real XLM on ${network.name}:`);
      await estimate();
      console.error("\nNothing was sent. Add --confirm-real-funds to deploy.");
      process.exit(1);
    }
    return secret;
  }
  const existing = process.env.DEPLOYER_SECRET;
  if (existing) return existing;
  const keypair = Keypair.random();
  const res = await fetch(`${network.friendbotUrl}?addr=${keypair.publicKey()}`);
  if (!res.ok) throw new Error(`Friendbot failed: ${res.status}`);
  const current = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, "utf8") : "";
  writeFileSync(ENV_PATH, `${current.trimEnd()}\nDEPLOYER_SECRET=${keypair.secret()}\n`, { mode: 0o600 });
  console.log(`Created deployer ${keypair.publicKey()} and saved its key to .env`);
  return keypair.secret();
}

// A stock-account network (mainnet) gets only the stake policy. Everything else there is not ours.
const stockOnly =
  !flags.includes("--fresh") &&
  existsSync(OUT_PATH) &&
  (JSON.parse(readFileSync(OUT_PATH, "utf8")) as { account?: string }).account === "stock";

const secret = await deployerSecret();
const deployer = Keypair.fromSecret(secret).publicKey();

// The key goes to the CLI through the environment, never through arguments.
const cliEnv = {
  ...process.env,
  STELLAR_ACCOUNT: secret,
  STELLAR_RPC_URL: rpcUrl,
  STELLAR_NETWORK_PASSPHRASE: network.passphrase,
};

function stellar(...args: string[]): string {
  const out = execFileSync(STELLAR, args, { env: cliEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return out.trim().split("\n").at(-1)!.trim();
}

/** What is already deployed. `--fresh` ignores it. */
interface Record_ {
  network: string;
  deployedAt: string | null;
  deployer: string | null;
  accountWasmHash: string | null;
  recipientPolicy: string | null;
  stakePolicy?: string | null;
  tipJar: string | null;
  otherTipJar: string | null;
  apps?: Record<string, string>;
}
const empty: Record_ = { network: networkId, deployedAt: null, deployer: null, accountWasmHash: null, recipientPolicy: null, tipJar: null, otherTipJar: null };
const previous: Record_ =
  !flags.includes("--fresh") && existsSync(OUT_PATH) ? (JSON.parse(readFileSync(OUT_PATH, "utf8")) as Record_) : empty;
const record: Record_ = { ...empty, ...previous, apps: { ...(previous.apps ?? {}) } };
const save = () => writeFileSync(OUT_PATH, `${JSON.stringify(record, null, 2)}\n`);

console.log(`Deploying to ${network.name} from ${deployer}`);
const wasm = (name: string) => resolve(WASM_DIR, name);

if (!record.stakePolicy) {
  console.log("Deploying the stake policy…");
  record.stakePolicy = stellar("contract", "deploy", "--wasm", wasm("stake_policy.wasm"));
  save();
}
if (stockOnly) {
  console.log(`\n${network.name} uses the stock OpenZeppelin account. Only the stake policy is ours there.`);
  console.log(record);
  process.exit(0);
}

if (!record.accountWasmHash) {
  console.log("Uploading the account wasm…");
  record.accountWasmHash = stellar("contract", "upload", "--wasm", wasm("agent_account.wasm"));
  save();
}
if (!record.recipientPolicy) {
  console.log("Deploying the recipient policy…");
  record.recipientPolicy = stellar("contract", "deploy", "--wasm", wasm("recipient_policy.wasm"));
  save();
}

const deployTipJar = () =>
  stellar("contract", "deploy", "--wasm", wasm("tip_jar.wasm"), "--", "--admin", deployer, "--token", network.nativeToken);
if (!record.tipJar) {
  console.log("Deploying the tip jar (sample app)…");
  record.tipJar = deployTipJar();
  record.deployer = deployer;
  save();
}
if (networkId === "testnet" && !record.otherTipJar) {
  console.log("Deploying a second tip jar (never installed, for tests)…");
  record.otherTipJar = deployTipJar();
  save();
}

for (const sample of SAMPLE_CONTRACTS) {
  if (record.apps![sample.slug]) continue;
  if (sample.testnetOnly && networkId !== "testnet") continue;
  console.log(`Deploying ${sample.slug}…`);
  const args = sample.args(deployer, network.nativeToken);
  const address = stellar("contract", "deploy", "--wasm", wasm(sample.wasm), ...(args.length ? ["--", ...args] : []));
  if (sample.bankXlm) {
    console.log(`  funding its bank with ${sample.bankXlm} XLM…`);
    stellar(
      "contract", "invoke", "--id", network.nativeToken, "--",
      "transfer", "--from", deployer, "--to", address, "--amount", String(BigInt(sample.bankXlm) * 10_000_000n),
    );
  }
  record.apps![sample.slug] = address;
  save();
}

record.deployedAt ??= new Date().toISOString();
record.deployer ??= deployer;
save();
console.log(`\nWrote ${OUT_PATH}`);
console.log(record);
