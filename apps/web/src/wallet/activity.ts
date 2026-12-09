/** One line of recent activity. Kept on this device. */
export interface ActivityItem {
  id: string;
  kind: "created" | "received" | "paid" | "installed" | "removed" | "blocked" | "app";
  text: string;
  /** Signed stroops, when money moved. */
  amount?: string;
  /** Token of `amount`. XLM when not set. */
  code?: string;
  hash?: string;
  at: number;
}

const MAX_ITEMS = 50;
const key = (account: string) => `aw:activity:${account}`;
const balanceKey = (account: string) => `aw:balance:${account}`;

export function loadActivity(account: string): ActivityItem[] {
  try {
    return JSON.parse(localStorage.getItem(key(account)) ?? "[]") as ActivityItem[];
  } catch {
    return [];
  }
}

export function addActivity(account: string, item: Omit<ActivityItem, "id" | "at">): ActivityItem[] {
  const next = [{ ...item, id: crypto.randomUUID(), at: Date.now() }, ...loadActivity(account)].slice(0, MAX_ITEMS);
  localStorage.setItem(key(account), JSON.stringify(next));
  return next;
}

/** The balance this device last saw. Lets the wallet notice money that arrived from outside. */
export function lastSeenBalance(account: string): bigint | null {
  const stored = localStorage.getItem(balanceKey(account));
  return stored === null ? null : BigInt(stored);
}

export function rememberBalance(account: string, balance: bigint): void {
  localStorage.setItem(balanceKey(account), balance.toString());
}

export function clearActivity(account: string): void {
  localStorage.removeItem(key(account));
  localStorage.removeItem(balanceKey(account));
}
