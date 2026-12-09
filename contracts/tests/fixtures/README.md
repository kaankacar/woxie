# Test fixtures

## Wasm files from testnet

The tests run these two files as real contracts. Both were fetched from
testnet on 2026-11-30 with the project-local Stellar CLI.

| File | Testnet contract | sha256 (wasm hash) | Source |
|---|---|---|---|
| `ed25519_verifier.wasm` | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` | `60e8798db610bdaf3370d39ebda56ee1dc2c15ce1c3a9e28b528bfa24a06b477` | OpenZeppelin `multisig-ed25519-verifier-example` |
| `spending_limit_policy.wasm` | `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5` | `9bc17db0a804d6c82231a268c43bac1413650ea92cac0022e0d0a3b66ddc8189` | OpenZeppelin `multisig-spending-limit-policy-example`, stellar-accounts v0.8.0 |

Fetch them again:

```sh
../.tools/stellar contract fetch --id <contract> \
  --rpc-url https://soroban-testnet.stellar.org \
  --network-passphrase "Test SDF Network ; September 2015" \
  --out-file tests/fixtures/<file>
shasum -a 256 tests/fixtures/<file>
```

## `encoding_vectors.json`

Golden XDR encodings (hex) of the values that a JS client builds by hand:
`RuleInput`, policy install parameters, `AuthDigestPreimage`, the auth digest,
and `AuthPayload`. The inputs are in the same file. The test
`encoding_vectors_match_the_fixture` fails when an encoding changes.
