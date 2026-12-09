// Runs the passkey spike in headless Chrome with a virtual WebAuthn authenticator.
// It proves the page logic on this machine. It does not replace the phone checks.
import { chromium } from "playwright-core";

const URL = process.env.SPIKE_URL ?? "http://localhost:5173/spike.html";
const STEP_TIMEOUT_MS = 120_000;

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext();
const page = await context.newPage();
page.on("console", (message) => {
  if (message.type() === "error") console.log("[page error]", message.text().slice(0, 400));
});

// A platform authenticator with resident keys and user verification, like Touch ID or a phone.
const cdp = await context.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: {
    protocol: "ctap2",
    transport: "internal",
    hasResidentKey: true,
    hasUserVerification: true,
    isUserVerified: true,
    automaticPresenceSimulation: true,
  },
});

async function waitForSteps(count: number): Promise<void> {
  await page.waitForFunction(
    (expected) => {
      const items = [...document.querySelectorAll(".steps li")];
      const done = items.filter((li) => li.getAttribute("data-status") !== "running");
      const failed = items.some((li) => li.getAttribute("data-status") === "failed");
      return failed || done.length >= expected;
    },
    count,
    { timeout: STEP_TIMEOUT_MS },
  );
}

async function readReport(): Promise<{ wallet: string | null; sessionRestoredOnLoad: string; steps: { name: string; status: string; ms?: number; detail?: string; hash?: string }[] }> {
  return JSON.parse(await page.locator(".report textarea").inputValue());
}

let failed = false;
function print(title: string, report: Awaited<ReturnType<typeof readReport>>): void {
  console.log(`\n== ${title}`);
  console.log(`wallet: ${report.wallet}  restoredOnLoad: ${report.sessionRestoredOnLoad}`);
  for (const step of report.steps) {
    console.log(`  [${step.status}] ${step.name} ${step.ms ?? "?"} ms  ${step.detail ?? ""}  ${step.hash ?? ""}`);
    if (step.status !== "ok") failed = true;
  }
}

await page.goto(URL);
await page.getByRole("button", { name: "Create wallet" }).click();
await waitForSteps(2);
print("Create wallet", await readReport());

if (!failed) {
  await page.getByRole("button", { name: "Sign test transaction" }).click();
  await waitForSteps(3);
  print("Sign test transaction", await readReport());
}

if (!failed) {
  await page.reload();
  await page.getByRole("button", { name: "Sign again" }).click({ timeout: 30_000 });
  await waitForSteps(1);
  print("After reload: sign again", await readReport());
}

await browser.close();
console.log(failed ? "\nSPIKE CHECK FAILED" : "\nSPIKE CHECK PASSED");
process.exit(failed ? 1 : 0);
