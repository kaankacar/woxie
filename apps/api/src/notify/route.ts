/**
 * Notifications, alerts, and reminders. Not tied to a network: prices come from mainnet either way.
 *
 * A device proves who it is with a random token it made and keeps (`token`). The backend stores
 * only its hash. The token goes in the request body, never in a URL.
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { databaseConfigured } from "../store/db.js";
import { allFeeds, price } from "./price.js";
import { pushConfigured, sendPush, vapidPublicKey } from "./push.js";
import { queueReminder, queueTick } from "./queue.js";
import { runRoutines } from "./run.js";
import { parseAlert } from "./spec.js";
import { addRoutine, deviceId, getDevice, listRoutines, removeDevice, removeRoutine, saveDevice } from "./store.js";

const isToken = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(value);
const isPushEndpoint = (value: unknown): value is string => {
  if (typeof value !== "string" || value.length > 1024) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

/** The fields the app shows for one alert. */
const view = (routine: Awaited<ReturnType<typeof listRoutines>>[number]) => ({
  id: routine.id,
  kind: routine.spec.kind,
  account: "account" in routine.spec ? routine.spec.account : null,
  label: routine.label,
  active: routine.active,
  nextAt: routine.nextAt,
  lastValue: routine.lastValue,
  lastFiredAt: routine.lastFiredAt,
});

type Body = Record<string, unknown>;

export const notify = new Hono();

notify.use("*", bodyLimit({ maxSize: 8 * 1024 }));

/** Public: what the app needs to subscribe, and which assets have prices. */
notify.get("/config", async (c) => {
  const xlm = await price("XLM").catch(() => null);
  return c.json({
    enabled: pushConfigured() && databaseConfigured(),
    publicKey: vapidPublicKey(),
    feeds: allFeeds().length,
    xlmUsd: xlm?.usd ?? null,
  });
});

/** Public: every price feed an alert can watch, with its sources. */
notify.get("/feeds", (c) =>
  c.json({
    feeds: allFeeds().map((feed) => ({
      key: feed.key,
      name: feed.name,
      sources: [...new Set(feed.refs.map((ref) => (ref.kind === "chainlink" ? "Chainlink" : ref.oracleName)))],
    })),
  }),
);

notify.use("*", async (c, next) => {
  if (c.req.method !== "GET" && (!pushConfigured() || !databaseConfigured())) {
    return c.json({ error: "Notifications are not set up on this server." }, 503);
  }
  await next();
});

/** Reads the body and finds the device from its token. Null when the token is missing or unknown. */
async function device(c: { req: { json: () => Promise<unknown> } }): Promise<{ body: Body; id: string; known: boolean } | null> {
  const body = ((await c.req.json().catch(() => null)) ?? {}) as Body;
  if (!isToken(body.token)) return null;
  const id = deviceId(body.token);
  return { body, id, known: (await getDevice(id)) !== null };
}

/** Saves this browser's push subscription. */
notify.post("/device", async (c) => {
  const found = await device(c);
  if (!found) return c.json({ error: "Bad request." }, 400);
  const sub = found.body.subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined;
  const p256dh = sub?.keys?.p256dh;
  const auth = sub?.keys?.auth;
  if (!isPushEndpoint(sub?.endpoint) || typeof p256dh !== "string" || typeof auth !== "string" || p256dh.length > 200 || auth.length > 100) {
    return c.json({ error: "That is not a push subscription." }, 400);
  }
  await saveDevice(found.id, sub.endpoint, p256dh, auth);
  return c.json({ ok: true });
});

/** Turns notifications off for this device. Its alerts go too. */
notify.post("/device/remove", async (c) => {
  const found = await device(c);
  if (!found) return c.json({ error: "Bad request." }, 400);
  await removeDevice(found.id);
  return c.json({ ok: true });
});

notify.post("/test", async (c) => {
  const found = await device(c);
  if (!found?.known) return c.json({ error: "Turn on notifications first." }, 404);
  const target = (await getDevice(found.id))!;
  const sent = await sendPush(target, {
    title: "Woxie notifications work",
    body: "Your alerts and reminders will show up like this.",
    url: "/settings",
    tag: "test",
  });
  return sent ? c.json({ ok: true }) : c.json({ error: "The notification did not go through. Turn notifications off and on again." }, 502);
});

notify.post("/alerts/list", async (c) => {
  const found = await device(c);
  if (!found) return c.json({ error: "Bad request." }, 400);
  return c.json({ alerts: found.known ? (await listRoutines(found.id)).map(view) : [] });
});

notify.post("/alerts", async (c) => {
  const found = await device(c);
  if (!found?.known) return c.json({ error: "Turn on notifications first." }, 404);
  const spec = parseAlert(found.body.alert);
  if (typeof spec === "string") return c.json({ error: spec }, 400);
  if (spec.kind === "summary") {
    // One morning report per wallet on a device. The 15-minute schedule sends it; it needs no queue.
    const existing = (await listRoutines(found.id)).find(
      (routine) => routine.active && routine.spec.kind === "summary" && routine.spec.account === spec.account,
    );
    if (existing) return c.json({ alert: view(existing) });
    try {
      return c.json({ alert: view(await addRoutine(found.id, spec)) });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 409);
    }
  }
  let routine: Awaited<ReturnType<typeof addRoutine>>;
  try {
    routine = await addRoutine(found.id, spec);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 409);
  }
  // Exact timing on Vercel: a reminder gets its own message, other alerts start the 5-minute check.
  // If the queue fails, the 15-minute schedule still covers the alert.
  await (spec.kind === "reminder" ? queueReminder(routine) : queueTick()).catch((err) =>
    console.warn(`[alerts] queue send failed: ${String((err as Error).message ?? err).slice(0, 200)}`),
  );
  return c.json({ alert: view(routine) });
});

notify.post("/alerts/remove", async (c) => {
  const found = await device(c);
  const id = Number(found?.body.id);
  if (!found || !Number.isSafeInteger(id)) return c.json({ error: "Bad request." }, 400);
  return (await removeRoutine(found.id, id)) ? c.json({ ok: true }) : c.json({ error: "No such alert." }, 404);
});

/** Checks this device's alerts now, instead of waiting for the next scheduled run. */
notify.post("/check", async (c) => {
  const found = await device(c);
  if (!found?.known) return c.json({ error: "Turn on notifications first." }, 404);
  const result = await runRoutines({ deviceId: found.id });
  return c.json({ checked: result.checked, sent: result.sent });
});

/** Local development only: checks every device now. */
notify.post("/run", async (c) => {
  if (process.env.VERCEL) return c.json({ error: "Not found." }, 404);
  return c.json(await runRoutines());
});
