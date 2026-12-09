// Post-quantum protection on testnet, end to end, with the account's own checks:
// a wallet-app owner turns it on, Varial alone is then refused, a wrong ML-DSA key is refused,
// both signatures pass, login still finds the wallet, the recovery code alone turns it off,
// and the owner (with both keys) turns it off.
//
//   pnpm --filter @agent-wallet/scripts exec tsx --env-file-if-exists=../.env --env-file-if-exists=../.env.local pq-check.ts
import { app as api } from "@agent-wallet/api";
import {
  Chain,
  NETWORK,
  OWNER_RULE_ID,
  SponsoredRelayer,
  WalletOwner,
  addOwnerPqArgs,
  address,
  authContexts,
  authDigest,
  delegatedEntries,
  deployment,
  entryAddress,
  i128,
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
import { BASE_FEE, Keypair, Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";

const dep = deployment("testnet");
const verifier = dep.pqVerifier;
if (!verifier) throw new Error("No ML-DSA verifier on testnet. Run deploy-pq.ts testnet.");

const relayer = new SponsoredRelayer("http://local/api/testnet/relay", (url, init) => Promise.resolve(api.request(String(url), init as RequestInit)));
const chain = new Chain({ feePayer: relayer });

let failures = 0;
const ok = (text: string) => console.log(`  ✓ ${text}`);
const bad = (text: string) => {
  failures += 1;
  console.log(`  ✗ ${text}`);
};
const step = (text: string) => console.log(`\n▸ ${text}`);
const friendbot = (to: string) => fetch(`${NETWORK.friendbotUrl}?addr=${to}`).then((r) => r.text());
const random32 = () => crypto.getRandomValues(new Uint8Array(32));

/** Sends one owner call the way an attacker with only the Varial key would, and returns the account's verdict. */
async function varialOnly(account: string, walletKey: Keypair, func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[], external: (entry: xdr.SorobanAuthorizationEntry, ruleIds: number[], expiration: number) => { signer: ReturnType<typeof pqSigner>; sigData: Uint8Array }[]) {
  const latest = await chain.latestLedger();
  const expiration = latest + 100;
  const signed = auth.flatMap((entry) => {
    const ruleIds = authContexts(entry).map(() => OWNER_RULE_ID);
    const pair = delegatedEntries(entry, {
      delegate: walletKey.publicKey(),
      ruleIds,
      expiration,
      networkPassphrase: NETWORK.passphrase,
      external: external(entry, ruleIds, expiration),
    });
    return [pair.account, pair.delegate];
  });
  const draft = new TransactionBuilder(await chain.server.getAccount(walletKey.publicKey()), { fee: BASE_FEE, networkPassphrase: NETWORK.passphrase })
    .addOperation(Operation.invokeHostFunction({ func, auth: signed }))
    .setTimeout(120)
    .build();
  const sim = await chain.server.simulateTransaction(draft);
  return rpc.Api.isSimulationError(sim) ? `refused (${sim.error.split("\n")[0].slice(0, 90)})` : "accepted";
}

try {
  step("A wallet whose owner is a wallet app (a G account, as with Varial)");
  const walletKey = Keypair.random();
  await friendbot(walletKey.publicKey());
  // The passkey's ML-DSA key: in the app it comes from the passkey's PRF output. Here a random seed plays it.
  const ownerKey = mlDsaKeyFromSeed(random32());
  const owner = new WalletOwner(chain, keypairWallet(walletKey, NETWORK.passphrase), dep.accountWasmHash, undefined, {
    verifier,
    key: async () => ownerKey,
  });
  const { account } = await owner.create();
  await friendbot(account);
  ok(`wallet ${account}`);
  const send = async (contract: string, fn: string, args: xdr.ScVal[]) => owner.send(await chain.simulate(contract, fn, args));

  step("Turn post-quantum protection on (two owner calls: the recovery rule, then the second owner signer)");
  const code = newRecoveryCode();
  const recoveryKey = mlDsaKeyFromSeed(recoverySeed(code, account));
  await send(account, "add_context_rule", recoveryRuleArgs(verifier, recoveryKey));
  ok("recovery rule added (24-word code)");
  const added = await send(account, "add_signer", addOwnerPqArgs(verifier, ownerKey));
  ok(`owner rule now needs Varial and the ML-DSA key: ${NETWORK.explorerTx(added.hash)}`);
  let status = await readPqStatus(chain, account, verifier);
  if (status.enabled && status.recovery) ok(`status: on, owner signer #${status.owner!.signerId}, recovery rule #${status.recovery.ruleId}`);
  else bad(`unexpected status ${JSON.stringify(status)}`);

  step("Varial alone is refused by the account");
  const transfer = await chain.simulate(NETWORK.nativeToken, "transfer", [address(account), address(walletKey.publicKey()), i128(10_000_000n)]);
  const entries = transfer.auth.filter((entry) => entryAddress(entry) === account);
  const alone = await varialOnly(account, walletKey, transfer.func, entries, () => []);
  if (alone.startsWith("refused")) ok(`Varial only: ${alone}`);
  else bad("Varial alone was accepted");

  step("A signature from another ML-DSA key is refused");
  const stranger = mlDsaKeyFromSeed(random32());
  const forged = await varialOnly(account, walletKey, transfer.func, entries, (entry, ruleIds, expiration) => [
    {
      signer: pqSigner(verifier, ownerKey),
      // The right public key, a signature from someone else.
      sigData: (() => {
        const data = mlDsaSigData(stranger, authDigest(entry, ruleIds, expiration, NETWORK.passphrase).digest);
        data.set(ownerKey.publicKey, 0);
        return data;
      })(),
    },
  ]);
  if (forged.startsWith("refused")) ok(`wrong ML-DSA key: ${forged}`);
  else bad("a signature from another ML-DSA key was accepted");

  step("Varial and the ML-DSA key together pass");
  const paid = await send(NETWORK.nativeToken, "transfer", [address(account), address(walletKey.publicKey()), i128(10_000_000n)]);
  ok(`1 XLM sent to the owner with both signatures: ${NETWORK.explorerTx(paid.hash)}`);

  step("Login still finds the protected wallet");
  const again = new WalletOwner(chain, keypairWallet(walletKey, NETWORK.passphrase), dep.accountWasmHash, undefined, { verifier });
  const found = await again.create();
  if (found.account === account) ok("the ownership check accepts the protected owner rule");
  else bad(`login found another account: ${found.account}`);

  step("The recovery code alone turns the protection off (a lost passkey)");
  const removeSim = await chain.simulate(account, "remove_signer", removeOwnerPqArgs(status.owner!.signerId));
  const recovered = await chain.authorizeAndRelay(removeSim, account, recoveryEntrySigner(chain, status.recovery!.ruleId, verifier, mlDsaKeyFromSeed(recoverySeed(code, account))));
  status = await readPqStatus(chain, account, verifier);
  if (!status.enabled && status.recovery) ok(`owner rule is Varial only again: ${NETWORK.explorerTx(recovered.hash)}`);
  else bad(`unexpected status after recovery ${JSON.stringify(status)}`);

  step("On again with a new passkey key, then off by the owner with both keys");
  const newKey = mlDsaKeyFromSeed(random32());
  const owner2 = new WalletOwner(chain, keypairWallet(walletKey, NETWORK.passphrase), dep.accountWasmHash, undefined, { verifier, key: async () => newKey });
  await owner2.create();
  await owner2.send(await chain.simulate(account, "add_signer", addOwnerPqArgs(verifier, newKey)));
  status = await readPqStatus(chain, account, verifier);
  await owner2.send(await chain.simulate(account, "remove_signer", removeOwnerPqArgs(status.owner!.signerId)));
  await owner2.send(await chain.simulate(account, "remove_context_rule", removeRecoveryArgs(status.recovery!.ruleId)));
  status = await readPqStatus(chain, account, verifier);
  if (!status.enabled && !status.recovery) ok("protection off, recovery rule removed");
  else bad(`unexpected status after turning off ${JSON.stringify(status)}`);
} catch (err) {
  bad(`stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
}

console.log(failures === 0 ? "\nPQ CHECK PASSED" : `\nPQ CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
