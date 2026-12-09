// Checks the JS encoders against vectors produced by the Rust contracts' own types.
// If these match, the account and policies decode what the client sends.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  type RuleInput,
  addRulesArgs,
  address,
  bytes,
  hexOf,
  recipientParams,
  removeRulesArgs,
  ruleInputScVal,
  signerScVal,
  spendingLimitParams,
  struct,
  u32,
  vec,
} from "../src/index.js";

const vectors = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../../contracts/tests/fixtures/encoding_vectors.json"), "utf8"),
) as Record<string, string | number | number[]>;

const hex = (name: string) => String(vectors[name]);
const fromHex = (value: string) => Uint8Array.from(value.match(/.{2}/g)!.map((b) => parseInt(b, 16)));
const sessionKey = fromHex(hex("session_public_key_hex"));
const agent = { verifier: hex("verifier"), key: sessionKey };

/** The rule name the Rust side used, read back from its own vector. */
const nameIn = (vector: string) => String(scValToNative(xdr.ScVal.fromXdr(hex(vector), "hex")).name);

const appRule = (): RuleInput => ({
  contextType: { kind: "callContract", contract: hex("app") },
  name: nameIn("app_rule_input_scval_xdr_hex"),
  validUntil: Number(vectors.valid_until),
  signers: [agent],
  policies: new Map(),
});

const tokenRule = (): RuleInput => ({
  contextType: { kind: "callContract", contract: hex("token") },
  name: nameIn("token_rule_input_scval_xdr_hex"),
  validUntil: Number(vectors.valid_until),
  signers: [agent],
  policies: new Map([
    [hex("spending_limit_policy"), spendingLimitParams(BigInt(vectors.spending_limit as number), Number(vectors.period_ledgers))],
    [hex("recipient_policy"), recipientParams([hex("app")])],
  ]),
});

describe("ScVal encoders match the Rust contract types", () => {
  it("signer", () => expect(hexOf(signerScVal(agent))).toBe(hex("signer_scval_xdr_hex")));

  it("spending-limit install params", () =>
    expect(hexOf(spendingLimitParams(BigInt(vectors.spending_limit as number), Number(vectors.period_ledgers)))).toBe(
      hex("spending_limit_params_scval_xdr_hex"),
    ));

  it("recipient policy install params", () =>
    expect(hexOf(recipientParams([hex("app")]))).toBe(hex("recipient_params_scval_xdr_hex")));

  it("app rule input", () => expect(hexOf(ruleInputScVal(appRule()))).toBe(hex("app_rule_input_scval_xdr_hex")));

  it("token rule input, with both policies in map order", () =>
    expect(hexOf(ruleInputScVal(tokenRule()))).toBe(hex("token_rule_input_scval_xdr_hex")));

  it("add_context_rules argument", () =>
    expect(hexOf(addRulesArgs([appRule(), tokenRule()])[0])).toBe(hex("add_context_rules_arg_scval_xdr_hex")));

  it("remove_context_rules argument", () => {
    const ids = scValToNative(xdr.ScVal.fromXdr(hex("remove_context_rules_arg_scval_xdr_hex"), "hex")) as number[];
    expect(hexOf(removeRulesArgs(ids)[0])).toBe(hex("remove_context_rules_arg_scval_xdr_hex"));
  });

  it("auth digest preimage and auth payload", () => {
    const raw = vectors.context_rule_ids;
    const ruleIds = (typeof raw === "string" ? JSON.parse(raw) : raw) as number[];
    const preimage = struct({
      account: address(hex("account")),
      context_rule_ids: vec(ruleIds.map(u32)),
      signature_payload: bytes(fromHex(hex("signature_payload_hex"))),
    });
    expect(hexOf(preimage)).toBe(hex("auth_digest_preimage_scval_xdr_hex"));

    const keypair = Keypair.fromRawEd25519Seed(fromHex(hex("session_secret_seed_hex")));
    expect(hexOf(bytes(keypair.rawPublicKey()))).toBe(hexOf(bytes(sessionKey)));
    const signature = keypair.sign(fromHex(hex("auth_digest_hex")));
    const payload = struct({
      context_rule_ids: vec(ruleIds.map(u32)),
      signers: xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: signerScVal(agent), val: bytes(signature) })]),
    });
    expect(hexOf(payload)).toBe(hex("auth_payload_scval_xdr_hex"));
  });
});
