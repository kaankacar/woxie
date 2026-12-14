// The cloud tractor on mainnet, end to end, with a new wallet and the real backend routes (in process):
// enroll, the owner allows the cloud key (one rule), start, one run farms a block, a later run harvests it,
// and a stop request signed by a key the wallet trusts turns it off. A device the wallet doesn't trust
// turns it off by removing the tractor's rule (STOP_ONLY=1 runs only this, with no farming).
// It also proves the shape of that rule: a KALE transfer and a staked plant are refused by the account.
// Spends no XLM. Needs DATABASE_URL and TRACTOR_SECRET (.env.local and .env).
import { app as api } from "@agent-wallet/api";
import {
  APP_RULE_DAYS,
  Chain,
  ChainError,
  Ed25519Owner,
  LEDGERS_PER_DAY,
  NETWORKS,
  SponsoredRelayer,
  addRuleArgs,
  address,
  authContexts,
  deployment,
  i128,
  keypairSigner,
  plantArgs,
  readFarm,
  readRules,
  removeRuleArgs,
  signEntry,
} from "@agent-wallet/core";
import { Keypair, hash } from "@stellar/stellar-sdk";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

/** Set to the hosted app (https://woxie.vercel.app) to drive the real Vercel schedule instead of a local run. */
const HOSTED = process.env.TRACTOR_URL ?? null;

