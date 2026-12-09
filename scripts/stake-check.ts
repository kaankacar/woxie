// KALE staking on mainnet with a new wallet, through the same relayer path the app uses:
//  1. farm one round with no stake, so the wallet holds some KALE;
//  2. the owner allows staking: one rule on the KALE token with the stake policy (a daily limit);
//  3. a stake over the limit is refused by the account (#9405);
//  4. a transfer under the stake rule is refused by the account (#9404);
//  5. a round with a stake inside the limit: the stake is burned at plant and comes back at harvest.
// Spends no XLM: the relayer pays every fee.
import { app as api } from "@agent-wallet/api";
import {
  type AppManifest,
  Chain,
  ChainError,
  Ed25519Owner,
  type EntrySigner,
  KALE_BLOCK_SECONDS,
  KALE_MIN_ROUND_SECONDS,
  LEDGERS_PER_DAY,
  NETWORKS,
  SponsoredRelayer,
  type WorkResult,
  addRuleArgs,
  address,
  authContexts,
  buildInstallPlan,
  buildStakeRule,
  deployment,
  farmerTail,
  formatXlm,
  harvestArgs,
  i128,
  installedApps,
  keypairSigner,
  plantArgs,
  readBlockEntropy,
  readFarm,
  readPail,
  readRules,
  readStakeRemaining,
  ruleIdsFor,
  searchWork,
  signEntry,
  workArgs,
  workInput,
  workSendTime,
} from "@agent-wallet/core";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";

const NET = NETWORKS.mainnet;
const dep = deployment("mainnet");
const FARM = dep.apps!["kale-farm"];
const STAKE_POLICY = dep.stakePolicy;
if (!STAKE_POLICY) throw new Error("deployment/mainnet.json has no stake policy.");
const MINE_SECONDS = Number(process.env.MINE_SECONDS ?? 40);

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

let wallet = "";
let asset = "";
let agentSigner: EntrySigner;
const kaleBalance = async () => BigInt((await chain.read(asset, "balance", [address(wallet)])) as bigint);

/** One round: wait for a good block, plant with `stake`, hash, work, wait for the close, harvest. */
async function round(stake: bigint): Promise<{ index: number; reward: bigint }> {
  for (;;) {
    const farm = await readFarm(chain, FARM);
    const left = farm.blockOpenedAt + KALE_BLOCK_SECONDS - now();
    if (left <= -5) break;
    const mine = await readPail(chain, FARM, wallet, farm.index);
    if (!mine && left >= KALE_MIN_ROUND_SECONDS) break;
    console.log(`  … block ${farm.index} has ${left} s left. Waiting.`);
    await sleep((Math.max(left, 0) + 6) * 1000);
  }
  const planted = await chain.authorizeAndRelay(await chain.simulate(FARM, "plant", plantArgs(wallet, stake)), wallet, agentSigner);
  const farm = await readFarm(chain, FARM);
  const index = farm.index;
  const pail = await readPail(chain, FARM, wallet, index);
  if (!pail) throw new Error(`No pail in block ${index}.`);
  ok(`planted in block ${index} with a stake of ${formatXlm(pail.stake)} KALE · ${NET.explorerTx(planted.hash)}`);

  const entropy = await readBlockEntropy(chain, FARM, index);
  const input = workInput(index, entropy!, farmerTail(wallet));
  const sendAt = Math.min(workSendTime(farm.blockOpenedAt), now() + MINE_SECONDS + 120);
  let best: WorkResult | null = null;
  let next = BigInt(Math.floor(Math.random() * 2 ** 48));
  // Wait for the gap first, then hash for the last seconds before the send time.
  if (now() < sendAt - MINE_SECONDS) await sleep((sendAt - MINE_SECONDS - now()) * 1000);
  do {
    const slice = searchWork(input, next, 2_000, best);
    best = slice.best;
    next = slice.next;
  } while (now() < sendAt);
  while ((await chain.latestLedger()) <= pail.sequence) await sleep(1_000);
  const worked = await chain.authorizeAndRelay(await chain.simulate(FARM, "work", workArgs(wallet, best!.hash, best!.nonce)), wallet, agentSigner);
  const afterWork = await readPail(chain, FARM, wallet, index);
  ok(`work: ${best!.zeros} zeros, gap ${afterWork?.gap} ledgers · ${NET.explorerTx(worked.hash)}`);

  while ((await readFarm(chain, FARM)).index <= index) await sleep(15_000);
  const sim = await chain.simulate(FARM, "harvest", harvestArgs(wallet, index));
  const reward = sim.result ? BigInt(scValToNative(sim.result) as bigint) : 0n;
  const harvested = await chain.authorizeAndRelay(sim, wallet, agentSigner);
  ok(`harvested block ${index}: reward ${formatXlm(reward)} KALE${stake > 0n ? `, plus the stake of ${formatXlm(stake)} back` : ""} · ${NET.explorerTx(harvested.hash)}`);
  return { index, reward };
}

