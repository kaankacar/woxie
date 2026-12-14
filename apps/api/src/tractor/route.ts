import { type NetworkId, isNetworkId } from "@agent-wallet/core";
import { Keypair, StrKey, hash } from "@stellar/stellar-sdk";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { databaseConfigured } from "../store/db.js";
import { findTractorRule, kaleContracts, runTractor, tractorChain } from "./run.js";
import { seal, tractorConfigured } from "./secret.js";
import { type Farmer, addFarmer, getFarmer, recentPails, setEnabled } from "./store.js";
import { readRules } from "@agent-wallet/core";

const networkOf = (value: string | undefined): NetworkId => (isNetworkId(value) ? value : "testnet");
const isAccount = (value: unknown): value is string => typeof value === "string" && StrKey.isValidContract(value);

/** How often a wallet gets a round. The schedule runs every 15 minutes; see ROUND_GAP_MINUTES in run.ts. */
export const TRACTOR_SCHEDULE = "about once an hour";

function status(farmer: Farmer | null, recent: Awaited<ReturnType<typeof recentPails>> = []) {
  return {
    schedule: TRACTOR_SCHEDULE,
    enrolled: farmer !== null,
    enabled: farmer?.enabled ?? false,
    publicKey: farmer?.publicKey ?? null,
    rounds: farmer?.rounds ?? 0,
    harvested: (farmer?.harvested ?? 0n).toString(),
    lastRun: farmer?.lastRun ?? null,
    lastNote: farmer?.lastNote ?? null,
    recent,
  };
}

export const tractor = new Hono();

// Everything here needs the database, the key secret, and KALE Farm on the network.
tractor.use("*", async (c, next) => {
  const network = networkOf(c.req.param("network"));
  if (!kaleContracts(network)) return c.json({ error: "KALE Farm is not on this network." }, 404);
  if (!databaseConfigured() || !tractorConfigured()) return c.json({ error: "KaleFail Tractor is not set up on this server." }, 503);
  await next();
});

tractor.get("/:account", async (c) => {
  const account = c.req.param("account");
  if (!isAccount(account)) return c.json({ error: "Not a wallet address." }, 400);
  const farmer = await getFarmer(account);
  return c.json(status(farmer, farmer ? await recentPails(account) : []));
});

/** Makes the cloud key for a wallet (or returns the one it has). The owner then allows it onchain. */
tractor.post("/enroll", bodyLimit({ maxSize: 2048 }), async (c) => {
  const network = networkOf(c.req.param("network"));
  const body = (await c.req.json().catch(() => null)) as { account?: unknown } | null;
  if (!isAccount(body?.account)) return c.json({ error: "Not a wallet address." }, 400);
  let farmer = await getFarmer(body.account);
  if (!farmer) {
    const keypair = Keypair.random();
    farmer = await addFarmer(body.account, network, keypair.publicKey(), seal(keypair.secret()));
  }
  return c.json({ publicKey: farmer.publicKey });
});

/** Turns the tractor on. Only after the account holds the rule for its key: only the owner can add that. */
tractor.post("/start", bodyLimit({ maxSize: 2048 }), async (c) => {
  const network = networkOf(c.req.param("network"));
  const body = (await c.req.json().catch(() => null)) as { account?: unknown } | null;
  if (!isAccount(body?.account)) return c.json({ error: "Not a wallet address." }, 400);
  const farmer = await getFarmer(body.account);
  if (!farmer) return c.json({ error: "Enroll first." }, 409);
  const rule = await findTractorRule(tractorChain(network), body.account, kaleContracts(network)!.farm, farmer.publicKey);
  if (!rule) return c.json({ error: "The wallet has not allowed KaleFail Tractor yet." }, 409);
  await setEnabled(body.account, true, "On. The next run farms.");
  return c.json(status(await getFarmer(body.account)));
});

/**
 * Turns the tractor off. The request is signed by a key the account already trusts (the app's
 * agent key on this device), so nobody else can stop a wallet's farming.
 * Or, with `revoked`, the owner removed the tractor's rule. That needs no signature: the server
 * checks the chain, and the tractor can't farm without the rule.
 */
tractor.post("/stop", bodyLimit({ maxSize: 2048 }), async (c) => {
  const network = networkOf(c.req.param("network"));
  const body = (await c.req.json().catch(() => null)) as {
    account?: unknown;
    key?: unknown;
    timestamp?: unknown;
    signature?: unknown;
    revoked?: unknown;
  } | null;
  if (body?.revoked === true && isAccount(body.account)) {
    const farmer = await getFarmer(body.account);
    if (!farmer) return c.json(status(null));
    if (await findTractorRule(tractorChain(network), body.account, kaleContracts(network)!.farm, farmer.publicKey)) {
      return c.json({ error: "The wallet still allows KaleFail Tractor." }, 409);
    }
    await setEnabled(body.account, false, "Off. The wallet removed its permission.");
    return c.json(status(await getFarmer(body.account)));
  }
  if (!isAccount(body?.account) || typeof body.key !== "string" || typeof body.signature !== "string" || typeof body.timestamp !== "number") {
    return c.json({ error: "Bad request." }, 400);
  }
  if (Math.abs(Date.now() - body.timestamp) > 10 * 60_000) return c.json({ error: "The request is too old." }, 400);
  const key = Buffer.from(body.key, "hex");
  if (key.length !== 32) return c.json({ error: "Bad key." }, 400);
  // The key must be a signer on one of the account's rules.
  const rules = await readRules(tractorChain(network), body.account);
  const trusted = rules.some((rule) => rule.signers.some((signer) => Buffer.from(signer.key).equals(key)));
  if (!trusted) return c.json({ error: "That key is not a signer of this wallet." }, 403);
  const digest = hash(new TextEncoder().encode(`woxie:tractor:stop:${body.account}:${body.timestamp}`));
  const valid = Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(key)).verify(Buffer.from(digest), Buffer.from(body.signature, "hex"));
  if (!valid) return c.json({ error: "Bad signature." }, 403);
  await setEnabled(body.account, false, "Off.");
  return c.json(status(await getFarmer(body.account)));
});

/** Local development only: one run now, without the scheduler. */
tractor.post("/run", async (c) => {
  if (process.env.VERCEL) return c.json({ error: "Not found." }, 404);
  const network = networkOf(c.req.param("network"));
  const seconds = Math.min(290, Math.max(30, Number(c.req.query("seconds") ?? 270)));
  return c.json({ results: await runTractor(network, seconds) });
});
