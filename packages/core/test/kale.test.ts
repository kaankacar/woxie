import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  type AppManifest,
  InstallError,
  NETWORKS,
  OZ,
  buildInstallPlan,
  farmerTail,
  installedApps,
  ruleIdsFor,
  leadingZeros,
  searchWork,
  workHash,
  workInput,
} from "../src/index.js";

describe("KALE proof of work", () => {
  it("counts leading zero hex digits like the farm", () => {
    expect(leadingZeros(Uint8Array.from([0xff, 0]))).toBe(0);
    expect(leadingZeros(Uint8Array.from([0x0f, 0]))).toBe(1);
    expect(leadingZeros(Uint8Array.from([0x00, 0x1f]))).toBe(2);
    expect(leadingZeros(Uint8Array.from([0x00, 0x0f]))).toBe(3);
    expect(leadingZeros(Uint8Array.from([0x00, 0x00, 0x80]))).toBe(4);
  });

  it("hashes index, nonce, entropy, and the farmer's contract id", () => {
    const contract = StrKey.encodeContract(new Uint8Array(32).fill(7));
    const tail = farmerTail(contract);
    expect([...tail]).toEqual(new Array(32).fill(7));

    const account = Keypair.random();
    expect([...farmerTail(account.publicKey())]).toEqual([...account.rawPublicKey()]);

    const input = workInput(0x01020304, new Uint8Array(32).fill(9), tail);
    expect([...input.slice(0, 4)]).toEqual([1, 2, 3, 4]);
    expect([...input.slice(4, 12)]).toEqual(new Array(8).fill(0));
    expect(input[12]).toBe(9);
    expect(input[44]).toBe(7);
  });

  it("returns a result that matches its own nonce", () => {
    const input = workInput(5, new Uint8Array(32).fill(1), new Uint8Array(32).fill(2));
    const { best, tried } = searchWork(input, 1000n, 50);
    expect(tried).toBeGreaterThan(0);
    expect([...workHash(input, best.nonce)]).toEqual([...best.hash]);
    expect(leadingZeros(best.hash)).toBe(best.zeros);
  });
});

describe("free apps", () => {
  const agent = { verifier: OZ.ed25519Verifier, key: new Uint8Array(32).fill(3) };
  const wallet = StrKey.encodeContract(new Uint8Array(32).fill(4));
  const app = StrKey.encodeContract(new Uint8Array(32).fill(5));
  const manifest = (amount: string): AppManifest => ({
    id: "ab".repeat(32),
    name: "Farm",
    contracts: [app],
    skillUrl: "https://example.com/skill.md",
    limit: { token: NETWORKS.testnet.nativeToken, amount, periodDays: 1 },
    verified: true,
    createdAt: "2026-12-02T00:00:00.000Z",
  });

  it("gets one rule per contract and no token rule", () => {
    const plan = buildInstallPlan({
      manifest: manifest("0"),
      wallet,
      agent,
      latestLedger: 100,
      policies: { spendingLimit: OZ.spendingLimitPolicy, recipient: null },
      reserved: [],
    });
    expect(plan.rules).toHaveLength(1);
    expect(plan.rules[0].contextType).toEqual({ kind: "callContract", contract: app });
    expect(plan.rules[0].policies.size).toBe(0);
  });

  it("can't take payments where no recipient policy exists", () => {
    expect(() =>
      buildInstallPlan({
        manifest: manifest("10000000"),
        wallet,
        agent,
        latestLedger: 100,
        policies: { spendingLimit: OZ.spendingLimitPolicy, recipient: null },
        reserved: [],
      }),
    ).toThrow(InstallError);
  });
});

describe("stake rules", () => {
  const farm = StrKey.encodeContract(new Uint8Array(32).fill(6));
  const kale = StrKey.encodeContract(new Uint8Array(32).fill(7));
  const app = {
    idPrefix: "abcabcabcabc",
    contractRules: new Map([[farm, 4]]),
    payRule: null,
    stakeRule: { id: 5, token: kale },
    validUntil: null,
    agentKeys: [],
    ruleIds: [4, 5],
  };
  const context = (contract: string, fn: string) => ({ contract, fn, args: [] });

  it("covers a staked plant with the farm rule and the stake rule", () => {
    expect(ruleIdsFor(app, [context(farm, "plant"), context(kale, "burn")])).toEqual([4, 5]);
  });

  it("covers nothing else on the token through the stake rule", () => {
    // The wallet picks the rule. The stake policy itself refuses a transfer under it.
    expect(ruleIdsFor({ ...app, stakeRule: null }, [context(kale, "transfer")])).toBeNull();
  });

  it("finds the stake rule by its name", () => {
    const rules = [
      { id: 4, contextType: { kind: "callContract" as const, contract: farm }, name: "app:abcabcabcabc", signers: [], delegates: [], policies: [], validUntil: null },
      { id: 5, contextType: { kind: "callContract" as const, contract: kale }, name: "stk:abcabcabcabc", signers: [], delegates: [], policies: [], validUntil: null },
    ];
    expect(installedApps(rules)[0].stakeRule).toEqual({ id: 5, token: kale });
  });
});
