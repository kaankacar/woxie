import {
  type Allowance,
  type AppManifest,
  ChainError,
  type InstallPlan,
  type InstalledApp,
  LEDGERS_PER_DAY,
  OWNER_RULE_ID,
  type Simulation,
  addRuleArgs,
  addRulesArgs,
  buildInstallPlan,
  formatXlm,
  installedApps,
  matchesManifest,
  readAllowance,
  readRules,
  removeRuleArgs,
  removeRulesArgs,
} from "@agent-wallet/core";
import { contract } from "@stellar/stellar-sdk";
import { create } from "zustand";
import { NETWORK } from "../config";
import { switchNetwork } from "../network";
import { type OwnerKind, forgetSessionKey, sessionKey } from "../signer";
import { logInWithWallet } from "../wallets/connection";
import type { WalletId } from "../wallets/providers";
import { type ActivityItem, addActivity, clearActivity, lastSeenBalance, loadActivity, rememberBalance } from "./activity";
import { api, chain, chooseOwner, dep, owner, policies, reservedContracts } from "./services";

/** An installed app, joined with what the wallet knows about it. */
export interface InstalledView {
  app: InstalledApp;
  /** Null when the registry no longer lists this app. It can still be removed. */
  manifest: AppManifest | null;
  allowance: Allowance | null;
  /** Days until the permission stops working. Zero or less means it has expired. */
  expiresInDays: number | null;
  /** False when the rules belong to another device's agent key. */
  usableHere: boolean;
}

interface WalletState {
  status: "booting" | "onboarding" | "ready";
  account: string | null;
  balance: bigint | null;
  catalog: AppManifest[];
  installed: InstalledView[];
  activity: ActivityItem[];
  /** What the wallet is doing right now, in plain words. Null when idle. */
  working: string | null;
  error: string | null;

  boot(): Promise<void>;
  /** Logs in with Varial or LOBSTR. The app moves to the network that wallet is on. */
  loginWithWallet(id: WalletId): Promise<void>;
  /** Opens or makes the account for an owner of the given kind. */
  createWallet(kind: OwnerKind): Promise<void>;
  recoverWallet(): Promise<void>;
  refresh(): Promise<void>;
  refreshBalance(): Promise<void>;
  /** Testnet only: asks Friendbot to send test XLM to this wallet. */
  getTestFunds(): Promise<void>;
  planInstall(manifest: AppManifest): Promise<InstallPlan>;
  install(plan: InstallPlan): Promise<void>;
  uninstall(view: InstalledView): Promise<void>;
  log(item: Omit<ActivityItem, "id" | "at">): void;
  forget(): Promise<void>;
  clearError(): void;
}

/** Has the owner authorize a simulated call and send it. Passkey: a prompt. Wallet: one transaction to approve. */
export const ownerSend = async (sim: Simulation) => (await owner()).send(sim);

/** Set while the page reloads onto the wallet's network, so the login continues after the reload. */
const RESUME_LOGIN_KEY = "aw:resume-login";
export const clearResumeLogin = () => localStorage.removeItem(RESUME_LOGIN_KEY);

export function plainError(err: unknown): string {
  if (err instanceof ChainError) return err.message;
  // Wallet extensions reject with plain objects, not Error instances.
  if (err && typeof err === "object" && !(err instanceof Error) && typeof (err as { message?: unknown }).message === "string") {
    const message = (err as { message: string }).message;
    return /reject|declin|denied|cancel/i.test(message) ? "Cancelled." : message;
  }
  if (err instanceof Error) {
    // A cancelled passkey prompt is not an error worth shouting about.
    if (err.name === "NotAllowedError" || /cancel|abort|not allowed/i.test(err.message)) return "Cancelled.";
    return err.message;
  }
  return "Something went wrong.";
}

const sameKey = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/**
 * Refuses a contract that looks like a token. An app rule on a token would let the
 * agent key move that token with no limit, so tokens are only ever reached through
 * the pay rule and its spending-limit policy.
 */
