/**
 * The cloud tractor: farms KALE for a wallet while its phone is locked.
 * It signs with its own key, which the wallet's owner allowed for one thing: calls to the KALE farm.
 * The account enforces that. A plant with a stake would also need the KALE token, so it is refused.
 *
 * One run: harvest closed blocks (the KALE tractor contract does several in one call), then farm one
 * block: plant, wait for the gap, hash, send the work before the block can close.
 */
import {
  Chain,
  ChainError,
  type EntrySigner,
  KALE_BLOCK_SECONDS,
  KALE_MIN_ROUND_SECONDS,
  NETWORKS,
  type NetworkId,
  type WorkResult,
  address,
  deployment,
  farmerTail,
  formatXlm,
  harvestArgs,
  keypairSigner,
  plantArgs,
  readBlockEntropy,
  readFarm,
  readPail,
  readRules,
  searchWork,
  signEntry,
  u32,
  vec,
  workArgs,
  workInput,
  workSendTime,
} from "@agent-wallet/core";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import { networkEnv } from "../env.js";
import { backendFeePayer } from "../relay/route.js";
import { open } from "./secret.js";
import {
  type Farmer,
  finishRun,
  lastRoundAt,
  listEnabled,
  lock,
  recordHarvest,
  recordPlant,
  recordWork,
  release,
  setEnabled,
  unharvested,
} from "./store.js";

/**
 * Seconds of hashing per round. Vercel Hobby gives the whole project 4 hours of CPU per 30 days,
 * and hashing uses most of it. More seconds find more zeros, so a bigger share of the block.
 */
const HASH_SECONDS = 2;
/**
 * Minutes between two rounds of one wallet. The schedule runs every 15 minutes, at a random time
 * in each window, so this gives about one round an hour. The runs between rounds only harvest.
 */
const ROUND_GAP_MINUTES = 50;
/** The work goes out this long before the run must end. */
const SEND_MARGIN_SECONDS = 20;
const TRACTOR_BATCH = 10;

const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

export function tractorChain(network: NetworkId): Chain {
  const env = networkEnv(network);
  return new Chain({ network: env.config, rpcUrl: env.rpcUrl, feePayer: backendFeePayer(network) });
}

/** The farm and tractor contracts of a network. Null where KALE Farm is not listed. */
export function kaleContracts(network: NetworkId): { farm: string; tractor: string | null } | null {
  const apps = deployment(network).apps ?? {};
  return apps["kale-farm"] ? { farm: apps["kale-farm"], tractor: apps["kale-tractor"] ?? null } : null;
}

/** The account's rule that lets this key call the farm. Null when it is gone or expired. */
export async function findTractorRule(chain: Chain, account: string, farm: string, publicKey: string) {
  const key = Keypair.fromPublicKey(publicKey).rawPublicKey();
  const verifier = chain.network.oz.ed25519Verifier;
  const [rules, latest] = await Promise.all([readRules(chain, account), chain.latestLedger()]);
  return (
    rules.find(
      (rule) =>
        rule.contextType.kind === "callContract" &&
        rule.contextType.contract === farm &&
        (rule.validUntil === null || rule.validUntil > latest) &&
        rule.signers.some((signer) => signer.verifier === verifier && sameBytes(signer.key, key)),
    ) ?? null
  );
}

interface Job {
  chain: Chain;
  farmer: Farmer;
  farm: string;
  tractor: string | null;
  sign: EntrySigner;
  /** Unix seconds when this run must be done. */
  endsAt: number;
}

/** Work and harvest need no signature. */
const noSignature: EntrySigner = async () => {
  throw new ChainError("This KALE call should need no signature.", "authorize");
};

async function harvestOne(job: Job, block: number): Promise<bigint> {
  const { chain, farmer, farm } = job;
  try {
    const sim = await chain.simulate(farm, "harvest", harvestArgs(farmer.account, block));
    const reward = sim.result ? BigInt(scValToNative(sim.result) as bigint) : 0n;
    await chain.authorizeAndRelay(sim, farmer.account, noSignature);
    await recordHarvest(farmer.account, block, reward);
    return reward;
  } catch (err) {
    // Gone, never worked, or already harvested (the phone may have done it): stop trying.
    const code = err instanceof ChainError ? err.code : undefined;
    if (code === 9 || code === 10 || code === 11) await recordHarvest(farmer.account, block, null);
    return 0n;
  }
}

