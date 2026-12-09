import {
  ChannelsClient,
  PluginExecutionError,
  PluginTransportError,
} from "@openzeppelin/relayer-plugin-channels";
import type { NetworkEnv } from "../env.js";
import { type FeePayer, RelayError, type RelayReceipt, type RelayRequest } from "./types.js";

/**
 * Codes that mean "Channels did not send this", so another fee payer may send it.
 * A timeout is not one of them: Channels may have sent the transaction, and sending the same
 * signed call again fails with Error(Auth, ExistingValue) or, worse, hides that it landed.
 */
const CAPACITY_CODES = new Set(["FEE_LIMIT_EXCEEDED", "POOL_CAPACITY", "NO_CHANNELS_CONFIGURED", "DAILY_CAPACITY", "CHANNELS_DOWN"]);

/**
 * The hosted service's global rate limit, shared by all its mainnet users (a token bucket in front of
 * the service). It answers 429 "Daily transaction capacity reached" with retry-after 60 while empty.
 */
const DAILY_CAPACITY = /capacity reached|too many requests|missing success field/i;

function errorCode(err: unknown): string | undefined {
  const details = (err as { errorDetails?: { code?: unknown } }).errorDetails;
  return typeof details?.code === "string" ? details.code : undefined;
}

/** True when the fallback fee payer should try the same request. */
export function isCapacityError(err: unknown): boolean {
  return err instanceof RelayError && CAPACITY_CODES.has(err.code);
}

export class ChannelsFeePayer implements FeePayer {
  readonly name = "channels" as const;
  private client?: ChannelsClient;

  constructor(private readonly network: NetworkEnv) {}

  private get channels(): ChannelsClient {
    if (!this.network.channelsApiKey) {
      throw new RelayError(`The ${this.network.config.name} relayer is not set up.`, "RELAYER_NOT_CONFIGURED", 503);
    }
    this.client ??= new ChannelsClient({
      baseUrl: this.network.channelsBaseUrl,
      apiKey: this.network.channelsApiKey,
      timeout: 120_000,
    });
    return this.client;
  }

  async submit(request: RelayRequest): Promise<RelayReceipt> {
    try {
      const result =
        request.kind === "func-auth"
          ? await this.channels.submitSorobanTransaction({ func: request.func, auth: request.auth })
          : await this.channels.submitTransaction({ xdr: request.xdr });
      if (!result.hash) {
        throw new RelayError("Channels returned no transaction hash", "NO_HASH", 502, result);
      }
      return {
        hash: result.hash,
        status: result.status ?? "unknown",
        transactionId: result.transactionId ?? undefined,
        via: this.name,
      };
    } catch (err) {
      if (err instanceof RelayError) throw err;
      // The daily quota shows up as a 429 body that the client may not recognize.
      const text = `${err instanceof Error ? err.message : String(err)} ${JSON.stringify((err as { errorDetails?: unknown }).errorDetails ?? "")}`;
      if (DAILY_CAPACITY.test(text)) {
        throw new RelayError(
          "The fee sponsor reached its daily limit. Try again later.",
          "DAILY_CAPACITY",
          429,
          (err as { errorDetails?: unknown }).errorDetails,
        );
      }
      if (err instanceof PluginExecutionError) {
        const code = errorCode(err) ?? "CHANNELS_REJECTED";
        throw new RelayError(err.message, code, code === "FEE_LIMIT_EXCEEDED" ? 429 : 400, err.errorDetails);
      }
      if (err instanceof PluginTransportError) {
        // 502 or 503 from the gateway: the service did not take the request. Anything else,
        // such as a timeout, leaves the outcome unknown.
        const down = err.statusCode === 502 || err.statusCode === 503;
        const code = errorCode(err) ?? (down ? "CHANNELS_DOWN" : "CHANNELS_UNKNOWN");
        const status = err.statusCode && err.statusCode < 500 ? err.statusCode : down ? 503 : 504;
        throw new RelayError(err.message, code, status, err.errorDetails);
      }
      throw new RelayError(err instanceof Error ? err.message : String(err), "CHANNELS_UNKNOWN", 504);
    }
  }
}
