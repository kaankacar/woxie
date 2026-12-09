import { formatXlm, isFreeApp } from "@agent-wallet/core";
import { Link } from "wouter";
import { KALE_FARM } from "../apps/kale";
import { Icon } from "../components/Icon";
import { APP_NAME } from "../config";
import { periodText } from "../format";
import { type InstalledView, useWallet } from "../wallet/store";

const SEEN_KEY = "woxie:agent-seen";

/** Remembers that the user opened the agent, so the home screen stops pointing at it. */
export function markAgentSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // Storage can be blocked. The home card then stays, which is harmless.
  }
}

export function agentSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

/** The apps the agent can use on this device now. */
export function usableApps(installed: InstalledView[]): InstalledView[] {
  return installed.filter((view) => view.manifest && view.usableHere && (view.expiresInDays ?? 1) > 0);
}

/** What the agent can do in one app, in one line. Every figure comes from the manifest. */
function appLine(view: InstalledView): string {
  const manifest = view.manifest!;
  if (KALE_FARM !== null && manifest.contracts.includes(KALE_FARM)) {
    return "Farm KALE for you, on this phone or in the cloud while your phone is locked. Free.";
  }
  const description = manifest.description ?? "";
  // Many free apps say so in their description already.
  const limit = isFreeApp(manifest)
    ? /\bfree\b/i.test(description)
      ? ""
      : "Free."
    : `Up to ${formatXlm(BigInt(manifest.limit.amount))} XLM ${periodText(manifest.limit.periodDays)}.`;
  return `${description} ${limit}`.trim();
}

/** The agent's first message: what it can do here, before the user types anything. */
export function AgentIntro({ onAsk }: { onAsk: (text: string) => void }) {
  const installed = useWallet((state) => state.installed);
  const apps = usableApps(installed);
  const examples = apps.flatMap((view) => view.manifest!.examples?.slice(0, 2) ?? []).slice(0, 5);
  const chips = [...examples, ...(apps.length > 0 ? ["What's my balance?"] : []), "Tell me when XLM is above $0.15"];

  return (
    <section className="agent-empty" aria-label="What the agent can do">
      <div className="agent-mark" aria-hidden="true">
        <Icon name="agent" size={30} />
      </div>
      <h2>Hi, I'm your agent</h2>
      <p className="lede">Tell me what to do in your own words, in any language. I act only inside the apps you installed.</p>

      {apps.length > 0 ? (
        <>
          <p className="section-label intro-label">In your apps I can</p>
          <ul className="intro-apps">
            {apps.map((view) => (
              <li key={view.app.idPrefix}>
                <span className="intro-icon" aria-hidden="true">
                  {view.manifest!.icon ?? "•"}
                </span>
                <span>
                  <b>{view.manifest!.name}</b>
                  {appLine(view)}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="intro-none">
          You have no apps yet. I can still watch prices and remind you. To act for you, I need an app.
          <Link href="/apps" className="btn btn-primary">
            Browse apps
          </Link>
        </p>
      )}

      {chips.length > 0 ? (
        <>
          <p className="section-label intro-label">Try</p>
          <div className="chips">
            {chips.map((text) => (
              <button key={text} className="chip" onClick={() => onAsk(text)}>
                {text}
              </button>
            ))}
          </div>
        </>
      ) : null}

      <p className="section-label intro-label">How it works</p>
      <ul className="intro-rules">
        <li>I can do several steps in one go, like "do it three times".</li>
        <li>Inside an app's limit I act right away. Your account checks every step onchain.</li>
        <li>If a step goes over a limit, your account blocks it. You can approve it yourself.</li>
        <li>I can't send money outside your apps, raise a limit, or install apps. That stays with you.</li>
        <li>I can watch prices and remind you of things. You get a notification on this device, even when {APP_NAME} is closed.</li>
        <li>I can also answer questions, like your balance or what is in an app. I never see your keys.</li>
      </ul>

    </section>
  );
}
