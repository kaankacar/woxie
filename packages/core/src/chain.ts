import {
  Account,
  Asset,
  BASE_FEE,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { type AuthContext, authContexts, entryAddress } from "./auth.js";
import { toChainError } from "./errors.js";
import { AUTH_VALID_LEDGERS, NETWORKS, type NetworkConfig, SIMULATION_SOURCE } from "./network.js";
import type { FeePayer, RelayResult } from "./relayer.js";
import { address } from "./scval.js";

export interface Simulation {
  func: xdr.HostFunction;
  /** Auth entries the call needs, unsigned. */
  auth: xdr.SorobanAuthorizationEntry[];
  result: xdr.ScVal | undefined;
  latestLedger: number;
}

/** Signs one auth entry for the wallet. Receives the calls it covers and the expiration to use. */
export type EntrySigner = (
  entry: xdr.SorobanAuthorizationEntry,
  contexts: AuthContext[],
  expiration: number,
) => Promise<xdr.SorobanAuthorizationEntry>;

export interface ChainOptions {
  /** Defaults to testnet. */
  network?: NetworkConfig;
  /** Overrides the network's RPC endpoint. */
  rpcUrl?: string;
  feePayer: FeePayer;
  /** Source account for simulations. It never signs or pays. Defaults to the all-zero account. */
  simulationSource?: string;
}

/**
 * The wallet's one path to the chain: simulate, sign auth entries, relay.
 * The transaction source and the fee always belong to the relayer.
 */
export class Chain {
  readonly network: NetworkConfig;
  readonly server: rpc.Server;
  readonly networkPassphrase: string;
  private readonly feePayer: FeePayer;
  private readonly simulationSource: string;

  constructor(options: ChainOptions) {
    this.network = options.network ?? NETWORKS.testnet;
    this.server = new rpc.Server(options.rpcUrl ?? this.network.rpcUrl);
    this.networkPassphrase = this.network.passphrase;
    this.feePayer = options.feePayer;
    this.simulationSource = options.simulationSource ?? SIMULATION_SOURCE;
  }

  async latestLedger(): Promise<number> {
    return (await this.server.getLatestLedger()).sequence;
  }

  private draft(func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[]) {
    return new TransactionBuilder(new Account(this.simulationSource, "0"), {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(Operation.invokeHostFunction({ func, auth }))
      .setTimeout(60)
      .build();
  }

  /** Runs a host function without submitting it. With signed `auth`, the account's rules are enforced. */
  async simulateFunc(func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[] = []): Promise<Simulation> {
    const stage = auth.length > 0 ? "authorize" : "simulate";
    let sim: rpc.Api.SimulateTransactionResponse;
    try {
      sim = await this.server.simulateTransaction(this.draft(func, auth));
    } catch (err) {
      throw toChainError(stage, err);
    }
    if (rpc.Api.isSimulationError(sim)) throw toChainError(stage, sim.error, sim.events);
    return {
      func,
      auth: sim.result?.auth ?? [],
      result: sim.result?.retval,
      latestLedger: sim.latestLedger,
    };
  }

  static invokeFunc(contract: string, method: string, args: xdr.ScVal[]): xdr.HostFunction {
    return xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: address(contract).address,
        functionName: method,
        args,
      }),
    );
  }

  simulate(contract: string, method: string, args: xdr.ScVal[] = []): Promise<Simulation> {
    return this.simulateFunc(Chain.invokeFunc(contract, method, args));
  }

  /** Reads a contract view and converts the result to a native value. */
  async read<T = unknown>(contract: string, method: string, args: xdr.ScVal[] = []): Promise<T> {
    const sim = await this.simulate(contract, method, args);
    if (!sim.result) throw toChainError("simulate", `${method} returned nothing`);
    return scValToNative(sim.result) as T;
  }

  /**
   * Signs the wallet's auth entries of a simulated call and checks them against the
   * account's rules, without sending anything. A refusal by a rule or policy throws a
   * `ChainError` with the contract error code.
   */
  async authorize(sim: Simulation, wallet: string, sign: EntrySigner): Promise<xdr.SorobanAuthorizationEntry[]> {
    const expiration = sim.latestLedger + AUTH_VALID_LEDGERS;
    const signed: xdr.SorobanAuthorizationEntry[] = [];
    for (const entry of sim.auth) {
      if (entryAddress(entry) !== wallet) {
        throw toChainError("authorize", "This action needs a signature the wallet can't give.");
      }
      signed.push(await sign(entry, authContexts(entry), expiration));
    }
    // Enforcing simulation: runs __check_auth and every policy with the real signatures.
    await this.simulateFunc(sim.func, signed);
    return signed;
  }

  /** Signs, checks, then relays. Nothing is sent when the account refuses. */
  async authorizeAndRelay(sim: Simulation, wallet: string, sign: EntrySigner): Promise<RelayResult> {
    const signed = await this.authorize(sim, wallet, sign);
    try {
      return await this.feePayer.submit(sim.func, signed);
    } catch (err) {
      throw toChainError("relay", err);
    }
  }

  /** Simulates, signs, and relays one contract call made by the wallet. */
  async invoke(
    wallet: string,
    contract: string,
    method: string,
    args: xdr.ScVal[],
    sign: EntrySigner,
  ): Promise<RelayResult & { result: xdr.ScVal | undefined }> {
    const sim = await this.simulate(contract, method, args);
    const relayed = await this.authorizeAndRelay(sim, wallet, sign);
    return { ...relayed, result: sim.result };
  }

  /** Relays a call that needs no wallet signature (wallet deployment). */
  async relayRaw(func: xdr.HostFunction, auth: xdr.SorobanAuthorizationEntry[]): Promise<RelayResult> {
    try {
      return await this.feePayer.submit(func, auth);
    } catch (err) {
      throw toChainError("relay", err);
    }
  }

  /** Sponsors a transaction its source account already signed. Throws when the relayer can't. */
  async relaySigned(envelopeXdr: string): Promise<RelayResult> {
    try {
      return await this.feePayer.submitSigned(envelopeXdr);
    } catch (err) {
      throw toChainError("relay", err);
    }
  }

  /** The wasm hash a contract runs, in hex. Null when the contract does not exist. */
  async contractWasmHash(contract: string): Promise<string | null> {
    try {
      const entry = await this.server.getContractData(contract, xdr.ScVal.scvLedgerKeyContractInstance());
      const data = entry.val.type === "contractData" ? entry.val.contractData : null;
      const instance = data?.val.type === "scvContractInstance" ? data.val.instance : null;
      const executable = instance?.executable;
      return executable?.type === "contractExecutableWasm" ? executable.wasmHash.toXdr("hex") : null;
    } catch {
      return null;
    }
  }

  /** XLM balance of any address, in stroops. A contract with no balance entry has zero. */
  async xlmBalance(holder: string): Promise<bigint> {
    try {
      const response = await this.server.getSACBalance(holder, Asset.native(), this.networkPassphrase);
      return BigInt(response.balanceEntry?.amount ?? "0");
    } catch {
      // G accounts are not supported by getSACBalance. Fall back to the token contract.
      return this.read<bigint>(this.network.nativeToken, "balance", [address(holder)]);
    }
  }

  async waitForTransaction(hash: string, attempts = 30): Promise<rpc.Api.GetTransactionResponse> {
    return this.server.pollTransaction(hash, { attempts, sleepStrategy: () => 1000 });
  }
}
