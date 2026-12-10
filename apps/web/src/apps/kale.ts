/**
 * KALE Farm (github.com/kalepail/KALE-sc), run by the wallet.
 * A round is: plant (the agent key signs, stake 0), work (a proof of work hashed on this
 * device, no signature), and harvest (after the block closes, no signature).
 * The agent only starts a round. The wallet does the work step and the harvest on its own.
 */
import {
  ChainError,
  type EntrySigner,
  LEDGERS_PER_DAY,
  addRuleArgs,
  addRulesArgs,
  buildStakeRule,
  readStakeRemaining,
  KALE_BLOCK_SECONDS,
  KALE_MIN_ROUND_SECONDS,
  type WorkResult,
  address,
  farmerTail,
  u32,
  vec,
  formatXlm,
  harvestArgs,
  readBlockEntropy,
  readFarm,
  readPail,
  workArgs,
  workInput,
  workSendTime,
} from "@agent-wallet/core";
import { scValToNative } from "@stellar/stellar-sdk";
import { create } from "zustand";
import { type Proposal, describeBlocked, execute, prepare } from "../agent/agent";
import { clockTime } from "../format";
import { scoped } from "../network";
import { sessionKey } from "../signer";
import { chain, dep } from "../wallet/services";
import { type InstalledView, ownerSend, plainError, useWallet } from "../wallet/store";

/** The farm contract on this network. Null where KALE Farm is not listed. */
export const KALE_FARM: string | null = dep?.apps?.["kale-farm"] ?? null;
export const isKaleFarm = (contract: string) => KALE_FARM !== null && contract === KALE_FARM;

/** The KALE tractor (kalepail/kale-site): harvests many blocks in one call, with no signature. */
export const KALE_TRACTOR: string | null = dep?.apps?.["kale-tractor"] ?? null;

/** The work step goes out at least this long after the plant, so there is time to hash. */
const MIN_HASH_SECONDS = 20;
const HARVEST_POLL_MS = 20_000;
/** Blocks per tractor call. */
const TRACTOR_BATCH = 10;
/** Autofarm checks the farm this often. */
const AUTOFARM_TICK_MS = 10_000;
/** After a failed round, autofarm waits this long before it tries again. */
const AUTOFARM_BACKOFF_MS = 60_000;
/** The device clock and the ledger clock can differ a little. */
const CLOCK_MARGIN_SECONDS = 5;

/** The farm's error codes (contract_farm.rs), in plain words. */
const FARM_ERRORS: Record<number, string> = {
  4: "The KALE farm is paused right now.",
  8: "This wallet already planted in the current block. Wait for the next one.",
  9: "There is no plant for this block.",
  10: "The work step for this block is missing.",
  11: "That block is gone. It was not harvested in time.",
  13: "The work step was not accepted.",
  14: "That block has not closed yet.",
  15: "The work step came too early. Wait one ledger after the plant.",
};

function farmError(err: unknown): string {
  if (err instanceof ChainError && err.code !== undefined && FARM_ERRORS[err.code]) return FARM_ERRORS[err.code];
  return plainError(err);
}

const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Work and harvest need no signature. This signer is never asked for one. */
const noSignature: EntrySigner = async () => {
  throw new ChainError("This KALE call should need no signature.", "authorize");
};

export type RoundPhase = "waiting" | "planting" | "working" | "sending" | "worked" | "failed";

/** The round in progress on this device. */
export interface Round {
  phase: RoundPhase;
  /** Block index. Null until the plant lands. */
  index: number | null;
  /** Unix seconds: when the plant goes out (waiting), when the work goes out, when the block can close. */
  plantAt?: number;
  sendAt?: number;
  closesAt?: number;
  /** Best proof of work so far, in leading zero hex digits. */
  zeros: number | null;
  /** Hashes tried, and hashes per second. */
  tried: number;
  rate: number;
  /** Hash of the work transaction. */
  hash?: string;
  error?: string;
}

export interface Harvest {
  index: number;
  reward: bigint;
  hash: string;
  /** Blocks in this harvest. More than one when the tractor harvested a batch. */
  blocks?: number;
}

