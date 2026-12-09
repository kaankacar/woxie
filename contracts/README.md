# Agent Wallet contracts

Rust contracts for the Agent Wallet prototype on Stellar testnet.
They use `soroban-sdk` 28.0.0 and OpenZeppelin `stellar-accounts` 0.8.0.

## Contracts

| Crate | What it does |
|---|---|
| `agent-account` | The user's smart account. A thin wrapper on the OpenZeppelin smart account. It adds batch rule calls and an onchain guard for the owner rule. |
| `recipient-policy` | A policy for a token rule. It only lets `transfer` calls from the account go to an allowed list of addresses. |
| `tip-jar` | The test app. `tip(from, amount)` pulls tokens from `from` into the jar. The wallet does not list it. |
| `tests` | Integration tests. They sign real authorization entries with Ed25519 keys. |

### How an app install maps to rules

One owner approval calls `add_context_rules` with two rules. Both carry the
agent session key and an expiry.

| Rule | Type | Policies | Effect |
|---|---|---|---|
| App rule | `CallContract(app)` | none | The session key can call the app contract. |
| Token rule | `CallContract(token)` | OpenZeppelin spending limit, `recipient-policy` | The session key can `transfer` the token, up to the limit, only into the app. |

A tip creates two auth contexts: `tip` on the jar and the nested `transfer` on
the token. The client sends one rule id for each context, in that order.

### `agent-account`

Same constructor and same functions as the OpenZeppelin example account
(`multisig-account-example`, v0.8.0). Two functions are added:

```rust
fn add_context_rules(rules: Vec<RuleInput>) -> Vec<u32>;
fn remove_context_rules(ids: Vec<u32>);

struct RuleInput {
    context_type: ContextRuleType,   // must be CallContract(other contract)
    name: String,                    // at most 20 bytes
    policies: Map<Address, Val>,     // policy address -> install params
    signers: Vec<Signer>,
    valid_until: Option<u32>,        // last valid ledger sequence
}
```

Rules of the batch calls:

- Both need the account's own authorization (the owner rule).
- A batch has 1 to 8 items.
- `add_context_rules` accepts only `CallContract` rules that do not target the account. A rule added this way can't authorize account management.
- `remove_context_rules` refuses rule 0. A refused batch removes nothing.

Owner rule guard (rule 0, created by the constructor):

- `remove_context_rule(0)` fails.
- `update_context_rule_valid_until(0, Some(_))` fails. `None` is allowed.
- `remove_signer(0, _)` fails when rule 0 has one signer.

Not guarded: `add_policy` on rule 0, `upgrade`, and the stock single
`add_context_rule`. These need the owner's signature.

A rule without a policy needs a signature from every signer of the rule. If
you add a second signer to rule 0, both must sign from then on.

### `recipient-policy`

```rust
struct RecipientParams { recipients: Vec<Address> }   // 1 to 10, no duplicates

fn install(install_params: RecipientParams, context_rule: ContextRule, smart_account: Address);
fn enforce(context: Context, authenticated_signers: Vec<Signer>, context_rule: ContextRule, smart_account: Address);
fn uninstall(context_rule: ContextRule, smart_account: Address);
fn get_recipients(context_rule_id: u32, smart_account: Address) -> Vec<Address>;
```

`enforce` passes only when the call is `transfer`, `args[0]` is the smart
account, and `args[1]` is an address in the list. State is keyed by
`(smart_account, context_rule_id)`.

### `tip-jar`

```rust
fn __constructor(admin: Address, token: Address);
fn tip(from: Address, amount: i128);
fn withdraw(to: Address, amount: i128);   // admin only
fn total() -> i128;
fn tips_of(addr: Address) -> i128;
fn token() -> Address;
fn admin() -> Address;
```

## Error codes

| Code | Contract | Name | Meaning |
|---|---|---|---|
| 9100 | agent-account | `OwnerRuleProtected` | The call tries to remove rule 0 or to give it an expiry. |
| 9101 | agent-account | `OwnerRuleLastSigner` | The call tries to remove the last signer of rule 0. |
| 9102 | agent-account | `RuleTypeNotAllowed` | A batch rule is not a `CallContract` rule. |
| 9103 | agent-account | `RuleTargetsAccount` | A batch rule targets the account itself. |
| 9104 | agent-account | `InvalidBatchSize` | The batch is empty or has more than 8 items. |
| 9200 | recipient-policy | `NotInstalled` | No state for this account and rule. |
| 9201 | recipient-policy | `AlreadyInstalled` | State exists for this account and rule. |
| 9202 | recipient-policy | `InvalidRecipients` | The list is empty, has more than 10 items, or has a duplicate. |
| 9203 | recipient-policy | `OnlyCallContractAllowed` | The rule is not a `CallContract` rule. |
| 9204 | recipient-policy | `NotAllowed` | The call is not a `transfer` from the smart account. |
| 9205 | recipient-policy | `RecipientNotAllowed` | The recipient is not in the list. |
| 9300 | tip-jar | `InvalidAmount` | The amount is zero or negative. |

OpenZeppelin codes that the app will see most often:

| Code | Name | When |
|---|---|---|
| 3000 | `ContextRuleNotFound` | The rule id does not exist (for example after uninstall). |
| 3002 | `UnvalidatedContext` | The rule is expired, does not match the called contract, or a signer is missing. |
| 3014 | `ContextRuleIdsLengthMismatch` | The number of rule ids differs from the number of auth contexts. |
| 3221 | `SpendingLimitExceeded` | The transfer is above the remaining allowance. |
| 3223 | `NotAllowed` (spending limit) | The call on the token rule is not `transfer`. |

A transaction whose account check fails ends with `Error(Auth, InvalidAction)`.
The code above is in the diagnostic event "failed account authentication with
error".

## Test

```sh
cargo test                # all crates, contracts run as native Rust
./build.sh                # optimized wasm, prints hashes
CONTRACT_WASM_DIR=$PWD/target/wasm32v1-none/release cargo test   # same tests against the built wasm
```

The integration tests are in `tests/tests/app_permissions.rs`. They do not
mock authorization. Each call carries a hand-built `SorobanAuthorizationEntry`
with a real Ed25519 signature over the v0.8.0 auth digest. The Ed25519
verifier and the spending-limit policy are the wasm files that run on testnet
(`tests/fixtures/README.md`).

## Build

Needs Rust with the `wasm32v1-none` target and the Stellar CLI 30.x at
`../.tools/stellar`.

```sh
./build.sh
```

Output: `target/wasm32v1-none/release/{agent_account,recipient_policy,tip_jar}.wasm`.
