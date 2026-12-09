// Full flow on Stellar testnet, through the same relayer path the app uses:
// create account, fund it, install the sample app, the agent tips, the limit blocks the next tip.
// It then proves the other limits of the agent key and lands one refused payment on the ledger.
//
// The owner is an Ed25519 key here because a passkey needs a browser. It goes through the
// same OwnerSigner interface and the same account contract as the passkey owner.
import { app as api } from "@agent-wallet/api";
import {
  Chain,
  ChainError,
  Ed25519Owner,
  type EntrySigner,
  type InstalledApp,
  type OwnerSigner,
  WalletOwner,
  NETWORK,
  OWNER_RULE_ID,
  OZ,
  SponsoredRelayer,
  addRulesArgs,
  address,
  authContexts,
  buildInstallPlan,
  deployment,
  formatXlm,
  i128,
  installedApps,
  keypairSigner,
  keypairWallet,
  matchesManifest,
  readAllowance,
  readRules,
  removeRulesArgs,
  ruleIdsFor,
  signEntry,
  u32,
  validateManifest,
  vec,
} from "@agent-wallet/core";
import { BASE_FEE, Keypair, Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";

const XLM = 10_000_000n;
const dep = deployment("testnet");
const { otherTipJar, recipientPolicy } = dep;
const TIP_JAR = dep.tipJar;
if (!otherTipJar || !TIP_JAR || !recipientPolicy) {
  throw new Error("The testnet deployment lacks the tip jars or the recipient policy. Run pnpm deploy:testnet.");
}

// In-process relayer: the real backend route, with the Channels key from .env. No server needed.
const relayer = new SponsoredRelayer("http://local/api/testnet/relay", (url, init) =>
  Promise.resolve(api.request(String(url), init as RequestInit)),
);
const chain = new Chain({ feePayer: relayer });

let failures = 0;
const tx = (hash: string) => NETWORK.explorerTx(hash);
const step = (text: string) => console.log(`\n▸ ${text}`);
const ok = (text: string) => console.log(`  ✓ ${text}`);
const bad = (text: string) => {
  failures += 1;
  console.log(`  ✗ ${text}`);
};

/** Runs an action that the account must refuse, and checks the contract error code. */
async function expectRefused(label: string, code: number, action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
    bad(`${label}: it went through, but the account should have refused it`);
  } catch (err) {
    if (err instanceof ChainError && err.code === code) {
      ok(`${label}: refused with #${code} ${err.errorName ?? ""} at the "${err.stage}" stage`);
    } else {
      const detail = err instanceof ChainError ? `#${err.code} ${err.message} | ${String(err.details).slice(0, 400)}` : String(err);
      bad(`${label}: expected #${code}, got ${detail}`);
    }
  }
}

async function friendbot(publicKey: string): Promise<void> {
  const res = await fetch(`${NETWORK.friendbotUrl}?addr=${publicKey}`);
  if (!res.ok) throw new Error(`Friendbot failed: ${res.status}`);
}

/** Sends one classic-account transaction straight to the network. Used only for funding and for the onchain refusal. */
async function sendDirect(source: Keypair, func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[]) {
  const account = await chain.server.getAccount(source.publicKey());
  const draft = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK.passphrase })
    .addOperation(Operation.invokeHostFunction({ func, auth }))
    .setTimeout(60)
    .build();
  const prepared = await chain.server.prepareTransaction(draft);
  prepared.sign(source);
  return prepared;
}

// ───────────────────────────────────────────────────────────────────────────

// `--owner=wallet` runs the same flow with the owner in a Stellar wallet (a G account), as with Varial or LOBSTR.
const walletOwner = process.argv.includes("--owner=wallet");
let owner: OwnerSigner;
if (walletOwner) {
  step("Log in with a wallet: the account's owner is a G address, and connecting deploys the account");
  const walletKey = Keypair.random();
  await friendbot(walletKey.publicKey());
  owner = new WalletOwner(chain, keypairWallet(walletKey, NETWORK.passphrase), dep.accountWasmHash);
  ok(`wallet account ${walletKey.publicKey()}`);
} else {
  step("Create the account (owner key on rule 0, deployed through the relayer)");
  owner = new Ed25519Owner(chain, keypairSigner(Keypair.random(), OZ.ed25519Verifier), dep.accountWasmHash);
}
const created = await owner.create();
const wallet = created.account;
ok(`wallet ${wallet}`);
ok(`deploy tx ${tx(created.hash!)}`);

