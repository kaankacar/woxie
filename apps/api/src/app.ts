import { Hono } from "hono";
import { agent } from "./agent/route.js";
import { apps } from "./apps/route.js";
import { rateLimit } from "./limit.js";
import { notify } from "./notify/route.js";
import { relay } from "./relay/route.js";
import { tractor } from "./tractor/route.js";

const TEN_MINUTES = 10 * 60_000;
/** Every route below lives under a network: /api/testnet/... or /api/mainnet/... */
const NET = "/:network{testnet|mainnet}";

export const app = new Hono().basePath("/api");

app.get("/health", (c) => c.json({ ok: true }));

// Spending endpoints get a brake. Reads stay open.
// An agent run is several model calls and several transactions, so the limits leave room for that.
app.post(`${NET}/relay`, rateLimit({ limit: 90, windowMs: TEN_MINUTES }));
app.post(`${NET}/agent`, rateLimit({ limit: 150, windowMs: TEN_MINUTES }));
app.post(`${NET}/apps`, rateLimit({ limit: 10, windowMs: TEN_MINUTES }));
app.post(`${NET}/tractor/*`, rateLimit({ limit: 20, windowMs: TEN_MINUTES }));
// Notifications are not tied to a network. A test or a check sends a push, so they get a tighter brake.
app.post("/notify/test", rateLimit({ limit: 10, windowMs: TEN_MINUTES }));
app.post("/notify/check", rateLimit({ limit: 20, windowMs: TEN_MINUTES }));
app.post("/notify/*", rateLimit({ limit: 120, windowMs: TEN_MINUTES }));

app.route(`${NET}/relay`, relay);
app.route(`${NET}/apps`, apps);
app.route(`${NET}/agent`, agent);
app.route(`${NET}/tractor`, tractor);
app.route("/notify", notify);
