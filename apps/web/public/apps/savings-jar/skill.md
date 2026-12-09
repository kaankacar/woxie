---
name: savings-jar
description: Set XLM aside in a jar and take it back later.
---

# Savings Jar

A sample app. The wallet can put XLM into a jar and take its own savings back at any time.

## Functions the agent can call

### deposit

Moves XLM from the wallet into its savings.

| Argument | Type    | Meaning                                              |
|----------|---------|------------------------------------------------------|
| `owner`  | Address | The wallet address that saves.                       |
| `amount` | i128    | The amount in stroops. 1 XLM = 10,000,000 stroops.   |

Returns the wallet's savings after the deposit, in stroops.

### withdraw

Moves XLM from the wallet's savings back to the wallet. It can only pay the wallet that saved it.

| Argument | Type    | Meaning                                              |
|----------|---------|------------------------------------------------------|
| `owner`  | Address | The wallet address that saved.                       |
| `amount` | i128    | The amount in stroops.                               |

Returns the savings that are left, in stroops.

## Read-only functions

- `balance_of(owner)`: what the wallet has saved, in stroops.
- `total()`: what all wallets have saved, in stroops.

## Notes

- Use `balance_of` to answer "how much have I saved".
- A deposit counts against this app's spending limit. A withdrawal does not.
