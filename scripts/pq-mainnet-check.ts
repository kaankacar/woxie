// Post-quantum protection on MAINNET, on the stock OpenZeppelin account, with the deployer account
// as the wallet app. It spends real XLM (owner transactions' fees, paid by the deployer). No funds
// go into the wallet: every step is a rule change, so nothing can be lost.
//
//   tsx --env-file-if-exists=../.env --env-file-if-exists=../.env.local pq-mainnet-check.ts --confirm-real-funds
import { app as api } from "@agent-wallet/api";
import {
  Chain,
  NETWORKS,
  OWNER_RULE_ID,
  SponsoredRelayer,
  WalletOwner,
  addOwnerPqArgs,
  authContexts,
  authDigest,
  delegatedEntries,
  deployment,
  entryAddress,
  keypairWallet,
  mlDsaKeyFromSeed,
  mlDsaSigData,
  newRecoveryCode,
  pqSigner,
  readPqStatus,
  recoveryEntrySigner,
  recoveryRuleArgs,
  recoverySeed,
  removeOwnerPqArgs,
  removeRecoveryArgs,
} from "@agent-wallet/core";
import { BASE_FEE, Keypair, Operation, TransactionBuilder, rpc, type xdr } from "@stellar/stellar-sdk";

if (!process.argv.includes("--confirm-real-funds")) {
  console.log("This spends real XLM from DEPLOYER_SECRET_MAINNET. Run with --confirm-real-funds.");
  process.exit(0);
}
const NET = NETWORKS.mainnet;
const dep = deployment("mainnet");
const verifier = dep.pqVerifier;
if (!verifier) throw new Error("No ML-DSA verifier on mainnet.");
const secret = process.env.DEPLOYER_SECRET_MAINNET;
if (!secret) throw new Error("DEPLOYER_SECRET_MAINNET is not in .env.");
const walletKey = Keypair.fromSecret(secret);

const relayer = new SponsoredRelayer("http://local/api/mainnet/relay", (url, init) => Promise.resolve(api.request(String(url), init as RequestInit)));
const chain = new Chain({ network: NET, rpcUrl: process.env.STELLAR_RPC_URL_MAINNET ?? NET.rpcUrl, feePayer: relayer });

let failures = 0;
const ok = (text: string) => console.log(`  ✓ ${text}`);
const bad = (text: string) => {
  failures += 1;
  console.log(`  ✗ ${text}`);
};
const step = (text: string) => console.log(`\n▸ ${text}`);
const random32 = () => crypto.getRandomValues(new Uint8Array(32));
const xlmOf = async () => {
  const account = await fetch(`https://horizon.stellar.org/accounts/${walletKey.publicKey()}`).then((r) => r.json());
  return Number((account.balances as { asset_type: string; balance: string }[]).find((b) => b.asset_type === "native")!.balance);
};

/** The account's verdict on an owner call signed by Varial alone, or with a given extra signature. Simulation only. */
async function verdict(account: string, sim: Awaited<ReturnType<Chain["simulate"]>>, external: (entry: xdr.SorobanAuthorizationEntry, ruleIds: number[], expiration: number) => { signer: ReturnType<typeof pqSigner>; sigData: Uint8Array }[]) {
  const expiration = (await chain.latestLedger()) + 100;
  const auth = sim.auth
    .filter((entry) => entryAddress(entry) === account)
    .flatMap((entry) => {
      const ruleIds = authContexts(entry).map(() => OWNER_RULE_ID);
      const pair = delegatedEntries(entry, { delegate: walletKey.publicKey(), ruleIds, expiration, networkPassphrase: NET.passphrase, external: external(entry, ruleIds, expiration) });
      return [pair.account, pair.delegate];
    });
  const draft = new TransactionBuilder(await chain.server.getAccount(walletKey.publicKey()), { fee: BASE_FEE, networkPassphrase: NET.passphrase })
    .addOperation(Operation.invokeHostFunction({ func: sim.func, auth }))
    .setTimeout(120)
    .build();
  const result = await chain.server.simulateTransaction(draft);
  return rpc.Api.isSimulationError(result) ? `refused (${result.error.split("\n")[0].slice(0, 80)})` : "accepted";
}

