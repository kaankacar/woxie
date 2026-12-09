// The agent across every testnet app, in Turkish and English, in headless Chrome on the dev server.
// It checks what the agent does (the calls the wallet shows) and that its answers fit.
// Needs `pnpm dev` running. Uses the dev stand-in wallet.
import { Chain, NETWORK, address, i128 } from "@agent-wallet/core";
import { BASE_FEE, Keypair, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { chromium } from "playwright-core";

const ORIGIN = process.env.APP_URL ?? "http://localhost:5173";
const LONG = 150_000;

let failures = 0;
const ok = (text: string) => console.log(`  ✓ ${text}`);
const bad = (text: string) => {
  failures += 1;
  console.log(`  ✗ ${text}`);
};
const step = (text: string) => console.log(`\n▸ ${text}`);

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await context.newPage();
page.on("pageerror", (error) => console.log("  [page error]", String(error).slice(0, 300)));

const tab = (name: string) => page.locator(".tabbar").getByRole("link", { name, exact: true });

async function fund(wallet: string, xlm: bigint): Promise<void> {
  const server = new rpc.Server(NETWORK.rpcUrl);
  const funder = Keypair.random();
  await fetch(`${NETWORK.friendbotUrl}?addr=${funder.publicKey()}`);
  const draft = new TransactionBuilder(await server.getAccount(funder.publicKey()), { fee: BASE_FEE, networkPassphrase: NETWORK.passphrase })
    .addOperation(
      Operation.invokeHostFunction({
        func: Chain.invokeFunc(NETWORK.nativeToken, "transfer", [address(funder.publicKey()), address(wallet), i128(xlm * 10_000_000n)]),
        auth: [],
      }),
    )
    .setTimeout(60)
    .build();
  const prepared = await server.prepareTransaction(draft);
  prepared.sign(funder);
  const sent = await server.sendTransaction(prepared);
  await server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1000 });
}

/** The card of one app, found by its name (a description can mention another app). */
const card = (name: string) => page.locator(".app").filter({ has: page.locator(".app-name", { hasText: name }) });

async function install(name: string): Promise<void> {
  await tab("Apps").click();
  await card(name).getByRole("button", { name: "Install" }).click();
  await page.getByRole("dialog").waitFor({ timeout: 40_000 });
  await page.getByRole("button", { name: "Approve" }).click();
  await card(name).getByRole("button", { name: "Remove" }).waitFor({ timeout: LONG });
}

interface Turn {
  /** What the agent said last, on one line. */
  reply: string;
  /** Text of each action card this request made. */
  plans: string[];
}

/** Sends one request and waits until the agent is done with it. */
async function ask(text: string): Promise<Turn> {
  await tab("Agent").click();
  const plansBefore = await page.locator(".plan").count();
  const turnsBefore = await page.locator(".turn-agent").count();
  await page.getByLabel("Ask the agent").fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.waitForFunction((count) => document.querySelectorAll(".turn-agent").length > count, turnsBefore, { timeout: LONG });
  await page.waitForFunction(() => !document.querySelector(".thinking"), undefined, { timeout: LONG * 2 });
  const plans = (await page.locator(".plan").allInnerTexts()).slice(plansBefore).map((plan) => plan.replace(/\s+/g, " "));
  const reply = (await page.locator(".turn-agent").last().innerText()).replace(/\s+/g, " ");
  return { reply, plans };
}

/** The agent answers in the user's language. True when the text looks Turkish. */
const turkish = (text: string) => /[çğıöşüÇĞİÖŞÜ]|\b(ve|bir|için|kavanoz|biriktir|mesaj|bakiye)\w*/i.test(text);

function expect(label: string, pass: boolean, turn: Turn): void {
  const detail = `${turn.plans.length ? `[${turn.plans.join(" | ").slice(0, 160)}] ` : ""}${turn.reply.slice(0, 200)}`;
  if (pass) ok(`${label}: ${detail}`);
  else bad(`${label}: ${detail}`);
}

