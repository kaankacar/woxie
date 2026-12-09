---
name: kale-farm
description: Farm KALE on Stellar. No stake needed and no cost.
---

# KALE Farm

KALE is a Stellar token that only farming creates (github.com/kalepail/KALE-sc). A new block opens about every 5 minutes. When a block closes, its reward is shared by every farmer who planted and worked in it.

A round has three steps:

1. `plant`: join the current block. The wallet stakes nothing.
2. `work`: the work step. The wallet does it on this device and sends it before the block closes.
3. `harvest`: after the block closes, claim the KALE.

## Functions the agent can call

### plant

Starts a round in the current block.

| Argument | Type    | Meaning                                      |
|----------|---------|----------------------------------------------|
| `farmer` | Address | The wallet address.                          |
| `amount` | i128    | The stake, in stroops of KALE. `"0"` unless the user asks to stake. |

After the plant, the wallet does the work step and the harvest on its own. A [wallet] message gives the block index and the timing.

### harvest

Claims the KALE of a closed block. The wallet also does this on its own. Call it only when the user asks to harvest now.

| Argument | Type    | Meaning                                         |
|----------|---------|-------------------------------------------------|
| `farmer` | Address | The wallet address.                             |
| `index`  | u32     | The block index from the [wallet] message.      |

Returns the reward in stroops of KALE (1 KALE = 10000000 stroops).

## Farming on its own

The wallet has a `kale_farming` tool for this. Do not plant in a loop yourself.

- `phone`: Autofarm. A round in every block while the app is open on this phone.
- `cloud`: the cloud tractor. It keeps farming every 15 minutes, even when the phone is locked. The first time, the user approves it once in their wallet. It can only use KALE Farm.
- `off`: stops both.
- `status`: what is running and what was harvested.

## Notes

- One round per block. A second plant in the same block is refused (error 8).
- A stake burns KALE at plant and comes back with the reward at harvest, if the work step lands in time. Stake only when the user asks. The user allows staking once in the KALE Farm card, with a daily limit. Without that, or above the limit, the account blocks the plant; tell the user.
- Never stake more KALE than the wallet holds (see the balance line).
- Do not call `work`. The wallet sends it with the right hash.
- The wallet balance line shows how much KALE the user has. The farm has no balance function.
- Rewards are small. They depend on how many others farm the same block, how long the work step waits, and how much work the device did.