interface KaleState {
  round: Round | null;
  /** Blocks worked and not harvested yet. Kept on this device. */
  pending: number[];
  /** KALE held by the wallet, in stroops. Null until read. */
  balance: bigint | null;
  lastHarvest: Harvest | null;
  /** Autofarm: a round in every block while the app is open. */
  auto: boolean;
  /** Rounds autofarm finished since the app opened. */
  autoRounds: number;
  /** KALE (stroops) each round stakes. 0 means no stake. Kept on this device. */
  stakePerRound: bigint;
  /** What the stake rule still allows today. Null when there is no stake rule. */
  stakeLeft: bigint | null;
}

export const useKale = create<KaleState>(() => ({
  round: null,
  pending: [],
  balance: null,
  lastHarvest: null,
  auto: false,
  autoRounds: 0,
  stakePerRound: 0n,
  stakeLeft: null,
}));

const patchRound = (patch: Partial<Round>) =>
  useKale.setState((state) => ({ round: state.round ? { ...state.round, ...patch } : null }));

/** True while a round is busy on this device. A second one must wait. */
export const roundBusy = (round: Round | null) =>
  round !== null && round.phase !== "worked" && round.phase !== "failed";

// Blocks waiting for harvest, per wallet and network.
const pendingKey = (account: string) => scoped(`aw:kale:pending:${account}`);

function loadPending(account: string): number[] {
  try {
    const value = JSON.parse(localStorage.getItem(pendingKey(account)) ?? "[]") as unknown;
    return Array.isArray(value) ? value.filter((item): item is number => Number.isInteger(item)) : [];
  } catch {
    return [];
  }
}

function savePending(account: string, pending: number[]): void {
  const unique = [...new Set(pending)].sort((a, b) => a - b);
  localStorage.setItem(pendingKey(account), JSON.stringify(unique));
  useKale.setState({ pending: unique });
}

let assetId: string | null = null;
/** The KALE token contract, read from the farm. */
export async function kaleAsset(): Promise<string> {
  assetId ??= (await readFarm(chain, KALE_FARM!)).asset;
  return assetId;
}

export async function refreshKaleBalance(account: string): Promise<void> {
  if (!KALE_FARM) return;
  try {
    const balance = await chain.read<bigint>(await kaleAsset(), "balance", [address(account)]);
    useKale.setState({ balance: BigInt(balance) });
  } catch {
    // A wallet that never held KALE has no balance entry. The token reads that as zero.
    useKale.setState((state) => ({ balance: state.balance ?? 0n }));
  }
}

/**
 * Waits until a plant can open a useful round. A block that is about to close leaves no time
 * for the work step, and a block this wallet already planted in refuses a second plant.
 */
async function waitForBlock(account: string): Promise<void> {
  for (;;) {
    const farm = await readFarm(chain, KALE_FARM!);
    if (farm.paused) throw new Error(FARM_ERRORS[4]);
    const left = farm.blockOpenedAt + KALE_BLOCK_SECONDS - now();
    // The block is past its time. This plant opens the next block, so it gets a full one.
    if (left <= -CLOCK_MARGIN_SECONDS) return;
    const planted = await readPail(chain, KALE_FARM!, account, farm.index);
    if (!planted && left >= KALE_MIN_ROUND_SECONDS) return;
    const wait = Math.max(3, left + CLOCK_MARGIN_SECONDS + 1);
    useKale.setState({ round: { phase: "waiting", index: null, plantAt: now() + wait, zeros: null, tried: 0, rate: 0 } });
    await sleep(wait * 1000);
  }
}

let worker: Worker | null = null;
let sendEarly: (() => void) | null = null;

/** Sends the work step now instead of waiting. Fewer ledgers of gap means a smaller share. */
export function sendWorkNow(): void {
  sendEarly?.();
}

interface WorkJob {
  account: string;
  index: number;
  input: Uint8Array;
  plantLedger: number;
  sendAt: number;
  closesAt: number;
}

async function keepScreenOn(): Promise<{ release(): Promise<void> } | null> {
  try {
    const wakeLock = (navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } })
      .wakeLock;
    return wakeLock ? await wakeLock.request("screen") : null;
  } catch {
    return null;
  }
}

