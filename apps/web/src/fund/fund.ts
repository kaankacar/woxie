import { Chain, address, i128 } from "@agent-wallet/core";
import { BASE_FEE, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { NETWORK } from "../config";
import { chain } from "../wallet/services";
import { walletConnection } from "../wallets/connection";

/**
 * Has the connected wallet sign one token transfer from its G account to this wallet's C address.
 * A classic Payment can't target a C address, so this is a transfer on the XLM asset contract.
 */
export async function sendFunds(from: string, to: string, stroops: bigint): Promise<{ hash: string }> {
  const source = await chain.server.getAccount(from);
  const draft = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK.passphrase })
    .addOperation(
      Operation.invokeHostFunction({
        func: Chain.invokeFunc(NETWORK.nativeToken, "transfer", [address(from), address(to), i128(stroops)]),
        auth: [],
      }),
    )
    .setTimeout(300)
    .build();
  const prepared = await chain.server.prepareTransaction(draft);
  const signed = await walletConnection.signTransaction(prepared.toXdr());
  const sent = await chain.server.sendTransaction(TransactionBuilder.fromXdr(signed, NETWORK.passphrase));
  if (sent.status === "ERROR") throw new Error("The network refused the transfer.");
  const result = await chain.waitForTransaction(sent.hash);
  if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error("The transfer did not go through.");
  return { hash: sent.hash };
}
