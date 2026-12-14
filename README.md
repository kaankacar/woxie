# Woxie

An experimental agentic smart wallet on top of Varial. Every account is an OpenZeppelin smart account (a C address), and every transaction is gas free: the fees are sponsored.
The built-in agent can act only inside apps the user installs, and only within limits that the account contract enforces.

The prototype proves one claim: an agent can hold real spending power safely, because the limit lives in the account contract and not in the agent's judgment.

Live: https://woxie.vercel.app (testnet and mainnet)

The login is the user's own Varial wallet. The app follows the network that wallet is on.
Not audited: keep amounts small.

## Build your own

Woxie is a demo of what you can build on top of Varial. The hosted copy runs on Vercel's free plan, so it has that plan's limits: the whole app shares a small CPU budget, and KaleFail Tractor farms about once an hour (see KALE Farm).

If you're a developer, build your own app:

- Fork Woxie and run it on your own hosting, with your own keys and limits (see Run it and `.env.example`). The code is 0BSD.
- Take only the parts you need. `packages/core` has the auth signing, the install plans and the KALE work step.
- On Testnet, publish your own contract as a Woxie app with the Publish form: a contract and a `skill.md` (see Apps).

## Run it

Needs Node 22 or later and pnpm. Rust is needed only to change the contracts.

```sh
pnpm install
pnpm setup:env      # writes .env: Channels testnet key and fallback fee payers
pnpm setup:env --mainnet   # adds a Channels mainnet key
pnpm dev            # web on http://localhost:5173, API on http://localhost:8787
```

The agent needs a model. Add these to `.env` (any OpenAI-compatible endpoint):

```
LLM_BASE_URL=...
LLM_API_KEY=...
LLM_MODEL=...
```

Phone wallets connect through WalletConnect. The Reown project id is in `apps/web/src/config.ts`; `VITE_WALLETCONNECT_PROJECT_ID` overrides it.

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Runs the web app and the API. |
| `pnpm test` | Unit tests of the shared core, then the contract tests (`cargo test`). |
| `pnpm e2e:testnet` | Full flow on testnet through the relayer: create, fund, install, tip, blocked tip, uninstall. |
| `pnpm kale:mainnet` | One KALE round on mainnet with a new wallet: install, plant, work, harvest. Spends no XLM. `ROUNDS=2` farms two blocks and harvests both with one KaleFail Tractor call. |
| `pnpm check:app` | Drives the real app in headless Chrome. Needs `pnpm dev`. |
| `pnpm check:apps` | Tries every testnet app through the agent in headless Chrome. Needs `pnpm dev`. |
| `pnpm --filter @agent-wallet/scripts exec tsx kale-app-check.ts` | KALE Farm through the real UI on mainnet: one-tap round, agent round, automatic harvest. Needs `pnpm dev`. |
| `pnpm check:tractor` | KaleFail Tractor on mainnet: enroll, owner approval, one run farms, a later run harvests, signed stop, and a stop after the owner removes the rule. `TRACTOR_URL=https://woxie.vercel.app` drives the real Vercel schedule. `STOP_ONLY=1` skips the farming. |
| `pnpm check:tractor-ui` | KaleFail Tractor in headless Chrome on mainnet: turn it on, then turn it off from a device whose agent key the wallet doesn't trust (the Home Screen app on iPhone). |
| `pnpm check:notify` | Notifications in headless Chrome: the agent sets a price alert, the card turns notifications on, a test push, "Check now" fires price, balance and gold alerts, a reminder fires on time, turn off. `APP_URL=https://woxie.vercel.app OWNER=passkey` runs it on the hosted build, where the queue must send the reminder and fire a price alert with no "Check now". |
| `pnpm check:report` | The morning KALE report and the icon badge in headless Chrome: the report of a mainnet wallet that farms with KaleFail Tractor arrives while Woxie is closed, the badge counts it, a second check sends nothing, and opening Woxie clears the badge. Reads only. |
| `pnpm check:launch` | The phone touches in headless Chrome: the launch animation from the Home Screen (and not in a browser, on the first start, or with Reduce Motion), a tap skips it, Share address, and a login and WalletConnect modal with Varial only. |
| `pnpm --filter @agent-wallet/scripts launch:assets` | Draws the app icons, the iPhone launch images and the launch blocks of `index.html` from `apps/web/src/launch/voxels.ts`. Run it after a change there. |
| `pnpm check:stake` | KALE staking on mainnet: earn KALE, allow staking, over-limit and transfer refused by the account, a staked round returns the stake. |
| `pnpm --filter @agent-wallet/scripts exec tsx agent-check.ts` | The agent across every testnet app, in Turkish and English: series, edits, blocks, refusals. Needs `pnpm dev`. |
| `pnpm --filter @agent-wallet/scripts exec tsx network-check.ts` | Login follows the wallet's network, both ways. Needs `pnpm dev`. |
| `pnpm deploy:testnet` | Builds and deploys the contracts, then writes `deployment/testnet.json`. |
| `pnpm deploy:vercel` | Builds here and uploads the output to Vercel (production). |

