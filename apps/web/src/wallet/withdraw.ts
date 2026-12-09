/**
 * Sends XLM or KALE from the wallet (the C address) to the owner's own wallet app (its G address).
 * The owner approves it in their wallet app; the agent's key has no rule for this.
 *
 * A G account must trust an asset before it can hold it. KALE is a classic Stellar asset, so the
 * owner's account may need a KALE trustline first: the wallet checks, and if it is missing it asks
 * the wallet app to add it (a small classic transaction the G account pays for), then sends.
 */
import { address, i128 } from "@agent-wallet/core";
import { Asset, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { KALE_FARM, kaleAsset } from "../apps/kale";
import { NETWORK } from "../config";
import { walletConnection, walletSession } from "../wallets/connection";
import { chain } from "./services";
import { ownerSend } from "./store";

export type WithdrawToken = "XLM" | "KALE";

/** KALE's issuer on mainnet. */
const KALE_ISSUER = "GBDVX4VELCDSQ54KQJYTNHXAHFLBCA77ZY2USQBM4CSHTTV7DME7KALE";
/** Inclusion fee bid for the trustline transaction, in stroops (0.001 XLM). Mainnet surge pricing refuses less. */
const TRUSTLINE_FEE = "10000";

/** The owner's wallet address, or null when the owner is not a wallet app (a passkey, for example). */
export const ownerWallet = (): string | null => walletSession()?.address ?? null;

/** The tokens this network can send. KALE is on mainnet only. */
export const withdrawTokens = (): WithdrawToken[] => (KALE_FARM ? ["XLM", "KALE"] : ["XLM"]);

const tokenContract = async (token: WithdrawToken) => (token === "KALE" ? kaleAsset() : NETWORK.nativeToken);

/** Parses "12.5" into stroops (7 decimals). Null when it is not a positive amount. */
export function parseAmount(text: string): bigint | null {
  const clean = text.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,7})?$/.test(clean)) return null;
  const [whole, fraction = ""] = clean.split(".");
  const value = BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, "0"));
  return value > 0n ? value : null;
}

/** True when the owner's account can't hold the token yet (no trustline). XLM never needs one. */
export async function needsTrustline(token: WithdrawToken, owner: string): Promise<boolean> {
  if (token === "XLM") return false;
  try {
    await chain.read(await tokenContract(token), "balance", [address(owner)]);
    return false;
  } catch (err) {
    // The token contract answers "trustline missing" (#13) for an account that does not trust it.
    if (/#13\b|trustline/i.test(String(err))) return true;
    throw err;
  }
}

/** Asks the wallet app to add the KALE trustline to the owner's account, and waits for it. */
export async function addTrustline(owner: string): Promise<string> {
  const source = await chain.server.getAccount(owner);
  const draft = new TransactionBuilder(source, { fee: TRUSTLINE_FEE, networkPassphrase: NETWORK.passphrase })
    .addOperation(Operation.changeTrust({ asset: new Asset("KALE", KALE_ISSUER) }))
    .setTimeout(180)
    .build();
  const signed = await walletConnection.signTransaction(draft.toXDR());
  const sent = await chain.server.sendTransaction(TransactionBuilder.fromXDR(signed, NETWORK.passphrase));
  if (sent.status === "ERROR") throw new Error("The network refused the trustline. Check that your wallet has a little XLM.");
  const done = await chain.server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1000 });
  if (done.status !== "SUCCESS") throw new Error("Adding KALE to your wallet did not go through.");
  return sent.hash;
}

/** Sends `stroops` of the token from this wallet to the owner's account. The owner approves it. */
export async function sendToOwner(account: string, owner: string, token: WithdrawToken, stroops: bigint): Promise<string> {
  const contract = await tokenContract(token);
  const sim = await chain.simulate(contract, "transfer", [address(account), address(owner), i128(stroops)]);
  const result = await ownerSend(sim);
  return result.hash;
}

/** The wallet's balance of the token, in stroops. */
export async function tokenBalance(account: string, token: WithdrawToken): Promise<bigint> {
  if (token === "XLM") return chain.xlmBalance(account);
  return BigInt(await chain.read<bigint>(await tokenContract(token), "balance", [address(account)]).catch(() => 0n));
}
