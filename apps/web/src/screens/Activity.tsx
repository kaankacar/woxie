import { TabBar } from "../components/TabBar";
import { NETWORK } from "../config";
import { signedXlm } from "../format";
import type { ActivityItem } from "../wallet/activity";
import { useWallet } from "../wallet/store";

const ICONS: Record<ActivityItem["kind"], string> = {
  created: "✨",
  received: "↓",
  paid: "↗",
  installed: "＋",
  removed: "−",
  blocked: "⛔",
  app: "•",
};

function dayLabel(at: number, now = new Date()): string {
  const day = new Date(at);
  const startOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(day)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString([], { month: "short", day: "numeric", year: day.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

/** Everything this wallet did on this device, newest first, grouped by day. */
export function ActivityRows({ items }: { items: ActivityItem[] }) {
  return (
    <ul className="rows">
      {items.map((entry) => (
        <li key={entry.id} className="row">
          <span className="row-icon" aria-hidden="true">
            {entry.text.startsWith("KALE") ? "🥬" : ICONS[entry.kind]}
          </span>
          <span className="row-main">
            {entry.hash ? (
              <a href={NETWORK.explorerTx(entry.hash)} target="_blank" rel="noreferrer">
                {entry.text}
              </a>
            ) : (
              entry.text
            )}
            <small>{new Date(entry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small>
          </span>
          {entry.amount ? (
            <span className={`row-side${entry.amount.startsWith("-") ? "" : " plus"}`}>{signedXlm(entry.amount, entry.code)}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function Activity() {
  const activity = useWallet((state) => state.activity);
  const groups = new Map<string, ActivityItem[]>();
  for (const entry of activity) {
    const label = dayLabel(entry.at);
    groups.set(label, [...(groups.get(label) ?? []), entry]);
  }

  return (
    <main className="screen has-tabs">
      <header className="topbar">
        <h1 className="screen-title">Activity</h1>
      </header>
      {activity.length === 0 ? <p className="lede" style={{ marginTop: 24 }}>Nothing yet. Actions of you and your agent show up here.</p> : null}
      {[...groups.entries()].map(([label, items]) => (
        <section key={label} className="group">
          <p className="section-label">{label}</p>
          <ActivityRows items={items} />
        </section>
      ))}
      <p className="fine" style={{ marginTop: 32 }}>
        Kept on this device. Each link opens the transaction on stellar.expert.
      </p>
      <TabBar />
    </main>
  );
}
