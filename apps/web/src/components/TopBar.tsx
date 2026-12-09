import type { ReactNode } from "react";
import { Link } from "wouter";

/** Top bar of an inner screen: a way back, and at most one action. */
export function BackBar({ action, href = "/" }: { action?: ReactNode; href?: string }) {
  return (
    <header className="topbar">
      <Link href={href} className="link back">
        ← Back
      </Link>
      {action}
    </header>
  );
}
