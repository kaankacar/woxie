// Proves our signing code matches smart-account-kit byte for byte.
// The kit is the reference client for OpenZeppelin stellar-accounts v0.8.0.
import { Address, Keypair, xdr } from "@stellar/stellar-sdk";
import { Ed25519Signer, computeEntryAuthDigest, signAuthEntryWithSigners } from "smart-account-kit";
import { describe, expect, it } from "vitest";
import { NETWORK, OZ, authContexts, authDigest, i128, keypairSigner, signEntry } from "../src/index.js";

const WALLET = "CAEMU43ZSY5BBUCBAQDCFOB36D7Z2XRDPVM2DB5NB4YDNRPE47C2U2BI";
const TIP_JAR = "CDTKLT3ULA43QZMPBSBQKKZEO6GKCV7XFZL7JHVFSX3W4RF5U5RKRPYF";

const scAddress = (value: string) => Address.fromString(value).toScAddress();
const addressVal = (value: string) => xdr.ScVal.scvAddress(scAddress(value));

function call(contract: string, fn: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []) {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: scAddress(contract), functionName: fn, args }),
    ),
    subInvocations: subs,
  });
}

/** tip_jar.tip(wallet, 5 XLM), which calls token.transfer(wallet, tip_jar, 5 XLM). */
function tipEntry(version: "v1" | "v2"): xdr.SorobanAuthorizationEntry {
  const amount = i128(50_000_000n);
  const credentials = new xdr.SorobanAddressCredentials({
    address: scAddress(WALLET),
    nonce: 8_812_345_678_901n,
    signatureExpirationLedger: 0,
    signature: xdr.ScVal.scvVoid(),
  });
  return new xdr.SorobanAuthorizationEntry({
    credentials:
      version === "v1"
        ? xdr.SorobanCredentials.sorobanCredentialsAddress(credentials)
        : xdr.SorobanCredentials.sorobanCredentialsAddressV2(credentials),
    rootInvocation: call(TIP_JAR, "tip", [addressVal(WALLET), amount], [
      call(NETWORK.nativeToken, "transfer", [addressVal(WALLET), addressVal(TIP_JAR), amount]),
    ]),
  });
}

describe("auth entry signing", () => {
  const keypair = Keypair.random();
  const ruleIds = [3, 4];
  const expiration = 6_012_000;

  for (const version of ["v1", "v2"] as const) {
    it(`computes the kit's digest for ${version} credentials`, () => {
      const entry = tipEntry(version);
      const ours = authDigest(entry, ruleIds, expiration, NETWORK.passphrase);
      const kit = computeEntryAuthDigest(NETWORK.passphrase, entry, expiration, ruleIds, "preimage-v1");
      expect(Buffer.from(ours.digest).toString("hex")).toBe(kit.authDigest.toString("hex"));
      expect(Buffer.from(ours.signaturePayload).toString("hex")).toBe(kit.signaturePayload.toString("hex"));
    });

    it(`produces the kit's signed entry for ${version} credentials`, async () => {
      const entry = tipEntry(version);
      const ours = await signEntry(entry, {
        ruleIds,
        expiration,
        networkPassphrase: NETWORK.passphrase,
        signers: [keypairSigner(keypair, OZ.ed25519Verifier)],
      });
      const kit = await signAuthEntryWithSigners(entry, [new Ed25519Signer(keypair, OZ.ed25519Verifier)], {
        networkPassphrase: NETWORK.passphrase,
        authDigestScheme: "preimage-v1",
        contextRuleIds: ruleIds,
        expiration,
      });
      expect(ours.toXdr("base64")).toBe(kit.toXdr("base64"));
    });
  }

  it("lists calls in the order __check_auth receives them", () => {
    const contexts = authContexts(tipEntry("v2"));
    expect(contexts.map((c) => `${c.contract}.${c.fn}`)).toEqual([`${TIP_JAR}.tip`, `${NETWORK.nativeToken}.transfer`]);
  });

  it("refuses a rule id list of the wrong length", async () => {
    await expect(
      signEntry(tipEntry("v2"), {
        ruleIds: [3],
        expiration,
        networkPassphrase: NETWORK.passphrase,
        signers: [keypairSigner(keypair, OZ.ed25519Verifier)],
      }),
    ).rejects.toThrow(/rule ids/);
  });
});