## Networks

The app reads the network from the wallet at login. The network pill on the home screen (and Settings) switches it by hand, for a wallet that changed network after login:

- Varial extension: the network Varial is set to.
- WalletConnect (Varial on a phone): Varial answers with the network it is on.

Each network has its own account, keys, apps, and backend routes (`/api/testnet/...`, `/api/mainnet/...`).
`?network=mainnet` forces a network for development.

| | Testnet | Mainnet |
|---|---|---|
| Account contract | our wrapper (`contracts/agent-account`) | the stock OpenZeppelin v0.8.0 account, already on mainnet (wasm `c514d35e…`) |
| Apps | Savings Jar, Ye Olde Guestbook, Daily Streak | KALE Farm |
| Fees | Channels, then Friendbot-funded fee payers | Channels, then the deployer account (`FALLBACK_FEE_PAYERS_MAINNET`) |
| Publishing apps | open | closed |
| Stake policy | `CDH5AAJX…VLSU` | `CCARRDBC…NZJR` |

Mainnet fees: hosted Channels has a global rate limit shared by all its mainnet users, not a quota per key. A token bucket in front of the service (OpenZeppelin/relayer-channels-infra, `scripts/cf-worker/worker.mjs`) allows `DAILY_TX_CAP` transactions a day (2,000,000 in the code by default), with bursts up to 1/96 of that, and answers 429 "Daily transaction capacity reached" with `retry-after: 60` while it is empty. Each key also has a fee budget in stroops (`FEE_LIMIT_EXCEEDED`); its hosted value is not published. When Channels is full, the backend pays from the deployer account. It bids the network's current inclusion fee (RPC `getFeeStats`, 90th percentile, at most 0.005 XLM) and retries once at that cap. It does not pay for wallet creation (about 0.15 XLM each), so a new mainnet login waits for the quota. Measured on 2026-12-03: plant about 0.0015 XLM, work about 0.0007 XLM, an install about 0.12 XLM. When Channels refuses a signed call right after an install (its node can be a ledger behind), the backend retries once and then uses its own payer.

Mainnet uses the stock account, so nothing had to be uploaded there. The cost of that choice:

- Each app rule is its own owner approval (KALE Farm needs one rule, so one approval).
- The owner rule has no onchain guard. The app never offers to remove it.
- Apps can't take XLM payments on mainnet yet: the recipient policy is not deployed there. The stake policy is (see KALE staking).

`deployment/<network>.json` records what each network uses. `"account": "stock"` tells `pnpm deploy:mainnet` that there is nothing to deploy.

## How the limit works

The account is an OpenZeppelin smart account (`stellar-accounts` 0.8.0).

- **Rule 0** belongs to the owner. On testnet the account refuses to remove it, to expire it, or to remove its last signer.
- **Installing an app** adds rules for the agent's session key, all expiring after 30 days:
  - one rule on each app contract, so the agent can call it;
  - for an app that takes payments, one rule on the token, with the OpenZeppelin spending-limit policy and a recipient policy that only allows payments into the app's contracts.
- A **free app** (limit 0) gets no token rule. The agent can call it but can't move any token for it.
- **Uninstalling** removes the rules. An expired rule stops working by itself.
- The agent key can't call any other contract, pay any other address, or change the account. The owner can still approve anything.

