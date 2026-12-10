/**
 * The launch animation, when Woxie opens from the Home Screen: the ring is already there (the
 * launch image and the #launch element in index.html), the 27 voxels of the cube drop in, the dot
 * lands, and the app shows. About a second. A tap skips it.
 *
 * Not played inside a browser or a wallet app, with "Reduce Motion" on, or on the very first
 * start, where the onboarding intro plays instead. If this file never runs, index.html hides
 * #launch on its own after a few seconds.
 */
import { isStandalone } from "../notify/homeScreen";
import { DOT, type Placed, core } from "./voxels";

const INTRO_PLAYED_KEY = "aw:intro-played";
const STAGGER_MS = 11;
const DOT_DELAY_MS = 560;
const HOLD_MS = 830;
const FADE_MS = 220;
const SVG_NS = "http://www.w3.org/2000/svg";

function introPlayed(): boolean {
  try {
    return localStorage.getItem(INTRO_PLAYED_KEY) !== null;
  } catch {
    return true;
  }
}

function drop(group: Element | null, id: string, cubes: (Placed & { delay: number })[]): void {
  if (!group) return;
  for (const cube of cubes) {
    const use = document.createElementNS(SVG_NS, "use");
    use.setAttribute("href", `#${id}`);
    use.setAttribute("x", String(cube.x));
    use.setAttribute("y", String(cube.y));
    use.setAttribute("class", "drop");
    use.style.setProperty("--d", `${cube.delay}ms`);
    group.appendChild(use);
  }
}

function play(launch: HTMLElement): void {
  drop(
    launch.querySelector("#launch-core"),
    "vx-core",
    core().map((voxel) => ({ ...voxel, delay: voxel.drop * STAGGER_MS })),
  );
  drop(launch.querySelector("#launch-dot"), "vx-dot", [{ ...DOT, delay: DOT_DELAY_MS }]);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    launch.classList.add("done");
    setTimeout(() => launch.remove(), FADE_MS + 60);
  };
  setTimeout(finish, HOLD_MS);
  launch.addEventListener("pointerdown", finish, { once: true });
}

const launch = document.getElementById("launch");
if (launch) {
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  if (!isStandalone() || reduced || !introPlayed()) {
    launch.remove();
  } else {
    try {
      play(launch);
    } catch {
      launch.remove();
    }
  }
}
