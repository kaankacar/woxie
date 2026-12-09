import { Link, useLocation } from "wouter";
import { useSession } from "../agent/session";
import { Icon, type IconName } from "./Icon";

const TABS: { href: string; label: string; icon: IconName }[] = [
  { href: "/", label: "Home", icon: "home" },
  { href: "/apps", label: "Apps", icon: "apps" },
  { href: "/agent", label: "Agent", icon: "agent" },
  { href: "/activity", label: "Activity", icon: "activity" },
];

/** The bottom tab bar of the main screens. A dot on Agent while it works. */
export function TabBar() {
  const [location] = useLocation();
  const busy = useSession((state) => state.busy);
  return (
    <nav className="tabbar" aria-label="Main">
      {TABS.map((tab) => {
        const active = tab.href === "/" ? location === "/" : location.startsWith(tab.href);
        return (
          <Link key={tab.href} href={tab.href} className="tab" aria-current={active ? "page" : undefined}>
            <span className="tab-icon">
              <Icon name={tab.icon} />
              {tab.href === "/agent" && busy ? <i className="tab-dot" aria-label="working" /> : null}
            </span>
            <span>{tab.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