An app's `skill.md` only tells the agent which calls exist. The description of each action is built from the calls the wallet signs, not from the agent's text or the `skill.md`.

## Apps

Each one is a contract, a `skill.md` under `apps/web/public/apps/`, and an entry in the catalog (`apps/api/src/apps/store.ts`).

| App | Network | Contract | What the agent can do |
|---|---|---|---|
| KALE Farm | mainnet | `CDL74RF5…AIGWA` (kalepail/KALE-sc) | start a farming round; the wallet does the rest |
| KaleFail Tractor | mainnet | `CBGSBKYM…KKY3` (ElliotFriend/project-kalefail) | harvests up to 10 closed KALE blocks in one call |
| Ye Olde Guestbook | testnet | `CDNMYIT7…CBOOK`, the contract of the Stellar docs guestbook tutorial | write and edit messages, read them; free |
| Savings Jar | testnet | ours | deposit, withdraw, read the balance |
| Daily Streak | testnet | ours | check in once a day; free |

Friendbot sits at the top of the Apps list on testnet. It is a button that sends 10,000 test XLM, not an app.

The agent works on its own inside the limits:

- A call inside an app's limits runs at once, signed with the agent's session key. The user sees each action as a card with its transaction link.
- A request can be a series ("play 3 rounds"), up to 10 calls. The send button turns into a stop button while it works.
- A call the account refuses is shown as blocked. The agent stops, and the owner can approve that one call themselves.
- After each call the wallet tells the agent what the transaction returned and how the balance changed.

## KALE Farm

KALE is a token that only farming creates. A block opens about every 5 minutes, and its reward goes to everyone who planted and worked in it.

A round in Woxie:

1. **Plant**, stake 0. The only call that needs a signature. The agent key signs it under the KALE Farm rule.
2. **Work**. The phone hashes in a Web Worker (keccak256, about 500,000 hashes a second on a laptop) and sends the best hash about 45 seconds before the block can close. A later work step earns a bigger share. No signature.
3. **Harvest** after the block closes. No signature. The wallet does it on its own while the app is open.

The user starts a round with one tap ("Farm a round") or asks the agent ("farm a round of KALE"). Both use the same path.

**Autofarm** farms every block while the app is open: plant, work, harvest, again. It keeps the screen on with the Wake Lock API. Closed blocks are harvested in batches through ElliotFriend's KaleFail Tractor contract (`CBGSBKYM…KKY3`, `harvest(farmer, pails)`), one transaction for up to 10 blocks.

**KaleFail Tractor** (the switch on the KALE card, named after the contract it harvests with) keeps farming when the phone is locked or the wallet app is closed. Turning it on adds one rule, approved once by the owner, for a key held by the backend: calls to the KALE farm only, no token rule, 30 days. Keys are stored encrypted in Postgres (Neon, `DATABASE_URL`, `TRACTOR_SECRET`). A Vercel schedule (`kale-tractor`, every 15 minutes, the shortest on the Hobby plan) runs each enabled wallet. Each run harvests closed blocks (several in one call through the KaleFail Tractor contract when more than one is due). About once an hour (at most every 50 minutes, `ROUND_GAP_MINUTES`), a run also farms one block: plant, wait for the gap, hash for 2 seconds (`HASH_SECONDS`), and send the work before the block can close. Turning it off is a request signed by a key the account already trusts. On a device whose key the account doesn't trust (the Home Screen app on iPhone), the owner removes the tractor's rule instead. The agent switches farming with its `kale_farming` tool (phone, cloud, off, status). Verified on mainnet on 2026-12-03: the production schedule farmed two blocks for a wallet and harvested 0.069 KALE, with no phone involved.

Why once an hour and 2 seconds: Vercel Hobby gives the whole project 4 hours of Active CPU per rolling 30 days (about 8 minutes a day). Over that, Vercel can pause the project, the app included. Hashing is most of the CPU. Until 2026-12-14 the tractor hashed for 10 seconds every 15 minutes, about 14 minutes of CPU a day for one wallet. Measured on 2026-12-14 on a laptop: a round takes 2.5 s of CPU and a harvest 0.2 s, so one wallet now uses about a minute a day. Nothing caps how many wallets turn it on, so the hosted copy has room for a few. On a paid plan or your own server, raise `HASH_SECONDS`, lower `ROUND_GAP_MINUTES` and run the schedule more often.