const before = await xlmOf();
try {
  step("The deployer's wallet account on mainnet (stock OpenZeppelin account)");
  const ownerKey = mlDsaKeyFromSeed(random32());
  const owner = new WalletOwner(chain, keypairWallet(walletKey, NET.passphrase), dep.accountWasmHash, undefined, { verifier, key: async () => ownerKey });
  const { account } = await owner.create();
  ok(`wallet ${account}`);
  const send = async (fn: string, args: xdr.ScVal[]) => owner.send(await chain.simulate(account, fn, args));

  step("Turn it on");
  const code = newRecoveryCode();
  const recoveryKey = mlDsaKeyFromSeed(recoverySeed(code, account));
  let status = await readPqStatus(chain, account, verifier);
  if (status.recovery) await send("remove_context_rule", removeRecoveryArgs(status.recovery.ruleId));
  await send("add_context_rule", recoveryRuleArgs(verifier, recoveryKey));
  const on = await send("add_signer", addOwnerPqArgs(verifier, ownerKey));
  status = await readPqStatus(chain, account, verifier);
  if (status.enabled && status.recovery) ok(`on: ${NET.explorerTx(on.hash)}`);
  else bad(`unexpected status ${JSON.stringify(status)}`);

  step("The account refuses Varial alone and a wrong ML-DSA key (simulations, free)");
  const probe = await chain.simulate(account, "remove_signer", removeOwnerPqArgs(status.owner!.signerId));
  const alone = await verdict(account, probe, () => []);
  if (alone.startsWith("refused")) ok(`Varial only: ${alone}`);
  else bad("Varial alone was accepted");
  const stranger = mlDsaKeyFromSeed(random32());
  const forged = await verdict(account, probe, (entry, ruleIds, expiration) => {
    const data = mlDsaSigData(stranger, authDigest(entry, ruleIds, expiration, NET.passphrase).digest);
    data.set(ownerKey.publicKey, 0);
    return [{ signer: pqSigner(verifier, ownerKey), sigData: data }];
  });
  if (forged.startsWith("refused")) ok(`wrong ML-DSA key: ${forged}`);
  else bad("a wrong ML-DSA key was accepted");
  const both = await verdict(account, probe, (entry, ruleIds, expiration) => [
    { signer: pqSigner(verifier, ownerKey), sigData: mlDsaSigData(ownerKey, authDigest(entry, ruleIds, expiration, NET.passphrase).digest) },
  ]);
  if (both === "accepted") ok("Varial and the right ML-DSA key: accepted");
  else bad(`both keys: ${both}`);

  step("Login still finds the protected wallet");
  const again = await new WalletOwner(chain, keypairWallet(walletKey, NET.passphrase), dep.accountWasmHash, undefined, { verifier }).create();
  if (again.account === account) ok("the ownership check accepts it");
  else bad(`login found ${again.account}`);

  step("The owner turns it off with both keys (a real transaction)");
  const off = await send("remove_signer", removeOwnerPqArgs(status.owner!.signerId));
  status = await readPqStatus(chain, account, verifier);
  if (!status.enabled) ok(`off: ${NET.explorerTx(off.hash)}`);
  else bad("still on");

  step("On again, then the recovery code alone takes it off");
  await send("add_signer", addOwnerPqArgs(verifier, ownerKey));
  status = await readPqStatus(chain, account, verifier);
  const recoverySigner = recoveryEntrySigner(chain, status.recovery!.ruleId, verifier, mlDsaKeyFromSeed(recoverySeed(code, account)));
  const recovered = await chain.authorizeAndRelay(await chain.simulate(account, "remove_signer", removeOwnerPqArgs(status.owner!.signerId)), account, recoverySigner);
  status = await readPqStatus(chain, account, verifier);
  if (!status.enabled) ok(`recovery code removed it: ${NET.explorerTx(recovered.hash)}`);
  else bad("recovery did not remove it");

  step("Clean up: the recovery rule");
  await send("remove_context_rule", removeRecoveryArgs(status.recovery!.ruleId));
  status = await readPqStatus(chain, account, verifier);
  if (!status.enabled && !status.recovery) ok("the wallet is back to its first state");
  else bad(`left over ${JSON.stringify(status)}`);
} catch (err) {
  bad(`stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
}
const after = await xlmOf();
console.log(`\nSpent ${(before - after).toFixed(7)} XLM (deployer now holds ${after}).`);
console.log(failures === 0 ? "PQ MAINNET CHECK PASSED" : `PQ MAINNET CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
