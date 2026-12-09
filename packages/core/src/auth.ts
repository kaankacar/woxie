import { Address, buildAuthorizationEntryPreimage, hash, scValToNative, xdr } from "@stellar/stellar-sdk";
import { type ExternalSigner, address, bytes, delegatedSignerScVal, signerScVal, struct, u32, vec } from "./scval.js";

/** Anything that can sign a 32-byte auth digest for one `External` signer. */
export interface DigestSigner {
  readonly signer: ExternalSigner;
  sign(digest: Uint8Array): Promise<Uint8Array>;
}

/** One call the account is asked to authorize. `__check_auth` receives one per rule id. */
export interface AuthContext {
  contract: string;
  fn: string;
  args: xdr.ScVal[];
}

/** The address-bearing part of a credential, for every address credential type. */
export function addressCredentials(credentials: xdr.SorobanCredentials): xdr.SorobanAddressCredentials | null {
  switch (credentials.type) {
    case "sorobanCredentialsAddress":
      return credentials.address;
    case "sorobanCredentialsAddressV2":
      return credentials.addressV2;
    case "sorobanCredentialsAddressWithDelegates":
      return credentials.addressWithDelegates.addressCredentials;
    default:
      return null;
  }
}

/** The address an auth entry is for, or null for source-account credentials. */
export function entryAddress(entry: xdr.SorobanAuthorizationEntry): string | null {
  const credentials = addressCredentials(entry.credentials);
  return credentials ? Address.fromScAddress(credentials.address).toString() : null;
}

/**
 * The calls inside one auth entry, in the order `__check_auth` receives them:
 * the root call first, then each sub-call depth first.
 * The caller must supply one context rule id per item, in this order.
 */
export function authContexts(entry: xdr.SorobanAuthorizationEntry): AuthContext[] {
  const contexts: AuthContext[] = [];
  const walk = (invocation: xdr.SorobanAuthorizedInvocation) => {
    const fn = invocation.function;
    if (fn.type !== "sorobanAuthorizedFunctionTypeContractFn") {
      throw new Error("This wallet does not authorize contract deployments");
    }
    contexts.push({
      contract: Address.fromScAddress(fn.contractFn.contractAddress).toString(),
      fn: fn.contractFn.functionName.toString(),
      args: fn.contractFn.args,
    });
    for (const child of invocation.subInvocations) walk(child);
  };
  walk(entry.rootInvocation);
  return contexts;
}

/**
 * The digest every signer signs (OpenZeppelin stellar-accounts v0.8.0):
 * sha256(xdr(AuthDigestPreimage { account, signature_payload, context_rule_ids })).
 * It binds the rule ids, so a relayer can't swap in a weaker rule.
 */
export function authDigest(
  entry: xdr.SorobanAuthorizationEntry,
  ruleIds: number[],
  expiration: number,
  networkPassphrase: string,
): { digest: Uint8Array; preimage: xdr.ScVal; signaturePayload: Uint8Array } {
  const account = entryAddress(entry);
  if (!account) throw new Error("Auth entry has no address credentials");
  const signaturePayload = hash(buildAuthorizationEntryPreimage(entry, expiration, networkPassphrase).toXdr());
  const preimage = struct({
    account: address(account),
    context_rule_ids: vec(ruleIds.map(u32)),
    signature_payload: bytes(signaturePayload),
  });
  return { digest: hash(preimage.toXdr()), preimage, signaturePayload };
}

/** Returns the entry with a new expiration and signature. Entries are immutable. */
export function withCredentials(
  entry: xdr.SorobanAuthorizationEntry,
  expiration: number,
  signature: xdr.ScVal,
): xdr.SorobanAuthorizationEntry {
  const current = addressCredentials(entry.credentials);
  if (!current) throw new Error("Auth entry has no address credentials");
  const next = new xdr.SorobanAddressCredentials({
    address: current.address,
    nonce: current.nonce,
    signatureExpirationLedger: expiration,
    signature,
  });
  let credentials: xdr.SorobanCredentials;
  switch (entry.credentials.type) {
    case "sorobanCredentialsAddress":
      credentials = xdr.SorobanCredentials.sorobanCredentialsAddress(next);
      break;
    case "sorobanCredentialsAddressV2":
      credentials = xdr.SorobanCredentials.sorobanCredentialsAddressV2(next);
      break;
    default:
      throw new Error(`Unsupported credential type: ${entry.credentials.type}`);
  }
  return new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: entry.rootInvocation });
}

