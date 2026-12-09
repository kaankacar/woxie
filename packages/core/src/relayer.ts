import type { xdr } from "@stellar/stellar-sdk";
import { ChainError, toChainError } from "./errors.js";

export interface RelayResult {
  hash: string;
  /** Which fee payer sent it: hosted Channels or our own testnet pool. */
  via?: string;
}

/**
 * Seam for fee payment. v1 sends everything to the backend relayer, which sponsors the fee.
 * A later implementation can pay from the user's balance (OpenZeppelin Fee Abstraction).
 */
export interface FeePayer {
  submit(func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[]): Promise<RelayResult>;
  /** Sponsors a transaction that its source account already signed, with a fee bump. */
  submitSigned(envelopeXdr: string): Promise<RelayResult>;
}

/** Sends `{ func, auth }` to the backend relayer proxy. The user never pays or sees a fee. */
export class SponsoredRelayer implements FeePayer {
  constructor(
    private readonly url: string,
    private readonly fetcher: typeof fetch = (...args) => fetch(...args),
  ) {}

  submit(func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[]): Promise<RelayResult> {
    return this.post({ func: func.toXdr("base64"), auth: auth.map((entry) => entry.toXdr("base64")) });
  }

  submitSigned(envelopeXdr: string): Promise<RelayResult> {
    return this.post({ xdr: envelopeXdr });
  }

  private async post(payload: unknown): Promise<RelayResult> {
    let response: Response;
    try {
      response = await this.fetcher(this.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      throw new ChainError("Can't reach the relayer.", "relay", undefined, undefined, String(err));
    }
    const body = (await response.json().catch(() => null)) as {
      success?: boolean;
      message?: string;
      code?: string;
      data?: { hash?: string; via?: string; details?: unknown };
    } | null;
    if (!response.ok || !body?.success || !body.data?.hash) {
      const detail = JSON.stringify(body?.data?.details ?? "");
      throw toChainError("relay", `${body?.message ?? `Relayer answered ${response.status}`} ${detail}`);
    }
    return { hash: body.data.hash, via: body.data.via };
  }
}
