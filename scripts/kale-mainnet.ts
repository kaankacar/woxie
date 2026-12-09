// Plays one KALE round on mainnet with a new wallet, through the same relayer path the app uses:
// create the wallet, install KALE Farm, plant with no stake (agent key), work, harvest.
// It spends no XLM and no KALE: the relayer pays every fee and the plant stakes nothing.
//
//   pnpm kale:mainnet                 one round, mines for up to 90 seconds before the work step
//   MINE_SECONDS=200 pnpm kale:mainnet
//   ROUNDS=2 pnpm kale:mainnet        two blocks in a row, then one tractor call harvests both
import { app as api } from "@agent-wallet/api";
import {
  type AppManifest,
  Chain,
  ChainError,
  Ed25519Owner,
  type EntrySigner,
  NETWORKS,
  SponsoredRelayer,
  type WorkResult,
  addRuleArgs,
  address,
  buildInstallPlan,
  deployment,
  farmerTail,
  KALE_BLOCK_SECONDS,
  KALE_MIN_ROUND_SECONDS,
  formatXlm,
  harvestArgs,
  installedApps,
  keypairSigner,
  plantArgs,
  readBlockEntropy,
  readFarm,
  readPail,
  readRules,
  ruleIdsFor,
  searchWork,
  signEntry,
  u32,
  vec,
  workArgs,
  workInput,
  workSendTime,
} from "@agent-wallet/core";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";

const NET = NETWORKS.mainnet;
const dep = deployment("mainnet");
const FARM = dep.apps?.["kale-farm"];
if (!FARM) throw new Error("deployment/mainnet.json lists no kale-farm contract.");
const MINE_SECONDS = Number(process.env.MINE_SECONDS ?? 90);
const ROUNDS = Number(process.env.ROUNDS ?? 1);
const TRACTOR = dep.apps?.["kale-tractor"];

// In-process relayer: the real backend route, with the mainnet Channels key from .env.
const relayer = new SponsoredRelayer("http://local/api/mainnet/relay", (url, init) =>
  Promise.resolve(api.request(String(url), init as RequestInit)),
);
const chain = new Chain({ network: NET, feePayer: relayer });

