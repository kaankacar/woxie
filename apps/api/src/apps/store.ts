import { type AppManifest, NETWORKS, type NetworkId, deployment, isDeployed, manifestId } from "@agent-wallet/core";
import { JsonFile } from "../store/jsonFile.js";

/** Table shape: one row per manifest, keyed by its content hash. Ready to mirror an onchain registry. */
export interface AppStore {
  list(): Promise<AppManifest[]>;
  get(id: string): Promise<AppManifest | null>;
  /** Returns false when the manifest is already stored. */
  add(manifest: AppManifest): Promise<boolean>;
}

const MAX_APPS = 500;

/** Where the web app is served. The sample app's skill.md lives there. */
export const publicOrigin = () =>
  process.env.PUBLIC_ORIGIN ??
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : "http://localhost:5173");

/** An app the wallet lists on one network. Its contract address comes from the deployment record. */
interface Sample {
  slug: string;
  network: NetworkId;
  name: string;
  description: string;
  icon: string;
  category: "Games" | "Social" | "Savings" | "Earn";
  /** XLM the agent may pay the app per period. 0 means the app takes no payments. */
  limitXlm: number;
  periodDays: number;
  /** Requests the user can tap to ask the agent. */
  examples: string[];
}

const SAMPLES: Sample[] = [
  {
    slug: "kale-farm",
    network: "mainnet",
    name: "KALE Farm",
    description: "Farm KALE on Stellar. No stake needed and no cost: your phone does the work.",
    icon: "🥬",
    category: "Earn",
    limitXlm: 0,
    periodDays: 1,
    examples: ["Farm a round of KALE", "How does KALE farming work?"],
  },
  {
    slug: "savings-jar",
    network: "testnet",
    name: "Savings Jar",
    description: "Set XLM aside and take it back when you want.",
    icon: "🫙",
    category: "Savings",
    limitXlm: 20,
    periodDays: 1,
    examples: ["Save 5 XLM", "How much have I saved?"],
  },
  {
    slug: "guestbook",
    network: "testnet",
    name: "Ye Olde Guestbook",
    description: "The guestbook from the Stellar docs tutorial. Leave a message onchain. It is free.",
    icon: "📜",
    category: "Social",
    limitXlm: 0,
    periodDays: 1,
    examples: ['Sign the guestbook: "gm from Woxie"', "What is the newest message in the guestbook?"],
  },
  {
    slug: "daily-streak",
    network: "testnet",
    name: "Daily Streak",
    description: "Check in once a day and build a streak. It is free.",
    icon: "🔥",
    category: "Games",
    limitXlm: 0,
    periodDays: 1,
    examples: ["Check me in for today", "What is my streak?"],
  },
];

/** The apps that ship with the wallet on one network. They are the verified entries. */
export function sampleApps(network: NetworkId): AppManifest[] {
  if (!isDeployed(network)) return [];
  const deployed = deployment(network);
  const apps: AppManifest[] = [];
  for (const sample of SAMPLES) {
    const contract = sample.network === network ? deployed.apps?.[sample.slug] : null;
    if (!contract) continue;
    const body = {
      name: sample.name,
      contracts: [contract],
      skillUrl: `${publicOrigin()}/apps/${sample.slug}/skill.md`,
      limit: {
        token: NETWORKS[network].nativeToken,
        amount: (BigInt(sample.limitXlm) * 10_000_000n).toString(),
        periodDays: sample.periodDays,
      },
    };
    apps.push({
      id: manifestId(body),
      ...body,
      description: sample.description,
      verified: true,
      createdAt: deployed.deployedAt,
      icon: sample.icon,
      category: sample.category,
      examples: sample.examples,
    });
  }
  return apps;
}

/** Local file store, one file per network. Swap for a Postgres table (`apps`) on a hosted deployment. */
export class FileAppStore implements AppStore {
  private readonly file: JsonFile<AppManifest[]>;

  constructor(private readonly network: NetworkId) {
    this.file = new JsonFile<AppManifest[]>(`apps.${network}.json`, []);
  }

  async list(): Promise<AppManifest[]> {
    const submitted = await this.file.read();
    const samples = sampleApps(this.network);
    const sampleIds = new Set(samples.map((app) => app.id));
    return [...samples, ...submitted.filter((app) => !sampleIds.has(app.id))];
  }

  async get(id: string): Promise<AppManifest | null> {
    return (await this.list()).find((app) => app.id === id) ?? null;
  }

  add(manifest: AppManifest): Promise<boolean> {
    return this.file.update((apps) => {
      if (apps.length >= MAX_APPS) throw new Error("The app list is full.");
      const taken = sampleApps(this.network).some((app) => app.id === manifest.id);
      if (taken || apps.some((app) => app.id === manifest.id)) return false;
      // Open submissions are always stored as unverified, whatever the client sent.
      apps.push({ ...manifest, verified: false });
      return true;
    });
  }
}

const stores = new Map<NetworkId, AppStore>();
export function appStore(network: NetworkId): AppStore {
  let store = stores.get(network);
  if (!store) {
    store = new FileAppStore(network);
    stores.set(network, store);
  }
  return store;
}
