import { type FeePayer, type NetworkId, isNetworkId } from "@agent-wallet/core";
import { Hono } from "hono";
import { type NetworkEnv, networkEnv } from "../env.js";
import { ChannelsFeePayer, isCapacityError } from "./channels.js";
import { FallbackFeePayer } from "./fallback.js";
import { RelayError, type RelayReceipt, type RelayRequest } from "./types.js";

/** Fee payers of one network, made on first use. */
interface Relayer {
  network: NetworkEnv;
  channels: ChannelsFeePayer;
  fallback: FallbackFeePayer;
}

const relayers = new Map<NetworkId, Relayer>();
function relayerFor(id: NetworkId): Relayer {
  let relayer = relayers.get(id);
  if (!relayer) {
    const network = networkEnv(id);
    relayer = {
      network,
      channels: new ChannelsFeePayer(network),
      fallback: new FallbackFeePayer(network),
    };
    relayers.set(id, relayer);
  }
  return relayer;
}

function parse(body: unknown): RelayRequest {
  const input = (body ?? {}) as Record<string, unknown>;
  if (typeof input.xdr === "string" && input.xdr) return { kind: "xdr", xdr: input.xdr };
  if (
    typeof input.func === "string" &&
    Array.isArray(input.auth) &&
    input.auth.every((a) => typeof a === "string")
  ) {
    return { kind: "func-auth", func: input.func, auth: input.auth as string[] };
  }
  throw new RelayError("Send either `xdr` or `func` and `auth`", "INVALID_PARAMS", 400);
}

/** Channels first. On testnet our own fee payer takes over when Channels has no budget or capacity. */
async function sponsor({ network, channels, fallback }: Relayer, request: RelayRequest): Promise<RelayReceipt> {
  if (network.relayMode === "fallback") return fallback.submit(request);
  // A transaction signed in the user's wallet can wait minutes for approval. Channels only
  // takes transactions that expire within a minute, so our own fee payer wraps these when it exists.
  if (request.kind === "xdr" && fallback.isConfigured) return fallback.submit(request);
  try {
    return await channels.submit(request);
  } catch (err) {
    if (isCapacityError(err) && fallback.isConfigured) {
      console.warn(`[relay] Channels unavailable (${(err as RelayError).code}); using fallback fee payer`);
      return fallback.submit(request);
    }
    // Channels may read the chain from a node a ledger behind ours. Right after a rule was added
    // (an install), its check can't find the rule yet. The wallet already checked the signed call,
    // so wait one ledger and try again, then let our own fee payer send it.
    if (err instanceof RelayError && err.code === "SIMULATION_SIGNED_AUTH_VALIDATION_FAILED") {
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      try {
        return await channels.submit(request);
      } catch (again) {
        if (!fallback.isConfigured) throw again;
        console.warn("[relay] Channels still refuses the signed call; using fallback fee payer");
        return fallback.submit(request);
      }
    }
    throw err;
  }
}

/** The same fee payers, for code inside the backend (the cloud tractor). */
export function backendFeePayer(id: NetworkId): FeePayer {
  return {
    async submit(func, auth) {
      const receipt = await sponsor(relayerFor(id), {
        kind: "func-auth",
        func: func.toXdr("base64"),
        auth: auth.map((entry) => entry.toXdr("base64")),
      });
      return { hash: receipt.hash, via: receipt.via };
    },
    async submitSigned(xdr) {
      const receipt = await sponsor(relayerFor(id), { kind: "xdr", xdr });
      return { hash: receipt.hash, via: receipt.via };
    },
  };
}

const networkOf = (value: string | undefined): NetworkId => (isNetworkId(value) ? value : "testnet");

export const relay = new Hono();

relay.post("/", async (c) => {
  try {
    const relayer = relayerFor(networkOf(c.req.param("network")));
    const request = parse(await c.req.json().catch(() => null));
    const receipt = await sponsor(relayer, request);
    return c.json({
      success: true,
      data: { hash: receipt.hash, status: receipt.status, transactionId: receipt.transactionId, via: receipt.via },
    });
  } catch (err) {
    if (err instanceof RelayError) {
      // Keep the refusal in the server log. The client only shows a short message.
      console.warn(`[relay] ${c.req.param("network")} refused: ${err.code} ${err.message.slice(0, 300)} ${JSON.stringify(err.details ?? "").slice(0, 600)}`);
      return c.json(
        { success: false, code: err.code, message: err.message, data: { details: err.details } },
        err.httpStatus as 400,
      );
    }
    console.error("[relay] unexpected error", err);
    return c.json({ success: false, code: "INTERNAL", message: "Relay failed" }, 500);
  }
});