/** Harvests every closed block this tractor worked. Returns a note, or null when nothing was due. */
async function harvestClosed(job: Job): Promise<string | null> {
  const { chain, farmer, farm, tractor } = job;
  const pending = await unharvested(farmer.account);
  if (pending.length === 0) return null;
  const { index } = await readFarm(chain, farm);
  const closed = pending.filter((block) => block < index);
  if (closed.length === 0) return null;
  let total = 0n;
  for (let i = 0; i < closed.length; i += TRACTOR_BATCH) {
    const batch = closed.slice(i, i + TRACTOR_BATCH);
    if (batch.length > 1 && tractor) {
      try {
        const sim = await chain.simulate(tractor, "harvest", [address(farmer.account), vec(batch.map(u32))]);
        const rewards = sim.result ? (scValToNative(sim.result) as bigint[]).map((value) => BigInt(value)) : [];
        await chain.authorizeAndRelay(sim, farmer.account, noSignature);
        for (const [n, block] of batch.entries()) {
          await recordHarvest(farmer.account, block, rewards[n] ?? 0n);
          total += rewards[n] ?? 0n;
        }
        continue;
      } catch {
        // One block in the batch failed. Fall back to one call per block.
      }
    }
    for (const block of batch) total += await harvestOne(job, block);
  }
  return `Harvested ${formatXlm(total)} KALE from ${closed.length === 1 ? "1 block" : `${closed.length} blocks`}.`;
}

/** Hashes for `seconds`, in short slices, so other wallets in the same run get their turn. */
async function hash(input: Uint8Array, seconds: number): Promise<WorkResult> {
  let best: WorkResult | null = null;
  let next = BigInt(Math.floor(Math.random() * 2 ** 48));
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    const slice = searchWork(input, next, 200, best);
    best = slice.best;
    next = slice.next;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return best!;
}

/** Sends the work for a planted block. Waits first, because a later work step earns a bigger share. */
async function work(job: Job, block: number, blockOpenedAt: number, plantLedger: number): Promise<string> {
  const { chain, farmer, farm } = job;
  const sendAt = Math.min(workSendTime(blockOpenedAt), job.endsAt - SEND_MARGIN_SECONDS);
  const startAt = sendAt - HASH_SECONDS;
  if (now() < startAt) await sleep((startAt - now()) * 1000);
  const entropy = await readBlockEntropy(chain, farm, block);
  if (!entropy) return `Block ${block} can't be read.`;
  const best = await hash(workInput(block, entropy, farmerTail(farmer.account)), HASH_SECONDS);
  // The farm refuses work in the same ledger as the plant.
  while ((await chain.latestLedger()) <= plantLedger) await sleep(1_000);
  if ((await readFarm(chain, farm)).index !== block) return `Block ${block} closed before the work step.`;
  const sim = await chain.simulate(farm, "work", workArgs(farmer.account, best.hash, best.nonce));
  await chain.authorizeAndRelay(sim, farmer.account, noSignature);
  const pail = await readPail(chain, farm, farmer.account, block);
  await recordWork(farmer.account, block, best.zeros, pail?.gap ?? null);
  return `Worked block ${block} with ${best.zeros} zeros${pail?.gap ? ` and a gap of ${pail.gap} ledgers` : ""}.`;
}