/** One owner-approved call: simulate it, then let the owner authorize and send it. */
const ownerInvoke = async (contract: string, method: string, args: xdr.ScVal[]) =>
  owner.send(await chain.simulate(contract, method, args));

step("Fund it from an existing classic wallet (one token transfer from a G account)");
const funder = Keypair.random();
await friendbot(funder.publicKey());
const fundTx = await sendDirect(
  funder,
  Chain.invokeFunc(NETWORK.nativeToken, "transfer", [address(funder.publicKey()), address(wallet), i128(100n * XLM)]),
  [],
);
const fundSent = await chain.server.sendTransaction(fundTx);
await chain.waitForTransaction(fundSent.hash);
const funded = await chain.xlmBalance(wallet);
if (funded === 100n * XLM) ok(`balance ${formatXlm(funded)} XLM · ${tx(fundSent.hash)}`);
else bad(`balance is ${formatXlm(funded)} XLM, expected 100`);

step("Install the tip jar: two rules in one owner approval (limit 5 XLM per day, 30 days)");
const session = keypairSigner(Keypair.random(), OZ.ed25519Verifier);
const manifest = validateManifest({
  name: "Tip Jar",
  contracts: [TIP_JAR],
  skillUrl: "https://example.com/tip-jar/skill.md",
  limit: { token: NETWORK.nativeToken, amount: (5n * XLM).toString(), periodDays: 1 },
});
const plan = buildInstallPlan({
  manifest,
  wallet,
  agent: session.signer,
  latestLedger: await chain.latestLedger(),
  policies: { spendingLimit: OZ.spendingLimitPolicy, recipient: recipientPolicy },
  reserved: [OZ.webauthnVerifier, OZ.ed25519Verifier],
});
const installed = await ownerInvoke(wallet, "add_context_rules", addRulesArgs(plan.rules));
ok(`install tx ${tx(installed.hash)}`);

const findApp = async (): Promise<InstalledApp | undefined> =>
  installedApps(await readRules(chain, wallet)).find((candidate) => matchesManifest(candidate, manifest));
const tipJar = await findApp();
if (!tipJar?.payRule) throw new Error("The tip jar rules were not found on the account");
const appRuleId = tipJar.contractRules.get(TIP_JAR)!;
ok(`rules on the account: app rule ${appRuleId} (tip jar), pay rule ${tipJar.payRule.id} (XLM, limit + recipient policy)`);

/** The agent: signs with the session key, using only the rules of the installed app. */
const agentSign: EntrySigner = async (entry, contexts, expiration) => {
  const ruleIds = ruleIdsFor(tipJar, contexts);
  if (!ruleIds) throw new Error("No rule covers this action. The owner must approve it.");
  return signEntry(entry, { ruleIds, expiration, networkPassphrase: NETWORK.passphrase, signers: [session] });
};
/** The same key, forcing rule ids of its choice. This is what a hostile agent would try. */
const agentSignWith =
  (ruleIds: (count: number) => number[]): EntrySigner =>
  (entry, contexts, expiration) =>
    signEntry(entry, { ruleIds: ruleIds(contexts.length), expiration, networkPassphrase: NETWORK.passphrase, signers: [session] });

const tipArgs = (xlm: bigint) => [address(wallet), i128(xlm * XLM)];
const allowance = async () =>
  readAllowance(chain, OZ.spendingLimitPolicy, wallet, tipJar.payRule!.id, await chain.latestLedger());

step("The agent sends a 2 XLM tip with the session key (no owner signature)");
const tip = await chain.invoke(wallet, TIP_JAR, "tip", tipArgs(2n), agentSign);
ok(`tip tx ${tx(tip.hash)}`);
const afterTip = await allowance();
const jarTotal = await chain.read<bigint>(TIP_JAR, "tips_of", [address(wallet)]);
if (afterTip.spent === 2n * XLM && jarTotal === 2n * XLM) {
  ok(`tip jar received 2 XLM · allowance left ${formatXlm(afterTip.remaining)} of ${formatXlm(afterTip.limit)} XLM`);
} else bad(`unexpected state: spent ${afterTip.spent}, jar ${jarTotal}`);