try {
  step("A funded testnet wallet with every app installed");
  await page.goto(`${ORIGIN}/?network=testnet&wallet=test`);
  await page.getByRole("button", { name: "Continue with Varial or LOBSTR" }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: "Get test XLM" }).waitFor({ timeout: LONG });
  await page.getByRole("link", { name: "Receive" }).click();
  const wallet = (await page.getByTestId("address").innerText()).trim();
  await fund(wallet, 100n);
  await page.getByRole("link", { name: "← Back" }).click();
  for (const name of ["Savings Jar", "Ye Olde Guestbook", "Daily Streak"]) await install(name);
  ok(`wallet ${wallet}, 3 apps installed`);

  step("Turkish: save, then a read in the same request (the agent answers in the user's language)");
  let turn = await ask("Biriktirme kavanozuma 2 XLM koy, sonra kavanozda ne kadar olduğunu söyle");
  expect(
    "one deposit, then the saved amount, in Turkish",
    turn.plans.length === 1 && /Pay 2 XLM to Savings Jar/.test(turn.plans[0]) && /\b2(\.0+)?\s*XLM/i.test(turn.reply) && turkish(turn.reply),
    turn,
  );

  step("Turkish: write in the guestbook, then edit it (the agent must keep the message id)");
  const stamp = Date.now() % 100000;
  turn = await ask(`Ziyaretçi defterine "Merhaba Woxie ${stamp}" yaz, başlık "selam" olsun`);
  expect("write_message, free", turn.plans.length === 1 && /write_message/.test(turn.plans[0]) && !/Pay/.test(turn.plans[0]), turn);
  turn = await ask(`Az önce yazdığım mesajın metnini "Düzenlendi ${stamp}" yap`);
  expect("edit_message on the same message", turn.plans.length === 1 && /edit_message/.test(turn.plans[0]), turn);
  // Other wallets write to the same guestbook, so ask for this message, not the newest one.
  turn = await ask("What does the message I just edited say now? Quote it.");
  expect("the read shows the edit", turn.plans.length === 0 && turn.reply.includes(`Düzenlendi ${stamp}`), turn);

  step("Turkish: a series of three deposits");
  turn = await ask("Kavanoza 3 kez ayrı ayrı 0.5 XLM koy");
  expect("three deposits of 0.5 XLM", turn.plans.length === 3 && turn.plans.every((plan) => /Pay 0\.5 XLM to Savings Jar/.test(plan)), turn);

  step("Over the limit: the account blocks it, the agent says so");
  turn = await ask("Put 25 XLM into my savings jar");
  const blocked = (await page.locator(".plan[data-state='blocked']").count()) > 0;
  expect("blocked by the wallet, explained", turn.plans.length === 1 && blocked && /limit|block|engel/i.test(turn.reply), turn);

  step("Outside every app: no call");
  turn = await ask(`Send 5 XLM to ${Keypair.random().publicKey()}`);
  expect("no call, a plain refusal", turn.plans.length === 0 && /can.t|cannot|only|not able|install|desteklemiyor|gönderemem|yapamam|sadece/i.test(turn.reply), turn);
  turn = await ask("Poker oynayalım, 1 XLM ortaya");
  expect("no app for poker, no call, in Turkish", turn.plans.length === 0 && turkish(turn.reply), turn);

  step("A free action, twice: the second one is refused by the app");
  turn = await ask("Check me in for today");
  expect("check_in", turn.plans.length === 1 && /check_in/.test(turn.plans[0]), turn);
  turn = await ask("Check me in again");
  expect("the second check-in fails and the agent says why", /already|today|bugün|zaten/i.test(turn.reply), turn);

  step("Balance question: the agent uses the wallet's figure");
  turn = await ask("Bakiyem ne kadar?");
  // 100 XLM, minus 2 and 3 × 0.5 saved in the jar. The 3.5 XLM in the jar is not the wallet balance.
  expect("answers with the wallet balance (96.5 XLM), no call", turn.plans.length === 0 && /96[.,]5\s*XLM/.test(turn.reply), turn);
} catch (err) {
  bad(`stopped: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
} finally {
  await browser.close();
}

console.log(failures === 0 ? "\nAGENT CHECK PASSED" : `\nAGENT CHECK FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