try {
  step("A new mainnet wallet with KALE Farm installed");
  const ownerKey = Keypair.random();
  const owner = new Ed25519Owner(chain, keypairSigner(ownerKey, NET.oz.ed25519Verifier), dep.accountWasmHash);
  wallet = (await owner.create()).account;
  const listed = (await (await api.request("/api/mainnet/apps")).json()) as { apps: AppManifest[] };
  const manifest = listed.apps.find((candidate) => candidate.contracts.includes(FARM))!;
  const agentKey = keypairSigner(Keypair.random(), NET.oz.ed25519Verifier);
  const plan = buildInstallPlan({
    manifest,
    wallet,
    agent: agentKey.signer,
    latestLedger: await chain.latestLedger(),
    policies: { spendingLimit: NET.oz.spendingLimitPolicy, recipient: null },
    reserved: [],
  });
  for (const rule of plan.rules) await owner.send(await chain.simulate(wallet, "add_context_rule", addRuleArgs(rule)));
  asset = (await readFarm(chain, FARM)).asset;
  const signFor = (): EntrySigner => async (entry, contexts, expiration) => {
    const app = installedApps(await readRules(chain, wallet)).find((candidate) => manifest.id.startsWith(candidate.idPrefix))!;
    const ruleIds = ruleIdsFor(app, contexts);
    if (!ruleIds) throw new ChainError("No permission covers this action.", "authorize");
    return signEntry(entry, { ruleIds, expiration, networkPassphrase: NET.passphrase, signers: [agentKey] });
  };
  agentSigner = signFor();
  ok(`wallet ${wallet}`);

  step("Round 1, no stake: earn some KALE");
  await round(0n);
  const held = await kaleBalance();
  if (held <= 2n) throw new Error(`The wallet holds ${held} stroops of KALE, too little to stake.`);
  ok(`the wallet holds ${formatXlm(held)} KALE`);

  step("The owner allows staking: a daily limit of half the balance");
  const limit = held / 2n;
  const stakeRule = buildStakeRule({
    manifestId: manifest.id,
    token: asset,
    limit,
    periodLedgers: LEDGERS_PER_DAY,
    agent: agentKey.signer,
    stakePolicy: STAKE_POLICY,
    latestLedger: await chain.latestLedger(),
  });
  const allowed = await owner.send(await chain.simulate(wallet, "add_context_rule", addRuleArgs(stakeRule)));
  ok(`stake rule added, limit ${formatXlm(limit)} KALE a day · ${NET.explorerTx(allowed.hash)}`);
  const app = installedApps(await readRules(chain, wallet)).find((candidate) => manifest.id.startsWith(candidate.idPrefix))!;
  if (app.stakeRule) ok(`the app's rules: farm #${[...app.contractRules.values()][0]}, stake #${app.stakeRule.id}`);
  else throw new Error("The stake rule was not found under the app.");
  ok(`the policy allows ${formatXlm(await readStakeRemaining(chain, STAKE_POLICY, wallet, app.stakeRule.id))} KALE today`);

  step("A stake over the limit is refused by the account");
  try {
    const sim = await chain.simulate(FARM, "plant", plantArgs(wallet, limit + 1n));
    await chain.authorize(sim, wallet, agentSigner);
    bad("the account allowed a stake over the limit");
  } catch (err) {
    if (err instanceof ChainError && err.code === 9405) ok(`refused by the account: #9405 ${err.errorName}`);
    else bad(`refused, but not by the stake limit: ${err instanceof ChainError ? `#${err.code} ${err.message}` : String(err)}`);
  }

  step("A transfer under the stake rule is refused by the account");
  try {
    const sim = await chain.simulate(asset, "transfer", [address(wallet), address(FARM), i128(1n)]);
    const forced: EntrySigner = async (entry, _contexts, expiration) =>
      signEntry(entry, {
        ruleIds: authContexts(entry).map(() => app.stakeRule!.id),
        expiration,
        networkPassphrase: NET.passphrase,
        signers: [agentKey],
      });
    await chain.authorize(sim, wallet, forced);
    bad("the account allowed a transfer under the stake rule");
  } catch (err) {
    if (err instanceof ChainError && err.code === 9404) ok(`refused by the account: #9404 ${err.errorName}`);
    else bad(`refused, but not by the stake policy: ${err instanceof ChainError ? `#${err.code} ${err.message}` : String(err)}`);
  }

  step("Round 2, with a stake inside the limit");
  const stake = limit / 2n;
  const before = await kaleBalance();
  const { reward } = await round(stake);
  const after = await kaleBalance();
  if (after === before + reward) ok(`balance ${formatXlm(before)} → ${formatXlm(after)} KALE: the stake came back, plus ${formatXlm(reward)} reward`);
  else bad(`balance ${formatXlm(before)} → ${formatXlm(after)}, reward ${formatXlm(reward)}: the stake did not come back in full`);
  ok(`the policy allows ${formatXlm(await readStakeRemaining(chain, STAKE_POLICY, wallet, app.stakeRule.id))} KALE more today`);
} catch (err) {
  bad(`stopped: ${err instanceof ChainError ? `${err.message} | ${String(err.details ?? "").slice(0, 300)}` : String(err)}`);
}

console.log(failures === 0 ? "\nSTAKE CHECK PASSED" : `\nSTAKE CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