/**
 * Signs one auth entry for a smart account with local keys.
 * `ruleIds` holds one context rule id per call in the entry, in `authContexts` order.
 */
export async function signEntry(
  entry: xdr.SorobanAuthorizationEntry,
  options: { ruleIds: number[]; expiration: number; networkPassphrase: string; signers: DigestSigner[] },
): Promise<xdr.SorobanAuthorizationEntry> {
  const { ruleIds, expiration, networkPassphrase, signers } = options;
  const contexts = authContexts(entry);
  if (contexts.length !== ruleIds.length) {
    throw new Error(`Expected ${contexts.length} rule ids, got ${ruleIds.length}`);
  }
  if (signers.length === 0) throw new Error("At least one signer is required");

  const { digest } = authDigest(entry, ruleIds, expiration, networkPassphrase);
  const signed: { key: xdr.ScVal; val: xdr.ScVal; sort: Uint8Array }[] = [];
  for (const signer of signers) {
    const signature = await signer.sign(digest);
    // Ed25519 gives 64 bytes, ML-DSA-65 key and signature 5261. The verifier checks the format.
    if (signature.length === 0) throw new Error("A signer returned no signature");
    const key = signerScVal(signer.signer);
    signed.push({ key, val: bytes(signature), sort: key.toXdr() });
  }
  // Map keys must be in host order. All keys here are External signers, so XDR order matches.
  signed.sort((a, b) => {
    for (let i = 0; i < Math.min(a.sort.length, b.sort.length); i++) {
      if (a.sort[i] !== b.sort[i]) return a.sort[i] - b.sort[i];
    }
    return a.sort.length - b.sort.length;
  });

  const payload = struct({
    context_rule_ids: vec(ruleIds.map(u32)),
    signers: xdr.ScVal.scvMap(signed.map(({ key, val }) => new xdr.ScMapEntry({ key, val }))),
  });
  return withCredentials(entry, expiration, payload);
}

/** Reads a token amount from a `transfer(from, to, amount)` context. Null when it is not one. */
export function transferOf(context: AuthContext): { from: string; to: string; amount: bigint } | null {
  if (context.fn !== "transfer" || context.args.length < 3) return null;
  try {
    const [from, to, amount] = context.args.map((arg) => scValToNative(arg));
    if (typeof from !== "string" || typeof to !== "string" || typeof amount !== "bigint") return null;
    return { from, to, amount };
  } catch {
    return null;
  }
}

/**
 * Prepares an auth entry whose signer is a Stellar account (`Signer::Delegated`), for example
 * a G address held in Varial or LOBSTR. The account does not sign a digest. Instead the smart
 * account calls `require_auth_for_args(preimage)` on it, and that call must be authorized too.
 *
 * Returns the smart account's entry and the entry the delegate must authorize. Here the
 * delegate is the transaction source, so signing the transaction is its authorization.
 * Every Stellar wallet can sign a transaction; not every wallet can sign an auth entry alone.
 */
export function delegatedEntries(
  entry: xdr.SorobanAuthorizationEntry,
  options: {
    delegate: string;
    ruleIds: number[];
    expiration: number;
    networkPassphrase: string;
    /** More signers of the same rule, already signed over this entry's digest (post-quantum protection). */
    external?: { signer: ExternalSigner; sigData: Uint8Array }[];
  },
): { account: xdr.SorobanAuthorizationEntry; delegate: xdr.SorobanAuthorizationEntry } {
  const { delegate, ruleIds, expiration, networkPassphrase, external = [] } = options;
  const smartAccount = entryAddress(entry);
  if (!smartAccount) throw new Error("Auth entry has no address credentials");
  if (authContexts(entry).length !== ruleIds.length) throw new Error("One rule id is needed per call");

  const { preimage } = authDigest(entry, ruleIds, expiration, networkPassphrase);
  const payload = struct({
    context_rule_ids: vec(ruleIds.map(u32)),
    // A Delegated signer carries no signature bytes. Its proof is the nested authorization below.
    // Map keys must be in the host's order: "Delegated" sorts before "External".
    signers: xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: delegatedSignerScVal(delegate), val: bytes(new Uint8Array()) }),
      ...external.map(({ signer, sigData }) => new xdr.ScMapEntry({ key: signerScVal(signer), val: bytes(sigData) })),
    ]),
  });

  return {
    account: withCredentials(entry, expiration, payload),
    delegate: new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: address(smartAccount).address,
            functionName: "__check_auth",
            args: [preimage],
          }),
        ),
        subInvocations: [],
      }),
    }),
  };
}