async function assertNotToken(contractId: string): Promise<void> {
  let functions: string[];
  try {
    const client = await contract.Client.from({ contractId, rpcUrl: NETWORK.rpcUrl, networkPassphrase: NETWORK.passphrase });
    functions = client.spec.funcs().map((fn) => fn.name.toString());
  } catch {
    throw new Error("This app's contract can't be inspected, so it can't be installed.");
  }
  if (functions.includes("transfer") && functions.includes("balance")) {
    throw new Error("This app lists a token contract. Apps can't get direct control of a token.");
  }
}

export const useWallet = create<WalletState>((set, get) => ({
  status: "booting",
  account: null,
  balance: null,
  catalog: [],
  installed: [],
  activity: [],
  working: null,
  error: null,

  clearError: () => set({ error: null }),

  log(item) {
    const { account } = get();
    if (account) set({ activity: addActivity(account, item) });
  },

  async boot() {
    if (localStorage.getItem(RESUME_LOGIN_KEY)) {
      // The page was reloaded onto the wallet's network in the middle of a login. Finish it.
      clearResumeLogin();
      set({ status: "onboarding" });
      void get().createWallet("wallet");
      return;
    }
    try {
      const session = await (await owner()).restore();
      if (!session) return set({ status: "onboarding" });
      set({ status: "ready", account: session.account, activity: loadActivity(session.account) });
      void get().refresh();
    } catch {
      set({ status: "onboarding" });
    }
  },

  async loginWithWallet(id) {
    set({ working: "Connecting your wallet…", error: null });
    try {
      const session = await logInWithWallet(id);
      if (session.network !== NETWORK.id) {
        // The app follows the wallet. Each network has its own account, so start again on that network.
        localStorage.setItem(RESUME_LOGIN_KEY, "1");
        switchNetwork(session.network, false);
        return;
      }
    } catch (err) {
      set({ error: plainError(err), working: null });
      return;
    }
    await get().createWallet("wallet");
  },

  async createWallet(kind) {
    set({ working: kind === "wallet" ? "Connecting your wallet…" : "Creating your wallet…", error: null });
    try {
      const created = await (await chooseOwner(kind)).create();
      await sessionKey();
      // A wallet login can open an account that already exists. Only a new one starts at zero.
      const isNew = created.hash !== undefined;
      if (isNew) rememberBalance(created.account, 0n);
      set({
        status: "ready",
        account: created.account,
        balance: isNew ? 0n : null,
        activity: isNew
          ? addActivity(created.account, { kind: "created", text: "Wallet created", hash: created.hash })
          : loadActivity(created.account),
      });
      void get().refresh();
    } catch (err) {
      set({ error: plainError(err) });
    } finally {
      set({ working: null });
    }
  },

  async recoverWallet() {
    set({ working: "Looking for your wallet…", error: null });
    try {
      const session = await (await chooseOwner("passkey")).recover();
      if (!session) throw new Error("No wallet was found for that passkey.");
      set({ status: "ready", account: session.account, activity: loadActivity(session.account) });
      void get().refresh();
    } catch (err) {
      set({ error: plainError(err) });
    } finally {
      set({ working: null });
    }
  },

  async refreshBalance() {
    const { account } = get();
    if (!account) return;
    const balance = await chain.xlmBalance(account);
    const before = lastSeenBalance(account);
    if (before !== null && balance > before) {
      const delta = balance - before;
      set({ activity: addActivity(account, { kind: "received", text: "Received", amount: delta.toString() }) });
    }
    rememberBalance(account, balance);
    set({ balance });
  },

  async getTestFunds() {
    const { account } = get();
    if (!account || !NETWORK.friendbotUrl) return;
    set({ working: "Asking Friendbot for test XLM…", error: null });
    try {
      const response = await fetch(`${NETWORK.friendbotUrl}?addr=${account}`);
      if (!response.ok) throw new Error("Friendbot could not send test XLM right now. Try again in a minute.");
      await get().refreshBalance();
    } catch (err) {
      set({ error: plainError(err) });
    } finally {
      set({ working: null });
    }
  },

  async refresh() {
    const { account } = get();
    if (!account) return;
    try {
      const [, catalog, rules, latestLedger, key] = await Promise.all([
        get().refreshBalance(),
        api<{ apps: AppManifest[] }>("/apps").then((r) => r.apps).catch(() => get().catalog),
        readRules(chain, account),
        chain.latestLedger(),
        sessionKey(),
      ]);
      const installed = await Promise.all(
        installedApps(rules).map(async (app): Promise<InstalledView> => {
          const manifest = catalog.find((candidate) => matchesManifest(app, candidate)) ?? null;
          const allowance = app.payRule
            ? await readAllowance(chain, policies().spendingLimit, account, app.payRule.id, latestLedger).catch(() => null)
            : null;
          return {
            app,
            manifest,
            allowance,
            expiresInDays: app.validUntil === null ? null : Math.ceil((app.validUntil - latestLedger) / LEDGERS_PER_DAY),
            usableHere: app.agentKeys.some((candidate) => sameKey(candidate, key.signer.key)),
          };
        }),
      );
      set({ catalog, installed });
    } catch (err) {
      console.warn("refresh failed", err);
    }
  },

  /** Builds what the owner will approve. Nothing is signed here. */
  async planInstall(manifest) {
    const { account } = get();
    if (!account) throw new Error("No wallet.");
    await Promise.all(manifest.contracts.map(assertNotToken));
    const [key, latestLedger] = await Promise.all([sessionKey(), chain.latestLedger()]);
    return buildInstallPlan({
      manifest,
      wallet: account,
      agent: key.signer,
      latestLedger,
      policies: policies(),
      reserved: reservedContracts(),
    });
  },

  async install(plan) {
    const { account } = get();
    if (!account) return;
    set({ working: `Installing ${plan.manifest.name}…`, error: null });
    try {
      let result: { hash: string };
      if (dep?.account === "stock") {
        // The stock account adds one rule per call. Each one is an owner approval.
        result = { hash: "" };
        for (const [index, rule] of plan.rules.entries()) {
          if (plan.rules.length > 1) set({ working: `Installing ${plan.manifest.name} (${index + 1} of ${plan.rules.length})…` });
          result = await ownerSend(await chain.simulate(account, "add_context_rule", addRuleArgs(rule)));
        }
      } else {
        result = await ownerSend(await chain.simulate(account, "add_context_rules", addRulesArgs(plan.rules)));
      }
      get().log({
        kind: "installed",
        text: plan.limit > 0n ? `Installed ${plan.manifest.name} · up to ${formatXlm(plan.limit)} XLM` : `Installed ${plan.manifest.name}`,
        hash: result.hash,
      });
      await get().refresh();
    } catch (err) {
      set({ error: plainError(err) });
      throw err;
    } finally {
      set({ working: null });
    }
  },

  async uninstall(view) {
    const { account } = get();
    if (!account) return;
    const name = view.manifest?.name ?? "app";
    // The owner rule is never part of an app, and the account refuses to remove it.
    const ids = view.app.ruleIds.filter((id) => id !== OWNER_RULE_ID);
    set({ working: `Removing ${name}…`, error: null });
    try {
      let result: { hash: string } = { hash: "" };
      if (dep?.account === "stock") {
        for (const id of ids) result = await ownerSend(await chain.simulate(account, "remove_context_rule", removeRuleArgs(id)));
      } else {
        result = await ownerSend(await chain.simulate(account, "remove_context_rules", removeRulesArgs(ids)));
      }
      get().log({ kind: "removed", text: `Removed ${name}`, hash: result.hash });
      await get().refresh();
    } catch (err) {
      set({ error: plainError(err) });
    } finally {
      set({ working: null });
    }
  },

  async forget() {
    const { account } = get();
    await (await owner()).forget();
    await forgetSessionKey();
    if (account) clearActivity(account);
    set({ status: "onboarding", account: null, balance: null, installed: [], activity: [] });
  },
}));