/** Hashes until the send time, then sends the best proof of work. Runs in the background. */
async function runWork(job: WorkJob): Promise<void> {
  worker?.terminate();
  const lock = await keepScreenOn();
  const hashing = new Worker(new URL("./kaleWorker.ts", import.meta.url), { type: "module" });
  worker = hashing;
  let best: WorkResult | null = null;
  let tried = 0;
  const started = Date.now();
  hashing.onmessage = (event: MessageEvent<{ tried: number; best: { nonce: string; hash: Uint8Array; zeros: number } }>) => {
    tried += event.data.tried;
    const found = event.data.best;
    if (!best || found.zeros > best.zeros) best = { nonce: BigInt(found.nonce), hash: found.hash, zeros: found.zeros };
    patchRound({ zeros: best.zeros, tried, rate: Math.round(tried / Math.max(1, (Date.now() - started) / 1000)) });
  };
  const start = BigInt(Math.floor(Math.random() * 2 ** 48));
  hashing.postMessage({ type: "start", input: job.input, start: start.toString() });
  useKale.setState({
    round: { phase: "working", index: job.index, sendAt: job.sendAt, closesAt: job.closesAt, zeros: null, tried: 0, rate: 0 },
  });

  await new Promise<void>((resolve) => {
    const timer = setInterval(() => {
      if (now() >= useKale.getState().round!.sendAt!) {
        clearInterval(timer);
        resolve();
      }
    }, 500);
    sendEarly = () => {
      clearInterval(timer);
      resolve();
    };
  });
  sendEarly = null;
  hashing.terminate();
  if (worker === hashing) worker = null;
  await lock?.release().catch(() => undefined);

  const work = best as WorkResult | null;
  if (!work) {
    patchRound({ phase: "failed", error: "The work step found nothing to send." });
    return;
  }
  patchRound({ phase: "sending" });
  try {
    // The farm refuses work in the same ledger as the plant.
    while ((await chain.latestLedger()) <= job.plantLedger) await sleep(1_000);
    const sim = await chain.simulate(KALE_FARM!, "work", workArgs(job.account, work.hash, work.nonce));
    const { hash } = await chain.authorizeAndRelay(sim, job.account, noSignature);
    patchRound({ phase: "worked", hash });
    if (useKale.getState().auto) useKale.setState((state) => ({ autoRounds: state.autoRounds + 1 }));
    savePending(job.account, [...loadPending(job.account), job.index]);
    useWallet.getState().log({ kind: "app", text: `KALE Farm: worked block ${job.index} (${work.zeros} zeros)`, hash });
    scheduleHarvest(job.account);
  } catch (err) {
    patchRound({ phase: "failed", error: farmError(err) });
  }
}

/**
 * Call after a plant landed. Starts the work step in the background.
 * Returns a plain sentence about the round, for the agent and the user.
 */
export async function startWork(account: string): Promise<string> {
  const farm = await readFarm(chain, KALE_FARM!);
  const pail = await readPail(chain, KALE_FARM!, account, farm.index);
  if (!pail) throw new Error("The plant did not show up in the current block.");
  const entropy = await readBlockEntropy(chain, KALE_FARM!, farm.index);
  if (!entropy) throw new Error("The current block can't be read.");
  const closesAt = farm.blockOpenedAt + KALE_BLOCK_SECONDS;
  const sendAt = Math.min(Math.max(workSendTime(farm.blockOpenedAt), now() + MIN_HASH_SECONDS), closesAt - 10);
  void runWork({
    account,
    index: farm.index,
    input: workInput(farm.index, entropy, farmerTail(account)),
    plantLedger: pail.sequence,
    sendAt,
    closesAt,
  });
  const minutes = Math.max(1, Math.round((sendAt - now()) / 60));
  return `Planted in block ${farm.index} with no stake. The wallet now does the work step and sends it at about ${clockTime(sendAt)} (in about ${minutes} min). The app must stay open until then. After the block closes, the wallet harvests the KALE on its own.`;
}

/** Waits for a good moment, then lets `plant` run. Throws when the farm can't take a plant. */
export async function beforePlant(account: string): Promise<void> {
  if (roundBusy(useKale.getState().round)) throw new Error("A KALE round is already running on this device.");
  await waitForBlock(account);
  useKale.setState({ round: { phase: "planting", index: null, zeros: null, tried: 0, rate: 0 } });
}