**Staking.** The KALE card can allow a stake per round, with a daily limit. That adds one rule on the KALE token with our stake policy (`contracts/stake-policy`): the agent key may burn KALE from the wallet up to the limit per day, and nothing else. A transfer or approval under it is refused (#9404), over the limit too (#9405). Known limit: a policy only sees its own call, so a burn outside a plant also passes within the limit. It destroys KALE but can't move it. Verified on mainnet: a stake of 0.0256 KALE was burned at plant and came back at harvest with a 0.092 KALE reward. KaleFail Tractor stakes nothing.

Limits of farming on a phone:

- The page must stay open. A phone stops the page when the app goes to the background or the screen locks, and a round whose work step is not sent earns nothing (nothing is lost, the stake is 0).
- After a reload the wallet finds a planted round that has no work yet and finishes it, and it harvests closed blocks.
- Rewards are small with no stake: one round on 2026-12-02 earned 0.03 to 0.07 KALE.

Why this is safe: the agent's KALE rule covers the farm contract only. A plant with a stake would burn KALE through the KALE token contract, which no rule covers, so the account refuses it.

## Notifications and alerts

The agent sets alerts and reminders (`set_alert`, `cancel_alert`). They notify the device through Web Push, even when the app is closed.

- Kinds: a price alert (fires once), a balance alert on this wallet's XLM or KALE (fires once), a reminder (once or every day), and the morning KALE report.
- Morning KALE report: a switch in Settings (mainnet). Each morning around 08:00 it tells what KaleFail Tractor farmed in the last 24 hours and the wallet's KALE balance (`farmingReport` in `notify/run.ts`). The 15-minute schedule sends it, so it comes by about 08:30. Nothing is sent when the tractor is off and farmed nothing.
- Prices: 90 feeds, all read by simulation (free, no key). `apps/api/src/notify/price.ts` builds them from `feeds.snapshot.json` (written by `scripts/feeds-snapshot.ts`) and adds assets an oracle lists later.
  - Reflector, four mainnet oracles: CEX & DEX (`CAFJZQWS…34DLN`, 16 crypto, USD), fiat (`CBKGPWGK…MCJZC`, 24 currencies and XAU gold, USD), Stellar DEX (`CALI2BYU…PLE6M`, 48 tokens, USDC) and Stellar DEX 1-minute (`CCRVIC2R…SEE2F7`, 33 tokens, USDC). They update every 5 minutes (the last one every minute).
  - Chainlink Data Feeds, one proxy (`CDQBHEUG…S32ZLZ`) with 10 feeds: XLM, BTC, ETH, LINK, USDT, USDC, EURC, XAUM, FLHY, USPC NAV. A feed updates when the price moves 0.1 to 0.5 %, or once a day.
  - A plain code means Reflector first, then Chainlink. `source: "chainlink"` picks Chainlink. "gold" means XAU; "TL" means TRY. Fiat feeds are the USD price of one unit.
- Timing, through Vercel Queues (topic `woxie-alerts`, consumer `api/alerts.mjs`): each reminder is one delayed message, delivered at its time (measured: 2 s late). Price and balance alerts get a check every 5 minutes, a chain of messages with one idempotency key per slot. The 15-minute tractor schedule is the fallback: it checks everything and tops the queue up. "Check now" in Settings checks this device at once. The queue runs only on Vercel; locally, use "Check now".
- Alerts belong to a device, not to the account. The device keeps a random token; the backend stores its hash, the push subscription, and the alerts (`push_devices`, `routines` in Neon). At most 20 active alerts per device. A reminder is claimed atomically, so the queue and the schedule never both send it.
- `public/sw.js` only shows notifications. It has no fetch handler and caches no pages, so a deploy reaches phones at once. It also counts notifications that arrive while Woxie is closed on the Home Screen icon (Badging API, one cache entry for the count); opening Woxie clears it (`src/notify/badge.ts`). It replaced the old self-destroying worker and clears any old cache.
- iPhone shows web notifications only for an app added to the Home Screen (iOS 16.4 and later). Settings has an "Add to Home Screen" button next to "Turn on notifications": it opens the browser's install prompt where there is one, and the steps for Safari otherwise.
- Keys: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` in `.env`, copied to Vercel by `vercel-env.sh`.

## On the phone

- The mark is voxels: a white 3 × 3 × 3 cube in a lime ring of small cubes, with a lime dot (`apps/web/src/launch/voxels.ts`). The app icons, the iPhone launch images and the launch animation all come from it (`scripts/launch-assets.ts`).
- Launch: iPhone shows the ring while Woxie loads. From the Home Screen, the 27 voxels of the cube drop in, the dot lands, and the app shows, in about a second (`src/launch/launch.ts`). A tap skips it. It does not play in a browser or inside Varial, with Reduce Motion, or on the first start (the onboarding intro plays then). If the script never runs, the launch screen hides itself after 6 s.
- Receive has "Share address": the phone's share sheet, with the address and the exchange warning.
- The Home Screen icon counts notifications that arrive while Woxie is closed (see Notifications).
- iPhone may keep the icon and launch image from when Woxie was added to the Home Screen. To see new ones, remove Woxie from the Home Screen and add it again.

## Send to your wallet

"Send to wallet" on the home screen (and the agent's `send_to_owner` tool, which only prepares a card) sends XLM or KALE from the C address to the owner's wallet app account. The owner approves it in the wallet app; the agent's key has no rule for it.

- KALE is a classic asset (issuer `GBDVX4VE…KALE`), so the owner's G account needs a trustline. The wallet reads the KALE balance of that account: error #13 means no trustline. Then it asks the wallet app to sign a `changeTrust` (the G account pays about 0.001 XLM and holds 0.5 XLM in reserve), waits for it, and sends. Worst case: one tap, two approvals.
- Only for wallet-app owners. A passkey owner has no G account to send to.

## Post-quantum protection

Opt-in, in Settings, for wallets owned by a wallet app. Nothing changes until the user turns it on; the address stays the same.

- `contracts/ml-dsa-verifier`: an OpenZeppelin 0.8.0 verifier for ML-DSA-65, with the check from the Stellar docs' ML-DSA account example (pure signature over the 32-byte digest, empty context, Protocol 30 host function). No state, no admin, no upgrade. Its own Cargo workspace: it needs soroban-sdk 30. Testnet: `CA4FOCAP…SJI7`.
- The account keeps at most 256 bytes of key data, so a signer holds SHA-256 of the 1952-byte public key, and each signature carries the key: `sig_data` = public key || signature (5261 bytes).
- Turning it on: a passkey (WebAuthn PRF), a 24-word recovery code, then two owner approvals in the wallet app: a `pq-recovery` rule (one ML-DSA signer, from the code), and a second signer on the owner rule (ML-DSA, from the passkey's PRF output, never stored). A rule with no policy needs every signer, so each owner action then needs the wallet app and the passkey.
- The recovery code alone can turn it off (a lost passkey). Anyone with the code controls the wallet.
- Not changed: the agent's app keys and the KaleFail Tractor key (the account limits them), the fee payers (they don't hold funds), and the wallet app's own G account.
- Checks: `cargo test` in `contracts/ml-dsa-verifier` (9 tests), `pnpm check:pq` (testnet: Varial alone and a wrong ML-DSA key are refused by the account, both pass, login works, recovery works), `pnpm check:pq-ui` (the browser flow with a virtual PRF passkey). `scripts/deploy-pq.ts` deploys the verifier.

## Hosting

`pnpm deploy:vercel` bundles the API into one function, builds the web app, and uploads the result to the Vercel project `woxie`.
Only build output is uploaded. `./scripts/vercel-env.sh` copies the backend settings from `.env` to the project.

## Layout

| Path | Content |
|---|---|
| `contracts/agent-account` | Account wrapper (testnet): batch rule calls, owner-rule guard. |
| `contracts/recipient-policy` | Policy: payments under a rule may only go to listed addresses. |
| `contracts/stake-policy` | Policy: burns from the wallet up to a limit per window; nothing else with the token. |
| `contracts/savings-jar`, `daily-streak` | Our sample apps (testnet). |
| `contracts/tip-jar` | Test app for the contract tests and `e2e:testnet`. The wallet does not list it. |
| `contracts/coin-flip`, `lucky-dice` | Old sample apps. The wallet no longer lists or deploys them. |
| `contracts/tests` | Tests with real signed auth entries. |
| `packages/core` | Shared client code: auth signing, transaction pipeline, manifests, install plans, KALE reads and the work step. |
| `apps/api` | Backend: relayer proxy, app registry, agent endpoint, KaleFail Tractor farming (`src/tractor`). It holds the keys. |
| `apps/web` | The wallet (React, PWA). `src/apps/kale.ts` runs KALE rounds and Autofarm. |
| `scripts` | Deploy, end-to-end, and browser checks. |
| `deployment/` | What each network uses. |

## Who owns the account

The owner is the user's own Stellar account in Varial. Connecting Varial is the login.

- The account's owner rule holds `Signer::Delegated(G address)`.
- The account address follows from the G address. The account is deployed on first login, with no approval.
- An owner action (install, remove, approve a blocked action) is one transaction to approve in the wallet. The backend adds a fee bump on testnet; on mainnet the wallet's own account pays that network fee.
- The agent uses its own session key and needs no wallet approval inside an app's limits.

A G address is public, so someone else can deploy at its predicted address first. The app only opens an account that runs the expected code and whose owner rule holds exactly that G address (`packages/core/src/ownership.ts`).

How the wallet is reached (`apps/web/src/wallets/providers.ts`):

| Where the app runs | Connection |
|---|---|
| Inside Varial's own browser | WalletConnect, started at once |
| Phone browser or Home Screen | WalletConnect |
| Desktop browser | The Varial extension, or WalletConnect for Varial on a phone |

Varial is the only wallet. The WalletConnect modal lists Varial only (`includeWalletIds` with Varial's WalletConnect id, `allWallets: "HIDE"`, no browser wallets).

The owner sits behind one interface (`OwnerSigner` in `packages/core/src/owner.ts`). Two other kinds are kept for tests: `?owner=passkey` (WebAuthn, through smart-account-kit) and `?owner=device-key` (an Ed25519 key on the device). With one of them selected, the first screen shows an extra "Create wallet" button.

## Known limits

- Login with a real Varial wallet is tested by hand on an iPhone (inside Varial and from the Home Screen). The automated checks use a stand-in key.
- Owner-approved transactions on mainnet are fee-bumped by the backup fee payer, so the user pays nothing. The one exception: adding the KALE trustline to the user's own wallet app account is a classic transaction from that account (about 0.00001 XLM, plus the 0.5 XLM reserve every trustline holds).
- The backup fee payer is one funded account. Heavy use can drain it; then owner actions wait for Channels capacity.
- If the user changes network in their wallet after login, they switch with the network pill on the home screen.
- The app is installable (manifest and icons) but has no offline cache. Its service worker only shows notifications.
- A home-screen app is a separate browser on iPhone: the user logs in there again, and the agent's app permissions are per device, so apps are installed there once more. Alerts set in Varial's browser can't notify, because it has no Web Push.
- The app registry is a JSON file: `.data/` locally, `/tmp` on Vercel, one copy per server instance. A published app can be missing on the next request. A shared database fixes this; it is not set up yet.
- The public link has no login. Its relayer and agent endpoints only have a small per-address request limit, so anyone with the link can use the sponsored fees and the model key.
- Recent activity is kept on the device. It is not read from the chain.
- An app rule lets the agent call every function of that contract. The wallet refuses to install a contract that looks like a token.
- KaleFail Tractor shares the Hobby plan's CPU budget with the rest of the app, and nothing caps how many wallets turn it on. Many wallets can use the budget up, and then Vercel pauses the whole project (see KALE Farm).
- Hosted Channels has a fee budget per key. On testnet the backend falls back to Friendbot-funded accounts; on mainnet the deployer account is the backup fee payer (it does not pay for wallet creation).
- The skill.md fetcher blocks private hosts by name. It does not defend against DNS rebinding.

## License

0BSD. Use it however you like, with no conditions. See `LICENSE`.
