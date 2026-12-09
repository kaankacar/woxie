import {
  BASE_FEE,
  Keypair,
  Operation,
  Transaction,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import type { NetworkEnv } from "../env.js";
import { type FeePayer, RelayError, type RelayReceipt, type RelayRequest } from "./types.js";

const POLL_ATTEMPTS = 40;
const POLL_INTERVAL_MS = 1_000;
const MAX_FEE_BUMP_STROOPS = 10_000_000; // 1 XLM cap per transaction
/** Highest inclusion fee this payer bids: 0.005 XLM. Mainnet surge pricing refuses the base fee. */
const MAX_INCLUSION_STROOPS = 50_000;
/** The network's answer when the bid is too low (txINSUFFICIENT_FEE). */
const INSUFFICIENT_FEE = "txInsufficientFee";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Our own fee payer: a pool of accounts we fund (Friendbot on testnet, real XLM on mainnet).
 * It takes over when hosted Channels has no budget or capacity left.
 */
export class FallbackFeePayer implements FeePayer {
  readonly name = "fallback" as const;
  private readonly server: rpc.Server;
  private next = 0;
  /** One transaction at a time per account, so sequence numbers never collide in this process. */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(private readonly network: NetworkEnv) {
    this.server = new rpc.Server(network.rpcUrl);
  }

  get isConfigured(): boolean {
    return this.network.fallbackFeePayers.length > 0;
  }

  private pick(): Keypair {
    const secrets = this.network.fallbackFeePayers;
    if (secrets.length === 0) {
      throw new RelayError("No fallback fee payer is configured", "NO_FALLBACK", 503);
    }
    const secret = secrets[this.next % secrets.length];
    this.next += 1;
    return Keypair.fromSecret(secret);
  }

  private async withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    this.locks.set(key, run);
    return run;
  }

  async submit(request: RelayRequest): Promise<RelayReceipt> {
    const payer = this.pick();
    return this.withLock(payer.publicKey(), async () => {
      const send = (bid: number) =>
        request.kind === "func-auth"
          ? this.sendFuncAuth(payer, request.func, request.auth, bid)
          : this.sendFeeBump(payer, request.xdr, bid);
      let hash: string;
      try {
        hash = await send(await this.inclusionFee());
      } catch (err) {
        // Surge pricing moved past the bid. Try once more at the highest bid.
        if (!(err instanceof RelayError && err.code === "FEE_TOO_LOW")) throw err;
        hash = await send(MAX_INCLUSION_STROOPS);
      }
      return { hash, status: "confirmed", via: this.name };
    });
  }

  /** What the network asks for inclusion now (90th percentile of recent Soroban bids), within our cap. */
  private async inclusionFee(): Promise<number> {
    try {
      const stats = await this.server.getFeeStats();
      const p90 = Number(stats.sorobanInclusionFee.p90);
      return Math.min(Math.max(Number.isFinite(p90) ? p90 : 0, Number(BASE_FEE)), MAX_INCLUSION_STROOPS);
    } catch {
      return Number(BASE_FEE);
    }
  }

  /** Builds the transaction around the caller's signed auth entries. The pool account is the source. */
  private async sendFuncAuth(payer: Keypair, func: string, auth: string[], bid: number): Promise<string> {
    let operation: xdr.Operation;
    let hostFunction: xdr.HostFunction;
    try {
      hostFunction = xdr.HostFunction.fromXdr(func, "base64");
      operation = Operation.invokeHostFunction({
        func: hostFunction,
        auth: auth.map((entry) => xdr.SorobanAuthorizationEntry.fromXdr(entry, "base64")),
      });
    } catch (err) {
      throw new RelayError("Invalid func or auth XDR", "INVALID_XDR", 400, String(err));
    }
    // On mainnet this payer spends real XLM. Creating a wallet costs about 0.15 XLM and anyone with
    // the link can ask for one, so wallets are created only through Channels.
    // FALLBACK_PAYS_WALLET_CREATION=1 lifts this for a local test run only. Never set it on the server.
    if (
      this.network.id === "mainnet" &&
      hostFunction.type !== "hostFunctionTypeInvokeContract" &&
      process.env.FALLBACK_PAYS_WALLET_CREATION !== "1"
    ) {
      throw new RelayError("The fee sponsor reached its daily limit. Try again later.", "DAILY_CAPACITY", 429);
    }

    const source = await this.server.getAccount(payer.publicKey());
    const draft = new TransactionBuilder(source, {
      // The resource fee is added by prepareTransaction. This is the inclusion bid.
      fee: String(bid),
      networkPassphrase: this.network.config.passphrase,
    })
      .addOperation(operation)
      .setTimeout(60)
      .build();

    let prepared: Transaction;
    try {
      // Simulation runs __check_auth with the signed entries, so a policy rejection surfaces here.
      prepared = await this.server.prepareTransaction(draft);
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      // The same signed call already went out (its nonce is used). It must not be sent twice.
      if (/ExistingValue/.test(text)) throw new RelayError("This was already sent.", "ALREADY_SENT", 409, text);
      throw new RelayError(text, "SIMULATION_FAILED", 400);
    }
    prepared.sign(payer);
    return this.sendAndWait(prepared);
  }

  /** Wraps a signed transaction in a fee bump paid by the pool account. */
  private async sendFeeBump(payer: Keypair, envelope: string, bid: number): Promise<string> {
    let inner: Transaction;
    try {
      const parsed = TransactionBuilder.fromXdr(envelope, this.network.config.passphrase);
      if (!(parsed instanceof Transaction)) throw new Error("fee-bump envelopes are not accepted");
      inner = parsed;
    } catch (err) {
      throw new RelayError("Invalid transaction XDR", "INVALID_XDR", 400, String(err));
    }
    const fee = Math.min(Number(inner.fee) + bid, MAX_FEE_BUMP_STROOPS);
    const bump = TransactionBuilder.buildFeeBumpTransaction(payer, String(fee), inner, this.network.config.passphrase);
    bump.sign(payer);
    return this.sendAndWait(bump);
  }

  private async sendAndWait(tx: Parameters<rpc.Server["sendTransaction"]>[0]): Promise<string> {
    const sent = await this.server.sendTransaction(tx);
    if (sent.status === "ERROR") {
      const result = sent.errorResult;
      const code = result ? String((result.result as { switch?: () => { name?: string } }).switch?.().name ?? result.result.type ?? "") : "";
      if (code === INSUFFICIENT_FEE || /insufficientfee/i.test(code)) {
        throw new RelayError("The network is busy right now. Try again in a minute.", "FEE_TOO_LOW", 400, code);
      }
      // A plain reason for people. The raw result stays in the details for the log.
      const reason = /badSeq/i.test(code) ? "The network was busy. Try again." : /tooLate|tooEarly/i.test(code) ? "The transaction expired. Try again." : "The network refused the transaction. Try again in a minute.";
      throw new RelayError(reason, "SEND_FAILED", 400, { code, result: result?.toXdr("base64") });
    }
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
      const found = await this.server.getTransaction(sent.hash);
      if (found.status === rpc.Api.GetTransactionStatus.SUCCESS) return sent.hash;
      if (found.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new RelayError("The transaction failed onchain", "ONCHAIN_FAILED", 400, { hash: sent.hash });
      }
      await sleep(POLL_INTERVAL_MS);
    }
    throw new RelayError("Timed out waiting for the transaction", "WAIT_TIMEOUT", 504, { hash: sent.hash });
  }
}
