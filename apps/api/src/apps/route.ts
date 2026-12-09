import { ManifestError, NETWORKS, type NetworkId, isNetworkId, validateManifest } from "@agent-wallet/core";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { appStore } from "./store.js";

const networkOf = (value: string | undefined): NetworkId => (isNetworkId(value) ? value : "testnet");

export const apps = new Hono();

apps.get("/", async (c) => c.json({ apps: await appStore(networkOf(c.req.param("network"))).list() }));

/** Open submission. Anyone can publish. Entries are stored as unverified. */
apps.post("/", bodyLimit({ maxSize: 8 * 1024 }), async (c) => {
  const network = networkOf(c.req.param("network"));
  // Mainnet lists only reviewed apps for now. Anyone can publish on testnet.
  if (network === "mainnet") return c.json({ error: "Publishing is open on testnet only." }, 403);
  const store = appStore(network);
  try {
    const manifest = validateManifest(await c.req.json().catch(() => null), new Date(), NETWORKS[network]);
    const added = await store.add(manifest);
    if (!added) return c.json({ error: "This app is already published.", app: await store.get(manifest.id) }, 409);
    return c.json({ app: { ...manifest, verified: false } }, 201);
  } catch (err) {
    if (err instanceof ManifestError) return c.json({ error: err.message }, 400);
    console.error("[apps] submit failed", err);
    return c.json({ error: "Could not publish the app." }, 500);
  }
});
