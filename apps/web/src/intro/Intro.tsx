import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { IntroStill } from "./IntroStill";

const PLAYED_KEY = "aw:intro-played";
/** If the 3D code is not ready by then, the still stays. The intro never holds anything up. */
const LOAD_BUDGET_MS = 1_500;

const loadScene = () => import("./IntroScene");
const IntroScene = lazy(loadScene);

function shouldPlay(): boolean {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  try {
    return localStorage.getItem(PLAYED_KEY) === null;
  } catch {
    return false;
  }
}

/**
 * The one spectacular moment: a 3D sequence under three seconds, played once.
 * It sits behind the onboarding buttons, so the first tap is never delayed.
 * A tap on it skips to the last frame.
 */
export function Intro() {
  const [mode, setMode] = useState<"still" | "loading" | "playing">(() => (shouldPlay() ? "loading" : "still"));
  const clock = useRef(0);

  useEffect(() => {
    if (mode !== "loading") return;
    let cancelled = false;
    const giveUp = setTimeout(() => {
      cancelled = true;
      setMode("still");
    }, LOAD_BUDGET_MS);
    void loadScene()
      .then(() => {
        clearTimeout(giveUp);
        if (!cancelled) setMode("playing");
      })
      .catch(() => setMode("still"));
    return () => {
      cancelled = true;
      clearTimeout(giveUp);
    };
  }, [mode]);

  const markPlayed = () => {
    try {
      localStorage.setItem(PLAYED_KEY, "1");
    } catch {
      // Private mode. The intro plays again next time, which is fine.
    }
  };

  return (
    <div className="hero" onClick={() => (clock.current = 1_000)} aria-hidden={mode === "playing"}>
      {mode === "playing" ? (
        <Suspense fallback={<IntroStill />}>
          <IntroScene clock={clock} onDone={markPlayed} />
        </Suspense>
      ) : (
        <IntroStill />
      )}
    </div>
  );
}
