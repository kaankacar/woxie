import { type Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import type { DigestSigner } from "./auth.js";
import type { WalletConnection } from "./walletOwner.js";

/** A `DigestSigner` backed by a Stellar keypair in memory. For scripts and tests. */
export function keypairSigner(keypair: Keypair, verifier: string): DigestSigner {
  return {
    signer: { verifier, key: keypair.rawPublicKey() },
    sign: async (digest) => keypair.sign(digest),
  };
}

/** A `WalletConnection` backed by a keypair in memory. Stands in for Varial or LOBSTR in scripts and tests. */
export function keypairWallet(keypair: Keypair, networkPassphrase: string): WalletConnection {
  return {
    address: async () => keypair.publicKey(),
    signTransaction: async (envelopeXdr) => {
      const transaction = TransactionBuilder.fromXdr(envelopeXdr, networkPassphrase);
      transaction.sign(keypair);
      return transaction.toXdr();
    },
    disconnect: async () => undefined,
  };
}