let failures = 0;
const step = (text: string) => console.log(`\n▸ ${text}`);
const ok = (text: string) => console.log(`  ✓ ${text}`);
const bad = (text: string) => {
  failures += 1;
  console.log(`  ✗ ${text}`);
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => Math.floor(Date.now() / 1000);

try {
  step("Create a wallet (stock OpenZeppelin account, no upload)");
  const ownerKey = Keypair.random();
  const owner = new Ed25519Owner(chain, keypairSigner(ownerKey, NET.oz.ed25519Verifier), dep.accountWasmHash);
  const created = await owner.create();
  const wallet = created.account;
  ok(`wallet ${wallet} · ${NET.explorerTx(created.hash!)}`);

  step("Install KALE Farm: one rule for the farm, no token rule");
  const listed = (await (await api.request("/api/mainnet/apps")).json()) as { apps: AppManifest[] };
  const manifest = listed.apps.find((candidate) => candidate.contracts.includes(FARM));
  if (!manifest) throw new Error("The mainnet app list has no KALE Farm.");
  const agentKey = Keypair.random();
  const agent = keypairSigner(agentKey, NET.oz.ed25519Verifier);
  const plan = buildInstallPlan({
    manifest,
    wallet,
    agent: agent.signer,
    latestLedger: await chain.latestLedger(),
    policies: { spendingLimit: NET.oz.spendingLimitPolicy, recipient: dep.recipientPolicy },
    reserved: [],
  });
  if (plan.rules.length === 1) ok("the plan has one rule and no token rule");
  else bad(`expected 1 rule, got ${plan.rules.length}`);
  for (const rule of plan.rules) {
    const sent = await owner.send(await chain.simulate(wallet, "add_context_rule", addRuleArgs(rule)));
    ok(`rule "${rule.name}" added by the owner · ${NET.explorerTx(sent.hash)}`);
  }
  const app = installedApps(await readRules(chain, wallet)).find((candidate) => manifest.id.startsWith(candidate.idPrefix));
  if (!app) throw new Error("The installed rule was not found on the account.");

  const agentSigner: EntrySigner = async (entry, contexts, expiration) => {
    const ruleIds = ruleIdsFor(app, contexts);
    if (!ruleIds) throw new ChainError("No permission covers this action.", "authorize");
    return signEntry(entry, { ruleIds, expiration, networkPassphrase: NET.passphrase, signers: [agent] });
  };

  const worked: number[] = [];
  let asset = "";
  for (let round = 1; round <= ROUNDS; round++) {
    step(`Round ${round}: plant with no stake, signed by the agent key`);
    // Wait for a block this wallet has not planted in, with time left for the work step.
    for (;;) {
      const farm = await readFarm(chain, FARM);
      const left = farm.blockOpenedAt + KALE_BLOCK_SECONDS - now();
      if (left <= -5) break;
      const mine = await readPail(chain, FARM, wallet, farm.index);
      if (!mine && left >= KALE_MIN_ROUND_SECONDS) break;
      console.log(`  … block ${farm.index} has ${left} s left${mine ? " and holds this wallet's plant" : ""}. Waiting.`);
      await sleep((Math.max(left, 0) + 6) * 1000);
    }
    const planted = await chain.authorizeAndRelay(await chain.simulate(FARM, "plant", plantArgs(wallet)), wallet, agentSigner);
    const farm = await readFarm(chain, FARM);
    asset = farm.asset;
    const index = farm.index;
    const pail = await readPail(chain, FARM, wallet, index);
    if (pail && pail.stake === 0n) ok(`planted in block ${index} at ledger ${pail.sequence}, stake 0 · ${NET.explorerTx(planted.hash)}`);
    else throw new Error(`No pail found in block ${index} after the plant.`);

    const entropy = await readBlockEntropy(chain, FARM, index);
    if (!entropy) throw new Error(`Block ${index} has no entropy.`);
    const input = workInput(index, entropy, farmerTail(wallet));
    const sendAt = Math.min(workSendTime(farm.blockOpenedAt), now() + MINE_SECONDS);
    let best: WorkResult | null = null;
    let next = BigInt(Math.floor(Math.random() * 2 ** 48));
    let tried = 0;
    const started = Date.now();
    do {
      const slice = searchWork(input, next, 2_000, best);
      best = slice.best;
      next = slice.next;
      tried += slice.tried;
    } while (now() < sendAt);
    const rate = Math.round(tried / ((Date.now() - started) / 1000));
    ok(`best hash has ${best!.zeros} zeros after ${tried.toLocaleString("en-US")} tries (${rate.toLocaleString("en-US")} per second)`);
    while ((await chain.latestLedger()) <= pail.sequence) await sleep(1_000);
    const workSim = await chain.simulate(FARM, "work", workArgs(wallet, best!.hash, best!.nonce));
    const sent = await chain.authorizeAndRelay(workSim, wallet, agentSigner);
    const afterWork = await readPail(chain, FARM, wallet, index);
    if (afterWork?.zeros === best!.zeros) ok(`work accepted: gap ${afterWork.gap} ledgers, ${afterWork.zeros} zeros · ${NET.explorerTx(sent.hash)}`);
    else bad(`the pail does not show the work: ${JSON.stringify(afterWork, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
    worked.push(index);
  }

  step(worked.length > 1 ? `Harvest ${worked.length} blocks with one tractor call` : "Harvest after the block closes");
  const last = worked[worked.length - 1];
  const deadline = Date.now() + 10 * 60_000;
  while ((await readFarm(chain, FARM)).index <= last) {
    if (Date.now() > deadline) throw new Error("The block did not close within 10 minutes.");
    await sleep(15_000);
  }
  let rewards: bigint[];
  let harvestHash: string;
  if (worked.length > 1) {
    if (!TRACTOR) throw new Error("deployment/mainnet.json lists no kale-tractor contract.");
    const sim = await chain.simulate(TRACTOR, "harvest", [address(wallet), vec(worked.map(u32))]);
    rewards = sim.result ? (scValToNative(sim.result) as bigint[]).map((value) => BigInt(value)) : [];
    harvestHash = (await chain.authorizeAndRelay(sim, wallet, agentSigner)).hash;
  } else {
    const sim = await chain.simulate(FARM, "harvest", harvestArgs(wallet, last));
    rewards = [sim.result ? BigInt(scValToNative(sim.result) as bigint) : 0n];
    harvestHash = (await chain.authorizeAndRelay(sim, wallet, agentSigner)).hash;
  }
  const total = rewards.reduce((sum, value) => sum + value, 0n);
  const balance = BigInt((await chain.read(asset, "balance", [address(wallet)])) as bigint);
  if (balance > 0n) {
    ok(`harvested ${rewards.map(formatXlm).join(" + ")} = ${formatXlm(total)} KALE. The wallet holds ${formatXlm(balance)} KALE · ${NET.explorerTx(harvestHash)}`);
  } else bad(`harvest sent, but the wallet holds no KALE · ${NET.explorerTx(harvestHash)}`);
} catch (err) {
  const detail = err instanceof ChainError ? `${err.message} | ${String(err.details ?? "").slice(0, 400)}` : String(err);
  bad(`stopped: ${detail}`);
}

console.log(failures === 0 ? "\nKALE MAINNET CHECK PASSED" : `\nKALE MAINNET CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
