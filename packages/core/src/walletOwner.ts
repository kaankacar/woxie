import { BASE_FEE, Operation, StrKey, TransactionBuilder, hash, rpc } from "@stellar/stellar-sdk";
import { readRule } from "./account.js";
import { authContexts, authDigest, delegatedEntries, entryAddress } from "./auth.js";
import type { Chain, Simulation } from "./chain.js";
import { type OwnerStore, MemoryOwnerStore, deployAccount, predictAddress } from "./ed25519Owner.js";
import { ChainError, toChainError } from "./errors.js";
import { LEDGERS_PER_DAY, OWNER_RULE_ID } from "./network.js";
import type { OwnerSigner } from "./owner.js";
import { checkOwnership } from "./ownership.js";
import { type MlDsaKey, mlDsaSigData } from "./pq.js";
import type { RelayResult } from "./relayer.js";
import { delegatedSignerScVal } from "./scval.js";

/** A Stellar wallet the user already has: Varial, LOBSTR, or any wallet that signs transactions. */
export interface WalletConnection {
  /** Connects if needed and returns the wallet's account (a G address). */
  address(): Promise<string>;
  /** Asks the wallet to sign a transaction. Returns the signed envelope, base64. */
  signTransaction(envelopeXdr: string): Promise<string>;
  /** Ends the connection. */
  disconnect(): Promise<void>;
}

/** Post-quantum protection: the verifier, and where the owner's ML-DSA key comes from (a passkey). */
export interface WalletPq {
  verifier: string | null;
  /** Returns the owner's ML-DSA key for this account. `keyData` is the hash the account holds. */
  key?: (account: string, keyData: Uint8Array) => Promise<MlDsaKey>;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** How many addresses to try when the first one is taken by an account that is not the user's. */
const MAX_SLOTS = 4;
/** The user has this long to approve in their wallet. */
const APPROVAL_SECONDS = 300;
const APPROVAL_LEDGERS = Math.ceil((APPROVAL_SECONDS / 86_400) * LEDGERS_PER_DAY) + 12;

/**
 * Owner signer backed by a Stellar account in the user's own wallet.
 * The smart account's owner rule holds `Signer::Delegated(G)`. Connecting the wallet is the
 * login: the account address follows from the G address, and it is deployed on first use
 * without any approval. Owner actions are one transaction to approve in the wallet.
 */
export class WalletOwner implements OwnerSigner {
  readonly kind = "wallet" as const;
  private account: string | null = null;

  constructor(
    private readonly chain: Chain,
    private readonly wallet: WalletConnection,
    private readonly accountWasmHash: string,
    private readonly store: OwnerStore = new MemoryOwnerStore(),
    private readonly pq: WalletPq = { verifier: null },
  ) {}

  private slot(owner: string, index: number): { salt: Uint8Array; address: string } {
    const salt = hash(new TextEncoder().encode(`agent-wallet:delegated:${owner}:${index}`));
    return { salt, address: predictAddress(salt, this.chain.networkPassphrase) };
  }

  /**
   * Finds the user's account, or the first free address to deploy it at.
   * A G address is public, so someone else may have deployed at its address first.
   * Such an account is never used: the check requires our code and this owner only.
   */
  private async locate(owner: string): Promise<{ account: string; salt: Uint8Array; exists: boolean }> {
    for (let index = 0; index < MAX_SLOTS; index++) {
      const { salt, address } = this.slot(owner, index);
      const check = await checkOwnership(this.chain, address, { accountWasmHash: this.accountWasmHash, delegate: owner, pqVerifier: this.pq.verifier });
      if (check === "owned") return { account: address, salt, exists: true };
      if (check === "missing") return { account: address, salt, exists: false };
    }
    throw new Error("No usable account address was found for this wallet.");
  }

  async create(): Promise<{ account: string; hash?: string }> {
    const owner = await this.wallet.address();
    if (!StrKey.isValidEd25519PublicKey(owner)) throw new Error("The wallet did not return a Stellar account.");
    const located = await this.locate(owner);
    let deployHash: string | undefined;
    if (!located.exists) {
      const relayed = await deployAccount(this.chain, {
        accountWasmHash: this.accountWasmHash,
        salt: located.salt,
        ownerSigner: delegatedSignerScVal(owner),
      });
      deployHash = relayed.hash;
    }
    this.account = located.account;
    await this.store.save(located.account);
    return { account: located.account, hash: deployHash };
  }

  async restore(): Promise<{ account: string } | null> {
    this.account = await this.store.load();
    return this.account ? { account: this.account } : null;
  }