/** Marks the round as failed. Use when the plant did not go through. */
export function plantFailed(message: string): void {
  patchRound({ phase: "failed", error: message });
}

const stakeKey = (account: string) => scoped(`aw:kale:stake:${account}`);

function loadStakePerRound(account: string): bigint {
  try {
    return BigInt(localStorage.getItem(stakeKey(account)) ?? "0");
  } catch {
    return 0n;
  }
}

/** Sets the stake of each round, in KALE stroops. 0 stops staking. */
export function setStakePerRound(amount: bigint): void {
  const { account } = useWallet.getState();
  if (!account) return;
  localStorage.setItem(stakeKey(account), (amount > 0n ? amount : 0n).toString());
  useKale.setState({ stakePerRound: amount > 0n ? amount : 0n });
}

/** Reads what the stake rule still allows today. */
export async function refreshStake(view: InstalledView | undefined): Promise<void> {
  const { account } = useWallet.getState();
  if (!account) return;
  useKale.setState({ stakePerRound: loadStakePerRound(account) });
  const rule = view?.app.stakeRule;
  if (!rule || !dep?.stakePolicy) return useKale.setState({ stakeLeft: null });
  const left = await readStakeRemaining(chain, dep.stakePolicy, account, rule.id).catch(() => null);
  useKale.setState({ stakeLeft: left });
}

/**
 * Lets the agent key stake KALE: one owner approval adds a rule on the KALE token with the stake
 * policy. The account then allows burns from this wallet up to `dailyLimit` a day, and nothing else.
 */
export async function allowStaking(view: InstalledView, perRound: bigint, dailyLimit: bigint): Promise<void> {
  const { account } = useWallet.getState();
  if (!account || !dep?.stakePolicy || !view.manifest) throw new Error("Staking is not available on this network.");
  if (perRound <= 0n || perRound > dailyLimit) throw new Error("The stake of a round must be more than zero and within the daily limit.");
  const [key, latestLedger, token] = await Promise.all([sessionKey(), chain.latestLedger(), kaleAsset()]);
  const rule = buildStakeRule({
    manifestId: view.manifest.id,
    token,
    limit: dailyLimit,
    periodLedgers: LEDGERS_PER_DAY,
    agent: key.signer,
    stakePolicy: dep.stakePolicy,
    latestLedger,
  });
  const sim =
    dep.account === "stock"
      ? await chain.simulate(account, "add_context_rule", addRuleArgs(rule))
      : await chain.simulate(account, "add_context_rules", addRulesArgs([rule]));
  const { hash } = await ownerSend(sim);
  useWallet.getState().log({ kind: "installed", text: `KALE Farm may stake up to ${kaleText(dailyLimit)} a day`, hash });
  setStakePerRound(perRound);
  await useWallet.getState().refresh();
}

/** The stake for the next round: the setting, if the rule, the balance, and today's limit allow it. */
function nextStake(view: InstalledView): bigint {
  const { stakePerRound, stakeLeft, balance } = useKale.getState();
  if (stakePerRound <= 0n || !view.app.stakeRule) return 0n;
  if (balance === null || balance < stakePerRound) return 0n;
  if (stakeLeft !== null && stakeLeft < stakePerRound) return 0n;
  return stakePerRound;
}

/**
 * True when this wallet has a plant in the current block. A relayer can report an error after
 * the plant went out; then the round must go on to the work step.
 */
export async function plantLanded(account: string): Promise<boolean> {
  if (!KALE_FARM) return false;
  try {
    const farm = await readFarm(chain, KALE_FARM);
    const pail = await readPail(chain, KALE_FARM, account, farm.index);
    return pail !== null && pail.zeros === null;
  } catch {
    return false;
  }
}