const NET = NETWORKS.mainnet;
const FARM = deployment("mainnet").apps!["kale-farm"];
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

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const url = `${HOSTED ?? "http://local"}/api/mainnet/tractor${path}`;
  const send = HOSTED ? (input: string, init: RequestInit) => fetch(input, init) : (input: string, init: RequestInit) => Promise.resolve(api.request(input, init));
  const response = await send(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

/** A rule like the tractor's: the farm contract only, one Ed25519 key, no policy. */
async function addFarmRule(owner: Ed25519Owner, wallet: string, key: Keypair, name: string): Promise<number> {
  const rule = {
    contextType: { kind: "callContract" as const, contract: FARM },
    name,
    validUntil: (await chain.latestLedger()) + APP_RULE_DAYS * LEDGERS_PER_DAY,
    signers: [{ verifier: NET.oz.ed25519Verifier, key: key.rawPublicKey() }],
    policies: new Map(),
  };
  const sent = await owner.send(await chain.simulate(wallet, "add_context_rule", addRuleArgs(rule)));
  ok(`owner added rule "${name}" · ${NET.explorerTx(sent.hash)}`);
  const rules = await readRules(chain, wallet);
  return rules.find((candidate) => candidate.name === name)!.id;
}

/** Turns the tractor on again, then off the way an untrusted device does it: the owner removes its rule. */
async function stopByRevoking(owner: Ed25519Owner, wallet: string): Promise<void> {
  const restarted = await call<{ enabled: boolean }>("POST", "/start", { account: wallet });
  if (restarted.status === 200 && restarted.body.enabled) ok("the cloud tractor is on again");
  else bad(`start again answered ${restarted.status}`);
  const kept = await call<{ error?: string }>("POST", "/stop", { account: wallet, revoked: true });
  if (kept.status === 409) ok(`a stop while the rule is still there is refused: ${kept.body.error}`);
  else bad(`a stop while the rule is still there answered ${kept.status}`);
  const rule = (await readRules(chain, wallet)).find((candidate) => candidate.name === "trc:cloud");
  if (!rule) throw new Error("the tractor rule is missing");
  const removed = await owner.send(await chain.simulate(wallet, "remove_context_rule", removeRuleArgs(rule.id)));
  ok(`owner removed the tractor rule · ${NET.explorerTx(removed.hash)}`);
  const revoked = await call<{ enabled: boolean; lastNote: string | null }>("POST", "/stop", { account: wallet, revoked: true });
  if (revoked.status === 200 && !revoked.body.enabled) ok(`off: ${revoked.body.lastNote}`);
  else bad(`stop after the removal answered ${revoked.status}`);
}

try {
  step("A new mainnet wallet");
  const ownerKey = Keypair.random();
  const owner = new Ed25519Owner(chain, keypairSigner(ownerKey, NET.oz.ed25519Verifier), deployment("mainnet").accountWasmHash);
  const wallet = (await owner.create()).account;
  ok(`wallet ${wallet}`);

  step("Enroll and allow the cloud key");
  const enrolled = await call<{ publicKey: string }>("POST", "/enroll", { account: wallet });
  if (enrolled.status !== 200) throw new Error(`enroll answered ${enrolled.status}`);
  ok(`cloud key ${enrolled.body.publicKey}`);
  const early = await call<{ error?: string }>("POST", "/start", { account: wallet });
  if (early.status === 409) ok(`start before the rule is refused: ${early.body.error}`);
  else bad(`start before the rule answered ${early.status}`);
  await addFarmRule(owner, wallet, Keypair.fromPublicKey(enrolled.body.publicKey), "trc:cloud");
  const started = await call<{ enabled: boolean }>("POST", "/start", { account: wallet });
  if (started.status === 200 && started.body.enabled) ok("the cloud tractor is on");
  else throw new Error(`start answered ${started.status}`);

  if (process.env.STOP_ONLY) {
    step("Stop from a device the wallet doesn't trust: the owner removes the rule");
    await stopByRevoking(owner, wallet);
    console.log(failures === 0 ? "\nTRACTOR CHECK PASSED" : `\nTRACTOR CHECK FAILED (${failures})`);
    process.exit(failures === 0 ? 0 : 1);
  }

  const farm = await readFarm(chain, FARM);

  /** One tractor run: the production schedule when hosted, the dev endpoint otherwise. Returns the run's note. */
  const runOnce = async (seconds: number, done: (status: { rounds: number; recent: { block: number; harvestedAt: string | null }[] }) => boolean) => {
    if (!HOSTED) {
      const run = await call<{ results: { account: string; note: string }[] }>("POST", `/run?seconds=${seconds}`);
      return run.body.results.find((result) => result.account === wallet)?.note ?? "(no note)";
    }
    const before = (await call<{ lastRun: string | null }>("GET", `/${wallet}`)).body.lastRun;
    execFileSync("npx", ["--yes", "vercel@66.6.0", "schedules", "invoke", "kale-tractor"], { cwd: resolve(import.meta.dirname, ".."), stdio: "ignore" });
    for (let i = 0; i < 40; i++) {
      await sleep(15_000);
      const status = (await call<{ lastRun: string | null; lastNote: string | null; rounds: number; recent: { block: number; harvestedAt: string | null }[] }>("GET", `/${wallet}`)).body;
      if (status.lastRun !== before && done(status)) return status.lastNote ?? "(no note)";
    }
    return "(the scheduled run did not finish in 10 minutes)";
  };

  step(HOSTED ? "Run 1 on the production schedule: farm one block" : "Run 1: farm one block (plant, wait for the gap, hash, work)");
  const started1 = Date.now();
  const note1 = await runOnce(280, (status) => status.rounds >= 1);
  // Scheduled runs can overlap, so the last note may be another run's. The record is what counts.
  const worked = (await call<{ recent: { block: number; zeros: number | null; gap: number | null }[] }>("GET", `/${wallet}`)).body.recent.find((pail) => pail.zeros !== null);
  if (worked) ok(`the server worked block ${worked.block}: ${worked.zeros} zeros, gap ${worked.gap} ledgers (${Math.round((Date.now() - started1) / 1000)} s; last note: ${note1})`);
  else bad(`run 1: ${note1}`);

  step("Run 2, after the block closes: harvest");
  const status1 = await call<{ recent: { block: number; zeros: number | null }[] }>("GET", `/${wallet}`);
  const block = status1.body.recent.find((pail) => pail.zeros !== null)?.block;
  if (block !== undefined) {
    while ((await readFarm(chain, FARM)).index <= block) await sleep(15_000);
    const note2 = await runOnce(40, (status) => status.recent.some((pail) => pail.block === block && pail.harvestedAt));
    const harvested = (await call<{ recent: { block: number; reward: string | null; harvestedAt: string | null }[] }>("GET", `/${wallet}`)).body.recent.find((pail) => pail.block === block);
    if (harvested?.harvestedAt) ok(`the server harvested block ${block}: ${harvested.reward} stroops of KALE (last note: ${note2})`);
    else bad(`run 2: ${note2}`);
  } else bad("no block was recorded");
  const status2 = await call<{ rounds: number; harvested: string; recent: { harvestedAt: string | null }[] }>("GET", `/${wallet}`);
  if (status2.body.rounds >= 1 && status2.body.recent.some((pail) => pail.harvestedAt)) ok(`status: 1 round, ${status2.body.harvested} stroops of KALE harvested`);
  else bad(`status: ${JSON.stringify(status2.body).slice(0, 300)}`);

  step("The rule's shape: the farm only, no staking, no transfers (the wallet holds KALE now)");
  const held = BigInt((await chain.read(farm.asset, "balance", [address(wallet)])) as bigint);
  if (held === 0n) bad("the wallet holds no KALE, so a refusal could come from the token's balance check");
  const probe = Keypair.random();
  const probeRule = await addFarmRule(owner, wallet, probe, "trc:probe");
  const probeSigner = keypairSigner(probe, NET.oz.ed25519Verifier);
  const forced = (ruleId: number) => async (entry: Parameters<Parameters<Chain["authorize"]>[2]>[0]) =>
    signEntry(entry, {
      ruleIds: authContexts(entry).map(() => ruleId),
      expiration: (await chain.latestLedger()) + 60,
      networkPassphrase: NET.passphrase,
      signers: [probeSigner],
    });
  for (const [label, contract, fn, args] of [
    // To a contract address: it needs no trustline, so only the account's rules can stop it.
    ["a KALE transfer to another address", farm.asset, "transfer", [address(wallet), address(FARM), i128(1n)]],
    ["a plant with a stake of 1 stroop", FARM, "plant", plantArgs(wallet, 1n)],
  ] as const) {
    try {
      const sim = await chain.simulate(contract, fn, [...args]);
      await chain.authorize(sim, wallet, forced(probeRule));
      bad(`${label}: the account allowed it`);
    } catch (err) {
      // Only a refusal by the account's rules counts. A token error would prove nothing.
      if (err instanceof ChainError && err.refusedByAccount) ok(`${label}: the account refused it (#${err.code} ${err.errorName ?? ""})`);
      else bad(`${label}: refused, but not by the account: ${err instanceof ChainError ? `#${err.code} ${err.message}` : String(err).slice(0, 200)}`);
    }
  }

  step("Stop: only a key the wallet trusts can turn it off");
  const timestamp = Date.now();
  const digest = hash(new TextEncoder().encode(`woxie:tractor:stop:${wallet}:${timestamp}`));
  const stranger = Keypair.random();
  const refused = await call<{ error?: string }>("POST", "/stop", {
    account: wallet,
    key: Buffer.from(stranger.rawPublicKey()).toString("hex"),
    timestamp,
    signature: Buffer.from(stranger.sign(Buffer.from(digest))).toString("hex"),
  });
  if (refused.status === 403) ok(`a stranger's stop is refused: ${refused.body.error}`);
  else bad(`a stranger's stop answered ${refused.status}`);
  const stopped = await call<{ enabled: boolean }>("POST", "/stop", {
    account: wallet,
    key: Buffer.from(ownerKey.rawPublicKey()).toString("hex"),
    timestamp,
    signature: Buffer.from(ownerKey.sign(Buffer.from(digest))).toString("hex"),
  });
  if (stopped.status === 200 && !stopped.body.enabled) ok("the owner's signed stop turned it off");
  else bad(`stop answered ${stopped.status}`);

  step("Stop from a device the wallet doesn't trust (the Home Screen app on iPhone): the owner removes the rule");
  await stopByRevoking(owner, wallet);
} catch (err) {
  bad(`stopped: ${err instanceof Error ? err.message : String(err)}`);
}

console.log(failures === 0 ? "\nTRACTOR CHECK PASSED" : `\nTRACTOR CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