  /** Connects the wallet and opens its account if one exists. It does not deploy. */
  async recover(): Promise<{ account: string } | null> {
    const owner = await this.wallet.address();
    const located = await this.locate(owner);
    if (!located.exists) return null;
    this.account = located.account;
    await this.store.save(located.account);
    return { account: located.account };
  }

  /**
   * Sends one owner-approved call. The wallet's account is the transaction source, so its
   * signature on the transaction is also the owner's authorization. The relayer wraps the
   * transaction in a fee bump when it can. Otherwise the wallet's account pays the network fee.
   */
  async send(sim: Simulation): Promise<RelayResult> {
    const account = this.account ?? (await this.store.load());
    if (!account) throw new Error("No wallet account is open.");
    const owner = await this.wallet.address();

    const check = await checkOwnership(this.chain, account, { accountWasmHash: this.accountWasmHash, delegate: owner, pqVerifier: this.pq.verifier });
    if (check !== "owned") {
      throw new ChainError("The connected wallet does not own this account. Switch to the right account in your wallet.", "authorize");
    }

    // Post-quantum protection: the owner rule also holds an ML-DSA key, and every signer must sign.
    const ownerRule = this.pq.verifier ? await readRule(this.chain, account, OWNER_RULE_ID) : null;
    const pqSigner = ownerRule?.signers.find((signer) => signer.verifier === this.pq.verifier) ?? null;
    let pqKey: MlDsaKey | null = null;
    if (pqSigner) {
      if (!this.pq.key) throw new ChainError("This wallet has post-quantum protection. Its passkey must sign too.", "authorize");
      pqKey = await this.pq.key(account, pqSigner.key);
      if (!sameBytes(pqKey.keyData, pqSigner.key)) {
        throw new ChainError("This passkey is not the one that protects this wallet. Use the passkey you set it up with.", "authorize");
      }
    }

    const entries = sim.auth.filter((entry) => entryAddress(entry) === account);
    if (entries.length !== sim.auth.length) {
      throw toChainError("authorize", "This action needs a signature the wallet can't give.");
    }
    const expiration = sim.latestLedger + APPROVAL_LEDGERS;
    const auth = entries.flatMap((entry) => {
      const ruleIds = authContexts(entry).map(() => OWNER_RULE_ID);
      const external =
        pqSigner && pqKey
          ? [{ signer: pqSigner, sigData: mlDsaSigData(pqKey, authDigest(entry, ruleIds, expiration, this.chain.networkPassphrase).digest) }]
          : [];
      const pair = delegatedEntries(entry, {
        delegate: owner,
        ruleIds,
        expiration,
        networkPassphrase: this.chain.networkPassphrase,
        external,
      });
      return [pair.account, pair.delegate];
    });

    const source = await this.chain.server.getAccount(owner).catch(() => {
      throw new ChainError("The wallet's account does not exist on this network yet. Fund it first.", "authorize");
    });
    const draft = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: this.chain.networkPassphrase })
      .addOperation(Operation.invokeHostFunction({ func: sim.func, auth }))
      .setTimeout(APPROVAL_SECONDS)
      .build();

    // Enforcing simulation: the account's rules run before the user is asked to approve.
    let enforced: rpc.Api.SimulateTransactionResponse;
    try {
      enforced = await this.chain.server.simulateTransaction(draft);
    } catch (err) {
      throw toChainError("authorize", err);
    }
    if (rpc.Api.isSimulationError(enforced)) throw toChainError("authorize", enforced.error, enforced.events);
    const prepared = rpc.assembleTransaction(draft, enforced).build();

    const signed = await this.wallet.signTransaction(prepared.toXdr());

    try {
      return await this.chain.relaySigned(signed);
    } catch (err) {
      // No sponsor for this transaction. It is complete and signed, so it can go straight to the network.
      if (err instanceof ChainError && err.code !== undefined) throw err;
      const sent = await this.chain.server.sendTransaction(TransactionBuilder.fromXdr(signed, this.chain.networkPassphrase));
      if (sent.status === "ERROR") throw toChainError("relay", "The network refused the transaction.");
      const result = await this.chain.waitForTransaction(sent.hash);
      if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw toChainError("relay", "The transaction did not go through.");
      return { hash: sent.hash, via: "wallet" };
    }
  }

  async forget(): Promise<void> {
    this.account = null;
    await this.store.clear();
    await this.wallet.disconnect().catch(() => undefined);
  }
}