step("The limit blocks the next tip (4 XLM would make 6 of 5)");
await expectRefused("4 XLM tip", 3221, () => chain.invoke(wallet, TIP_JAR, "tip", tipArgs(4n), agentSign));

step("A call to a contract that is not installed is refused");
await expectRefused("tip to another tip jar, using the tip jar's rules", 3002, () =>
  chain.invoke(wallet, otherTipJar, "tip", tipArgs(1n), agentSignWith(() => [appRuleId, tipJar.payRule!.id])),
);

step("The agent key can't send money anywhere else, and can't touch the account");
const stranger = Keypair.random().publicKey();
await expectRefused("direct transfer to a stranger", 9205, () =>
  chain.invoke(
    wallet,
    NETWORK.nativeToken,
    "transfer",
    [address(wallet), address(stranger), i128(1n * XLM)],
    agentSignWith(() => [tipJar.payRule!.id]),
  ),
);
await expectRefused("agent key removes its own limits", 3002, () =>
  chain.invoke(wallet, wallet, "remove_context_rules", [vec([u32(tipJar.payRule!.id)])], agentSignWith((n) => Array(n).fill(appRuleId))),
);
await expectRefused("agent key uses the owner rule", 3002, () =>
  chain.invoke(wallet, TIP_JAR, "tip", tipArgs(1n), agentSignWith((n) => Array(n).fill(OWNER_RULE_ID))),
);

step("Not even the owner can remove the owner rule");
await expectRefused("owner removes rule 0", 9100, () =>
  ownerInvoke(wallet, "remove_context_rule", [u32(OWNER_RULE_ID)]),
);

step("A refused payment, recorded on the ledger");
// 3 XLM of allowance is left. Two 2 XLM tips each fit alone, so both pass preflight.
// Sent together, the second one meets the limit inside the ledger and fails onchain.
const sources = [Keypair.random(), Keypair.random()];
await Promise.all(sources.map((source) => friendbot(source.publicKey())));
const racing = [];
for (const source of sources) {
  const sim = await chain.simulate(TIP_JAR, "tip", tipArgs(2n));
  const signed = await agentSign(sim.auth[0], authContexts(sim.auth[0]), sim.latestLedger + 60);
  racing.push(await sendDirect(source, sim.func, [signed]));
}
const sent = await Promise.all(racing.map((prepared) => chain.server.sendTransaction(prepared)));
const results = await Promise.all(sent.map((s) => chain.waitForTransaction(s.hash)));
const succeeded = results.filter((r) => r.status === rpc.Api.GetTransactionStatus.SUCCESS);
const failedOnchain = results.filter((r) => r.status === rpc.Api.GetTransactionStatus.FAILED);
if (succeeded.length === 1 && failedOnchain.length === 1) {
  ok(`accepted: ${tx(succeeded[0].txHash)}`);
  ok(`refused onchain: ${tx(failedOnchain[0].txHash)}`);
  const left = await allowance();
  ok(`allowance left ${formatXlm(left.remaining)} of ${formatXlm(left.limit)} XLM`);
} else {
  bad(`expected one accepted and one refused, got ${results.map((r) => r.status).join(", ")}`);
}

step("Uninstall: the owner removes both rules, and the agent key stops working");
const removed = await ownerInvoke(wallet, "remove_context_rules", removeRulesArgs(tipJar.ruleIds));
ok(`uninstall tx ${tx(removed.hash)}`);
await expectRefused("tip after uninstall", 3000, () => chain.invoke(wallet, TIP_JAR, "tip", tipArgs(1n), agentSign));
if (!(await findApp())) ok("no app rules are left on the account");
else bad("app rules are still on the account");

console.log(failures === 0 ? "\nE2E PASSED" : `\nE2E FAILED (${failures} problem${failures === 1 ? "" : "s"})`);
process.exit(failures === 0 ? 0 : 1);