/** One tap: a whole round with the agent key. */
export async function farmRound(view: InstalledView): Promise<string> {
  const { account } = useWallet.getState();
  if (!account || !KALE_FARM || !view.manifest) throw new Error("KALE Farm is not installed.");
  await beforePlant(account);
  try {
    await refreshStake(view);
    const proposal: Proposal = {
      appId: view.manifest.id,
      contract: KALE_FARM,
      function: "plant",
      args: { farmer: account, amount: nextStake(view).toString() },
    };
    const action = await prepare(proposal);
    if (action.mode === "owner") throw new Error(describeBlocked(action));
    try {
      await execute(action, false);
    } catch (err) {
      if (!(await plantLanded(account))) throw err;
    }
  } catch (err) {
    const message = farmError(err);
    plantFailed(message);
    throw new Error(message);
  }
  return startWork(account);
}

/** Harvests one block with the farm. */
async function harvestOne(account: string, index: number): Promise<{ done: Harvest[]; retry: number[] }> {
  try {
    const sim = await chain.simulate(KALE_FARM!, "harvest", harvestArgs(account, index));
    const reward = sim.result ? BigInt(scValToNative(sim.result) as bigint) : 0n;
    const { hash } = await chain.authorizeAndRelay(sim, account, noSignature);
    useWallet.getState().log({
      kind: "app",
      text: `KALE Farm: harvested block ${index}`,
      amount: reward.toString(),
      code: "KALE",
      hash,
    });
    return { done: [{ index, reward, hash }], retry: [] };
  } catch (err) {
    // Gone or already harvested: drop it. Anything else: try again later.
    const code = err instanceof ChainError ? err.code : undefined;
    return { done: [], retry: code === 9 || code === 10 || code === 11 ? [] : [index] };
  }
}

/** Harvests several blocks in one transaction with the KALE tractor. */
async function harvestWithTractor(account: string, indexes: number[]): Promise<{ done: Harvest[]; retry: number[] }> {
  try {
    const sim = await chain.simulate(KALE_TRACTOR!, "harvest", [address(account), vec(indexes.map(u32))]);
    const rewards = sim.result ? (scValToNative(sim.result) as bigint[]).map((value) => BigInt(value)) : [];
    const { hash } = await chain.authorizeAndRelay(sim, account, noSignature);
    const total = rewards.reduce((sum, value) => sum + value, 0n);
    useWallet.getState().log({
      kind: "app",
      text: `KALE Farm: KaleFail Tractor harvested ${indexes.length} blocks`,
      amount: total.toString(),
      code: "KALE",
      hash,
    });
    return { done: indexes.map((index, i) => ({ index, reward: rewards[i] ?? 0n, hash })), retry: [] };
  } catch (err) {
    // Error 2: none of these blocks has a reward left. Drop them.
    if (err instanceof ChainError && err.code === 2) return { done: [], retry: [] };
    const done: Harvest[] = [];
    const retry: number[] = [];
    for (const index of indexes) {
      const result = await harvestOne(account, index);
      done.push(...result.done);
      retry.push(...result.retry);
    }
    return { done, retry };
  }
}

let harvesting = false;

/** Harvests every closed block this device worked. Returns what came in. */
export async function harvestReady(account: string): Promise<Harvest[]> {
  if (!KALE_FARM || harvesting) return [];
  const pending = loadPending(account);
  if (pending.length === 0) return [];
  harvesting = true;
  try {
    const farm = await readFarm(chain, KALE_FARM);
    const closed = pending.filter((index) => index < farm.index);
    const keep = new Set(pending.filter((index) => index >= farm.index));
    const done: Harvest[] = [];
    for (let i = 0; i < closed.length; i += TRACTOR_BATCH) {
      const batch = closed.slice(i, i + TRACTOR_BATCH);
      const result = batch.length > 1 && KALE_TRACTOR ? await harvestWithTractor(account, batch) : await harvestOne(account, batch[0]);
      done.push(...result.done);
      for (const index of result.retry) keep.add(index);
    }
    savePending(account, [...keep]);
    if (done.length > 0) {
      const total = done.reduce((sum, item) => sum + item.reward, 0n);
      const last = done[done.length - 1];
      useKale.setState({ lastHarvest: { index: last.index, reward: total, hash: last.hash, blocks: done.length } });
      await refreshKaleBalance(account);
    }
    return done;
  } finally {
    harvesting = false;
  }
}

let harvestTimer: ReturnType<typeof setInterval> | null = null;