/** One round in the current block, if it can finish in this run. Returns a note. */
async function round(job: Job): Promise<string> {
  const { chain, farmer, farm } = job;
  for (;;) {
    const state = await readFarm(chain, farm);
    if (state.paused) return "The farm is paused.";
    const left = state.blockOpenedAt + KALE_BLOCK_SECONDS - now();
    const pail = await readPail(chain, farm, farmer.account, state.index);
    if (pail && pail.zeros !== null) return `Block ${state.index} is already worked.`;
    // Planted (by this tractor or by the phone) and not worked: finish it.
    if (pail) return work(job, state.index, state.blockOpenedAt, pail.sequence);

    // A block past its time is opened again by this plant, so it gets a full five minutes.
    const fresh = left <= -5 || left >= KALE_MIN_ROUND_SECONDS;
    if (fresh) {
      if (now() + HASH_SECONDS + SEND_MARGIN_SECONDS + 30 > job.endsAt) return "Not enough time left in this run.";
      const sim = await chain.simulate(farm, "plant", plantArgs(farmer.account));
      try {
        await chain.authorizeAndRelay(sim, farmer.account, job.sign);
      } catch (err) {
        // The relayer can report an error after the plant went out. If the pail is there, the
        // plant landed: go on to the work step, or the round is lost.
        const after = await readFarm(chain, farm);
        if (!(await readPail(chain, farm, farmer.account, after.index))) throw err;
      }
      const planted = await readFarm(chain, farm);
      await recordPlant(farmer.account, planted.index);
      continue;
    }
    // This block is about to close. Wait for the next one if the run is long enough.
    if (now() + left + 6 + KALE_MIN_ROUND_SECONDS > job.endsAt) return `Block ${state.index} closes in ${left} s. The next run farms.`;
    await sleep((left + 6) * 1000);
  }
}

/** One wallet's share of a run. Returns a note for the app, or null when there was nothing to do. */
export async function farmOnce(farmer: Farmer, endsAt: number): Promise<string | null> {
  const kale = kaleContracts(farmer.network);
  if (!kale) return "KALE Farm is not on this network.";
  const chain = tractorChain(farmer.network);
  const lastRound = await lastRoundAt(farmer.account);
  if (lastRound && Date.now() - lastRound.getTime() < ROUND_GAP_MINUTES * 60_000) {
    // Not time for a round yet. Harvest needs no signature, so this needs no key and no rule.
    const job: Job = { chain, farmer, farm: kale.farm, tractor: kale.tractor, sign: noSignature, endsAt };
    return harvestClosed(job).catch((err) => `The harvest failed: ${String(err).slice(0, 160)}`);
  }
  const rule = await findTractorRule(chain, farmer.account, kale.farm, farmer.publicKey);
  if (!rule) {
    await setEnabled(farmer.account, false);
    return "KaleFail Tractor's permission is gone or expired. Turn it on again in the app.";
  }
  const keypair = Keypair.fromSecret(open(farmer.secretEnc));
  const signer = keypairSigner(keypair, NETWORKS[farmer.network].oz.ed25519Verifier);
  const sign: EntrySigner = async (entry, contexts, expiration) => {
    if (contexts.some((context) => context.contract !== kale.farm)) {
      throw new ChainError("KaleFail Tractor signs calls to the KALE farm only.", "authorize");
    }
    return signEntry(entry, {
      ruleIds: contexts.map(() => rule.id),
      expiration,
      networkPassphrase: chain.networkPassphrase,
      signers: [signer],
    });
  };
  const job: Job = { chain, farmer, farm: kale.farm, tractor: kale.tractor, sign, endsAt };
  const notes: string[] = [];
  const harvested = await harvestClosed(job).catch((err) => `The harvest failed: ${String(err).slice(0, 160)}`);
  if (harvested) notes.push(harvested);
  notes.push(await round(job));
  return notes.join(" ");
}

/** One scheduled run for every wallet that turned the cloud tractor on. */
export async function runTractor(network: NetworkId, budgetSeconds: number): Promise<{ account: string; note: string }[]> {
  const endsAt = now() + budgetSeconds;
  const farmers = await listEnabled(network);
  const results = await Promise.allSettled(
    farmers.map(async (farmer) => {
      if (!(await lock(farmer.account, budgetSeconds + 30))) return { account: farmer.account, note: "Another run has this wallet." };
      let note: string | null;
      try {
        note = await farmOnce(farmer, endsAt);
      } catch (err) {
        note = `The run failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
      }
      // A run that did nothing keeps the last run and its note, so the app shows the last real work.
      if (note === null) await release(farmer.account);
      else await finishRun(farmer.account, note);
      return { account: farmer.account, note: note ?? "Nothing to do until the next round." };
    }),
  );
  return results.map((result, i) =>
    result.status === "fulfilled" ? result.value : { account: farmers[i].account, note: String(result.reason).slice(0, 300) },
  );
}
