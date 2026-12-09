import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";

/** An OpenZeppelin `Signer::External(verifier, key)`. */
export interface ExternalSigner {
  verifier: string;
  key: Uint8Array;
}

/** An OpenZeppelin `ContextRuleType`. Only the variants this wallet creates. */
export type ContextType = { kind: "default" } | { kind: "callContract"; contract: string };

/** One rule to add. Mirrors the account contract's `RuleInput`. */
export interface RuleInput {
  contextType: ContextType;
  /** At most 20 bytes. */
  name: string;
  /** Ledger sequence after which the rule stops working. Null means no expiry. */
  validUntil: number | null;
  signers: ExternalSigner[];
  /** Policy contract address to its install parameters. At most 5. */
  policies: Map<string, xdr.ScVal>;
}

export const symbol = (value: string) => xdr.ScVal.scvSymbol(value);
export const address = (value: string) => xdr.ScVal.scvAddress(Address.fromString(value).toScAddress());
export const u32 = (value: number) => xdr.ScVal.scvU32(value);
export const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });
export const bytes = (value: Uint8Array) => xdr.ScVal.scvBytes(value);
export const vec = (items: xdr.ScVal[]) => xdr.ScVal.scvVec(items);
export const string = (value: string) => xdr.ScVal.scvString(value);

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/**
 * A Soroban struct: a map with symbol keys in sorted order.
 * The host rejects maps whose keys are not sorted.
 */
export function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  const encoder = new TextEncoder();
  const entries = Object.entries(fields).sort(([a], [b]) => compareBytes(encoder.encode(a), encoder.encode(b)));
  return xdr.ScVal.scvMap(entries.map(([key, val]) => new xdr.ScMapEntry({ key: symbol(key), val })));
}

/** A `Map<Address, Val>` with keys in host order. All keys must be contract addresses. */
export function addressMap(entries: Map<string, xdr.ScVal>): xdr.ScVal {
  const sorted = [...entries.entries()]
    .map(([key, val]) => ({ key, val, raw: Address.fromString(key).toBuffer() }))
    .sort((a, b) => compareBytes(a.raw, b.raw));
  return xdr.ScVal.scvMap(sorted.map(({ key, val }) => new xdr.ScMapEntry({ key: address(key), val })));
}

export function signerScVal(signer: ExternalSigner): xdr.ScVal {
  return vec([symbol("External"), address(signer.verifier), bytes(signer.key)]);
}

/** An OpenZeppelin `Signer::Delegated(address)`: the account authorizes through that address. */
export function delegatedSignerScVal(account: string): xdr.ScVal {
  return vec([symbol("Delegated"), address(account)]);
}

export function contextTypeScVal(type: ContextType): xdr.ScVal {
  return type.kind === "default"
    ? vec([symbol("Default")])
    : vec([symbol("CallContract"), address(type.contract)]);
}

export function ruleInputScVal(rule: RuleInput): xdr.ScVal {
  return struct({
    context_type: contextTypeScVal(rule.contextType),
    name: string(rule.name),
    policies: addressMap(rule.policies),
    signers: vec(rule.signers.map(signerScVal)),
    valid_until: rule.validUntil === null ? xdr.ScVal.scvVoid() : u32(rule.validUntil),
  });
}

/** Install parameters of the OpenZeppelin spending-limit policy. */
export function spendingLimitParams(limit: bigint, periodLedgers: number): xdr.ScVal {
  return struct({ period_ledgers: u32(periodLedgers), spending_limit: i128(limit) });
}

/** Install parameters of our stake policy: most token units burned per window. */
export function stakeParams(limit: bigint, periodLedgers: number): xdr.ScVal {
  return struct({ limit: i128(limit), period_ledgers: u32(periodLedgers) });
}

/** Install parameters of our recipient policy. */
export function recipientParams(recipients: string[]): xdr.ScVal {
  return struct({ recipients: vec(recipients.map(address)) });
}

/** Hex of a value's XDR. For tests and logs. */
export const hexOf = (value: xdr.ScVal): string => value.toXdr("hex");
