import "../polyfills";
import { type Chain, type OwnerSigner, type RelayResult, type Simulation, sendWithEntrySigner } from "@agent-wallet/core";
import { xdr } from "@stellar/stellar-sdk";
import { IndexedDBStorage, SmartAccountKit } from "smart-account-kit";
import { APP_NAME, NETWORK, OZ } from "../config";
import { scoped } from "../network";

/**
 * Owner signer backed by a passkey, through smart-account-kit.
 * No other file imports the kit's passkey code.
 */
export class PasskeyOwner implements OwnerSigner {
  readonly kind = "passkey" as const;
  private readonly kit: SmartAccountKit;
  private account: string | null = null;

  constructor(
    private readonly chain: Chain,
    accountWasmHash: string,
    relayerUrl: string,
  ) {
    this.kit = new SmartAccountKit({
      rpcUrl: NETWORK.rpcUrl,
      networkPassphrase: NETWORK.passphrase,
      accountWasmHash,
      // Our account wrapper keeps the v0.8.0 auth digest of the OpenZeppelin account it is built on.
      authDigestSchemes: { [accountWasmHash]: "preimage-v1" },
      webauthnVerifierAddress: OZ.webauthnVerifier,
      ed25519VerifierAddress: OZ.ed25519Verifier,
      // One database per network: the same passkey app never mixes testnet and mainnet wallets.
      storage: new IndexedDBStorage(scoped("smart-account-kit")),
      rpName: APP_NAME,
      relayerUrl,
    });
  }

  async create(): Promise<{ account: string; hash?: string }> {
    // The name shows up in the device's passkey manager. It holds no personal data.
    const date = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    const label = `${NETWORK.id === "mainnet" ? "Mainnet wallet" : "Wallet"} ${date}`;
    const result = await this.kit.createWallet(APP_NAME, label, { autoSubmit: true });
    const submitted = result.submitResult;
    if (!submitted) throw new Error("The wallet was not deployed.");
    if (!submitted.success) throw submitted.error;
    this.account = result.contractId;
    return { account: result.contractId, hash: submitted.hash };
  }

  async restore(): Promise<{ account: string } | null> {
    const session = await this.kit.connectWallet();
    this.account = session?.contractId ?? null;
    return session ? { account: session.contractId } : null;
  }

  async recover(): Promise<{ account: string } | null> {
    const session = await this.kit.connectWallet({ fresh: true });
    this.account = session?.contractId ?? null;
    return session ? { account: session.contractId } : null;
  }

  send(sim: Simulation): Promise<RelayResult> {
    if (!this.account) throw new Error("No wallet is open.");
    return sendWithEntrySigner(this.chain, this.account, sim, (entry, ruleIds, expiration) =>
      this.signAuthEntry(entry, ruleIds, expiration),
    );
  }

  async signAuthEntry(
    entry: xdr.SorobanAuthorizationEntry,
    ruleIds: number[],
    expiration: number,
  ): Promise<xdr.SorobanAuthorizationEntry> {
    // Base64 in and out, so the kit's copy of the SDK never has to share objects with ours.
    const signed = await this.kit.signAuthEntry(entry.toXdr("base64"), { contextRuleIds: ruleIds, expiration });
    return xdr.SorobanAuthorizationEntry.fromXdr(signed, "base64");
  }

  async forget(): Promise<void> {
    this.account = null;
    await this.kit.disconnect();
  }
}