/** Checks for closed blocks while the app is open, until nothing is left to harvest. */
function scheduleHarvest(account: string): void {
  if (harvestTimer) return;
  harvestTimer = setInterval(() => {
    if (loadPending(account).length === 0) {
      clearInterval(harvestTimer!);
      harvestTimer = null;
      return;
    }
    void harvestReady(account).catch(() => undefined);
  }, HARVEST_POLL_MS);
}

/** On app start: show the balance, harvest what closed, and pick up a round a reload cut off. */
export async function resumeKale(account: string): Promise<void> {
  if (!KALE_FARM) return;
  useKale.setState({ pending: loadPending(account), stakePerRound: loadStakePerRound(account) });
  if (localStorage.getItem(autoKey(account)) === "1") startAutofarm(account);
  await refreshKaleBalance(account);
  await harvestReady(account).catch(() => undefined);
  if (loadPending(account).length > 0) scheduleHarvest(account);
  if (roundBusy(useKale.getState().round)) return;
  try {
    const farm = await readFarm(chain, KALE_FARM);
    const pail = await readPail(chain, KALE_FARM, account, farm.index);
    const closesAt = farm.blockOpenedAt + KALE_BLOCK_SECONDS;
    // Planted, not worked yet, and still time: finish the round.
    if (pail && pail.zeros === null && closesAt - now() > 15) await startWork(account);
  } catch {
    // Nothing to resume.
  }
}

const autoKey = (account: string) => scoped(`aw:kale:auto:${account}`);

let autoTimer: ReturnType<typeof setInterval> | null = null;
let autoLock: { release(): Promise<void> } | null = null;
let ticking = false;
let failedAt = 0;

function kaleView(): InstalledView | undefined {
  return useWallet.getState().installed.find((view) => view.manifest?.contracts.includes(KALE_FARM ?? "") && view.usableHere);
}

/** One step of autofarm: harvest what closed, then start the next round when none is running. */
async function tick(account: string): Promise<void> {
  if (ticking || !useKale.getState().auto) return;
  ticking = true;
  try {
    await harvestReady(account).catch(() => undefined);
    if (roundBusy(useKale.getState().round) || Date.now() - failedAt < AUTOFARM_BACKOFF_MS) return;
    const view = kaleView();
    if (!view) return;
    await farmRound(view);
  } catch {
    // The card shows the error. Try again after a pause.
    failedAt = Date.now();
  } finally {
    ticking = false;
  }
}

const onVisible = () => {
  const { account } = useWallet.getState();
  if (document.visibilityState !== "visible" || !account || !useKale.getState().auto) return;
  // The screen lock ends when the page is hidden. Take it again, and catch up at once.
  void keepScreenOn().then((lock) => {
    void autoLock?.release().catch(() => undefined);
    autoLock = lock;
  });
  void tick(account);
};

function startAutofarm(account: string): void {
  useKale.setState({ auto: true });
  if (autoTimer) return;
  autoTimer = setInterval(() => void tick(account), AUTOFARM_TICK_MS);
  document.addEventListener("visibilitychange", onVisible);
  void keepScreenOn().then((lock) => {
    autoLock = lock;
  });
  void tick(account);
}

function stopAutofarm(): void {
  useKale.setState({ auto: false });
  if (autoTimer) clearInterval(autoTimer);
  autoTimer = null;
  document.removeEventListener("visibilitychange", onVisible);
  void autoLock?.release().catch(() => undefined);
  autoLock = null;
}

/**
 * Autofarm, the tractor: plants, works, and harvests in every block while the app is open,
 * with the agent key and inside the same permission. The choice is kept on this device.
 */
export function setAutofarm(on: boolean): void {
  const { account } = useWallet.getState();
  if (!account || !KALE_FARM) return;
  localStorage.setItem(autoKey(account), on ? "1" : "0");
  if (on) startAutofarm(account);
  else stopAutofarm();
}

// Logging out stops autofarm.
useWallet.subscribe((state) => {
  if (!state.account && useKale.getState().auto) stopAutofarm();
});

/** "12.5 KALE" */
export const kaleText = (stroops: bigint) => `${formatXlm(stroops)} KALE`;
