import { bytesToHex } from "@noble/hashes/utils.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { describe, expect, it } from "vitest";
import {
  ML_DSA_PUBLIC_KEY_LEN,
  ML_DSA_SIGNATURE_LEN,
  isRecoveryCode,
  mlDsaKeyFromSeed,
  mlDsaSigData,
  newRecoveryCode,
  ownerSeedFromPrf,
  recoverySeed,
} from "../src/pq.js";

describe("post-quantum keys", () => {
  it("makes the same key as the Rust ml-dsa crate the contract tests use", () => {
    // contracts/ml-dsa-verifier: print_client_vector, seed [7; 32].
    const key = mlDsaKeyFromSeed(new Uint8Array(32).fill(7));
    expect(bytesToHex(key.keyData)).toBe("d3a1e51ecf491b79ca7691bd269271f8d8e8d94313a6abcc6c8ae8bc34b5f9aa");
    expect(key.publicKey.length).toBe(ML_DSA_PUBLIC_KEY_LEN);
  });

  it("signs a digest the way the verifier reads it", () => {
    const key = mlDsaKeyFromSeed(new Uint8Array(32).fill(1));
    const digest = new Uint8Array(32).fill(9);
    const data = mlDsaSigData(key, digest);
    expect(data.length).toBe(ML_DSA_PUBLIC_KEY_LEN + ML_DSA_SIGNATURE_LEN);
    expect(data.slice(0, ML_DSA_PUBLIC_KEY_LEN)).toEqual(key.publicKey);
    expect(ml_dsa65.verify(data.slice(ML_DSA_PUBLIC_KEY_LEN), digest, key.publicKey)).toBe(true);
  });

  it("binds derived keys to the account", () => {
    const prf = new Uint8Array(32).fill(3);
    const a = ownerSeedFromPrf(prf, "CA");
    expect(ownerSeedFromPrf(prf, "CA")).toEqual(a);
    expect(ownerSeedFromPrf(prf, "CB")).not.toEqual(a);
  });

  it("makes and checks 24-word recovery codes", () => {
    const code = newRecoveryCode();
    expect(code.split(" ")).toHaveLength(24);
    expect(isRecoveryCode(code)).toBe(true);
    expect(isRecoveryCode(` ${code.toUpperCase()}  `)).toBe(true);
    expect(isRecoveryCode(code.split(" ").slice(0, 12).join(" "))).toBe(false);
    expect(recoverySeed(code, "CA")).toEqual(recoverySeed(code.toUpperCase(), "CA"));
    expect(recoverySeed(code, "CA")).not.toEqual(recoverySeed(code, "CB"));
  });
});
