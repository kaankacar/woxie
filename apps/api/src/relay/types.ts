/** A request to sponsor one transaction. Same wire format as smart-account-kit's RelayerClient. */
export type RelayRequest =
  | { kind: "func-auth"; func: string; auth: string[] }
  | { kind: "xdr"; xdr: string };

export interface RelayReceipt {
  hash: string;
  status: string;
  transactionId?: string;
  /** Which fee payer sent it. */
  via: "channels" | "fallback";
}

export class RelayError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly httpStatus = 400,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/**
 * Seam for fee payment. v1 has two sponsors (Channels, our own testnet pool).
 * A later implementation can charge the user's balance instead.
 */
export interface FeePayer {
  readonly name: RelayReceipt["via"];
  submit(request: RelayRequest): Promise<RelayReceipt>;
}
