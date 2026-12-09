import { Address, Keypair, Operation, StrKey, authorizeEntry, hash, xdr } from "@stellar/stellar-sdk";
import { type DigestSigner, signEntry } from "./auth.js";
import type { Chain, Simulation } from "./chain.js";
import { toChainError } from "./errors.js";
import { AUTH_VALID_LEDGERS, SHARED_DEPLOYER_SEED } from "./network.js";
import { type OwnerSigner, sendWithEntrySigner } from "./owner.js";
import { checkOwnership } from "./ownership.js";
import type { RelayResult } from "./relayer.js";
import { addressMap, signerScVal, vec } from "./scval.js";

/** Where an owner keeps the address of its wallet between sessions. */
export interface OwnerStore {
  load(): Promise<string | null>;
  save(account: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryOwnerStore implements OwnerStore {
  private account: string | null = null;
  async load() {
    return this.account;
  }
  async save(account: string) {
    this.account = account;
  }
  async clear() {
    this.account = null;
  }
}

/** The shared, public deployer: it only salts addresses and signs the deploy auth entry. */
export const sharedDeployer = () => Keypair.fromRawEd25519Seed(hash(SHARED_DEPLOYER_SEED));

/** The address the shared deployer gives a wallet for one salt. Known before deployment. */
export function predictAddress(salt: Uint8Array, networkPassphrase: string): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(networkPassphrase),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(sharedDeployer().publicKey()).toScAddress(),
          salt,
        }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXdr()));
}

/** The address a wallet gets for an Ed25519 owner key. */
export const predictAccount = (ownerKey: Uint8Array, networkPassphrase: string) =>
  predictAddress(hash(ownerKey), networkPassphrase);

/**
 * Deploys one account through the relayer. Only the shared deployer signs, so the
 * user approves nothing and pays nothing. `ownerSigner` becomes the single signer of rule 0.
 */
export async function deployAccount(
  chain: Chain,
  options: { accountWasmHash: string; salt: Uint8Array; ownerSigner: xdr.ScVal },
): Promise<RelayResult> {
  const deployer = sharedDeployer();
  const operation = Operation.createCustomContract({
    address: Address.fromString(deployer.publicKey()),
    wasmHash: Uint8Array.from(options.accountWasmHash.match(/.{2}/g)!.map((byte) => parseInt(byte, 16))),
    salt: options.salt,
    // Constructor (signers, policies): one owner signer on the Default rule, no policy.
    constructorArgs: [vec([options.ownerSigner]), addressMap(new Map())],
  });
  if (operation.body.type !== "invokeHostFunction") throw new Error("Unexpected deploy operation");
  const func = operation.body.invokeHostFunctionOp.hostFunction;

  const sim = await chain.simulateFunc(func);
  if (sim.auth.length !== 1) throw toChainError("simulate", "Unexpected auth for wallet deployment");
  const signed = await authorizeEntry(sim.auth[0], deployer, sim.latestLedger + AUTH_VALID_LEDGERS, chain.networkPassphrase);
  return chain.relayRaw(func, [signed]);
}

/**
 * Owner signer backed by an Ed25519 key instead of a passkey.
 * It is the fallback if passkeys prove unreliable, and it lets scripts run headless.
 * The key itself lives behind `DigestSigner`, so it can be a non-extractable device key.
 */
export class Ed25519Owner implements OwnerSigner {
  readonly kind = "device-key" as const;

  constructor(
    private readonly chain: Chain,
    private readonly key: DigestSigner,
    private readonly accountWasmHash: string,
    private readonly store: OwnerStore = new MemoryOwnerStore(),
  ) {}

  get account(): string {
    return predictAccount(this.key.signer.key, this.chain.networkPassphrase);
  }

  async create(): Promise<{ account: string; hash?: string }> {
    const relayed = await deployAccount(this.chain, {
      accountWasmHash: this.accountWasmHash,
      salt: hash(this.key.signer.key),
      ownerSigner: signerScVal(this.key.signer),
    });
    await this.store.save(this.account);
    return { account: this.account, hash: relayed.hash };
  }

  async restore(): Promise<{ account: string } | null> {
    const account = await this.store.load();
    return account ? { account } : null;
  }

  /** The address follows from the key. Recovery checks that the account there is really this key's. */
  async recover(): Promise<{ account: string } | null> {
    const check = await checkOwnership(this.chain, this.account, {
      accountWasmHash: this.accountWasmHash,
      external: this.key.signer,
    });
    if (check !== "owned") return null;
    await this.store.save(this.account);
    return { account: this.account };
  }

  signAuthEntry(entry: xdr.SorobanAuthorizationEntry, ruleIds: number[], expiration: number) {
    return signEntry(entry, {
      ruleIds,
      expiration,
      networkPassphrase: this.chain.networkPassphrase,
      signers: [this.key],
    });
  }

  send(sim: Simulation): Promise<RelayResult> {
    return sendWithEntrySigner(this.chain, this.account, sim, (entry, ruleIds, expiration) =>
      this.signAuthEntry(entry, ruleIds, expiration),
    );
  }

  async forget(): Promise<void> {
    await this.store.clear();
  }
}
