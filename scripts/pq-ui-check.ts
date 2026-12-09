// Post-quantum protection in the browser, on the dev server with a stand-in wallet and a virtual
// passkey that supports PRF: turn it on (passkey, 24 words, two wallet approvals), make an owner
// action with the wallet and the passkey, then turn it off with the recovery code alone.
import {
  Chain,
  NETWORK,
  SponsoredRelayer,
  WalletOwner,
  deployment,
  keypairWallet,
  mlDsaKeyFromSeed,
  newRecoveryCode,
  recoveryRuleArgs,
  recoverySeed,
} from "@agent-wallet/core";
import { Keypair } from "@stellar/stellar-sdk";
import { chromium } from "playwright-core";
const API = process.env.API_URL ?? "http://localhost:8787";
const ORIGIN = process.env.APP_URL ?? "http://localhost:5173";
const SHOTS = process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/pq` : null;
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const page = await context.newPage();
page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 200)));
const cdp = await context.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true } as never });
const sheet = (name: string) => page.getByRole("dialog", { name });
const log = (t: string) => console.log("  " + t);
try {
  await page.goto(`${ORIGIN}/?network=testnet&wallet=test`);
  await page.getByRole("button", { name: "Continue with Varial or LOBSTR" }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: "Get test XLM" }).waitFor({ timeout: 120_000 });
  await page.getByRole("button", { name: "Get test XLM" }).click();
  await page.locator(".balance-amount", { hasText: /10,?000/ }).waitFor({ timeout: 90_000 });
  await page.goto(`${ORIGIN}/settings`);
  const section = page.locator("#post-quantum");
  await section.getByText(/^Off\./).waitFor({ timeout: 30_000 });
  log("Settings shows: Off");
  await section.getByRole("button", { name: "Turn on" }).click();
  const s = sheet("Post-quantum protection");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}-1-about.png` });
  await s.getByRole("button", { name: "Continue" }).click();
  await s.getByRole("button", { name: "Make a passkey" }).click();
  await s.locator(".recovery-words li").first().waitFor({ timeout: 30_000 });
  const words = (await s.locator(".recovery-words li").allInnerTexts()).map((text) => text.replace(/^\s*\d+/, "").trim());
  log(`passkey made (PRF), ${words.length} recovery words shown`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}-2-code.png` });
  await s.getByRole("checkbox").check();
  await s.getByRole("button", { name: "Continue" }).click();
  // Each input's id carries the word's index (0-based).
  for (const id of await s.locator(".field input").evaluateAll((inputs) => inputs.map((input) => input.id))) {
    await s.locator(`#${id}`).fill(words[Number(id.replace("pq-word-", ""))]);
  }
  await s.getByRole("button", { name: "Continue" }).click();
  await s.getByRole("button", { name: "Turn on protection" }).click();
  await s.getByText("Post-quantum protection is on.").waitFor({ timeout: 180_000 });
  log("turned on (two wallet approvals)");
  await s.getByRole("button", { name: "Done" }).click();
  await section.getByText(/^On\./).waitFor({ timeout: 30_000 });
  log("Settings shows: On");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}-3-on.png`, fullPage: true });

  // An owner action now needs Varial and the passkey.
  await page.goto(`${ORIGIN}/`);
  await page.getByRole("button", { name: "Send to wallet" }).click();
  const w = sheet("Send to your wallet");
  await w.getByText(/You have/).waitFor({ timeout: 30_000 });
  await w.getByLabel("Amount").fill("2");
  await w.getByRole("button", { name: /^Send 2 XLM/ }).click();
  await w.getByText(/Sent 2 XLM to/).waitFor({ timeout: 180_000 });
  log("owner action with Varial + passkey: sent 2 XLM");
  await w.getByRole("button", { name: "Done" }).click();

  // A lost passkey: the recovery code alone turns it off.
  await page.goto(`${ORIGIN}/settings`);
  await section.getByText(/^On\./).waitFor({ timeout: 30_000 });
  await section.getByRole("button", { name: "Use recovery code" }).click();
  const r = sheet("Use your recovery code");
  await r.getByLabel("Recovery code").fill(words.join(" "));
  await r.getByRole("button", { name: "Turn protection off" }).click();
  await section.getByText(/^Off\./).waitFor({ timeout: 180_000 });
  log("recovery code turned it off; Settings shows: Off");
  // A setup that stopped after its first approval: the recovery rule is there, the owner signer is not.
  const secret = await page.evaluate(() => localStorage.getItem("aw:test-wallet"));
  // Settings shows the wallet's address first.
  const account = (await page.locator("dl.facts dd.mono").first().innerText()).trim();
  if (!secret || !account) throw new Error("No stand-in wallet key or account in the page.");
  const chain = new Chain({ feePayer: new SponsoredRelayer(`${API}/api/testnet/relay`) });
  const owner = new WalletOwner(chain, keypairWallet(Keypair.fromSecret(secret), NETWORK.passphrase), deployment("testnet").accountWasmHash, undefined, { verifier: deployment("testnet").pqVerifier });
  await owner.create();
  const code = newRecoveryCode();
  await owner.send(await chain.simulate(account, "add_context_rule", recoveryRuleArgs(deployment("testnet").pqVerifier!, mlDsaKeyFromSeed(recoverySeed(code, account)))));
  log("half set up: only the recovery rule");
  await page.reload();
  await section.getByText(/^Half set up/).waitFor({ timeout: 30_000 });
  log("Settings shows: Half set up");
  await section.getByRole("button", { name: "Finish setup" }).click();
  const f = sheet("Post-quantum protection");
  await f.getByRole("button", { name: /Use my passkey|Make a passkey/ }).first().click();
  await f.getByLabel("Recovery code").fill(code);
  await f.getByRole("button", { name: "Continue" }).click();
  await f.getByText("One approval in your wallet app").waitFor({ timeout: 10_000 });
  await f.getByRole("button", { name: "Turn on protection" }).click();
  await f.getByText("Post-quantum protection is on.").waitFor({ timeout: 180_000 });
  await f.getByRole("button", { name: "Done" }).click();
  await section.getByText(/^On\./).waitFor({ timeout: 30_000 });
  log("finished with one approval; Settings shows: On");
  await section.getByRole("button", { name: "Use recovery code" }).click();
  await sheet("Use your recovery code").getByLabel("Recovery code").fill(code);
  await sheet("Use your recovery code").getByRole("button", { name: "Turn protection off" }).click();
  await section.getByText(/^Off\./).waitFor({ timeout: 180_000 });
  log("cleaned up with the recovery code");
  console.log("PQ UI PASSED");
} catch (e) {
  console.log("stopped:", String(e).split("\n")[0]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}-fail.png`, fullPage: true });
} finally { await browser.close(); }
