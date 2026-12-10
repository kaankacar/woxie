/**
 * The Woxie mark in voxels: a dark cube of 3 × 3 × 3 voxels, a lime ring of small cubes around it,
 * and a lime dot on the ring. The same drawing is the iPhone launch image (scripts/launch-assets.ts)
 * and the first frame of the launch animation (launch.ts), so the two line up.
 *
 * Plain strings and numbers only: the build script runs this without a browser.
 * Coordinates are in the 512 × 512 box of public/icon.svg. Its hexagon is the cube's outline.
 */

const SQRT3 = Math.sqrt(3);
/** One core voxel: 1/3 of the cube's edge. Its edge on screen is 80 / 3 units. */
const UNIT = 80 / 3;
/** Front-bottom corner of the whole cube. */
const ORIGIN = { x: 256, y: 336 };

interface Faces {
  top: string;
  left: string;
  right: string;
}

const round = (value: number) => Math.round(value * 100) / 100;

/** The three visible faces of a cube with edge `edge`, its front-bottom corner at 0,0. */
function faces(edge: number): Faces {
  const ax = (edge * SQRT3) / 2;
  const ay = edge / 2;
  const p = (points: number[][]) => points.map(([x, y]) => `${round(x)},${round(y)}`).join(" ");
  return {
    left: p([[0, 0], [-ax, -ay], [-ax, -ay - edge], [0, -edge]]),
    right: p([[0, 0], [ax, -ay], [ax, -ay - edge], [0, -edge]]),
    top: p([[0, -edge], [ax, -ay - edge], [0, -2 * edge], [-ax, -ay - edge]]),
  };
}

function symbol(id: string, edge: number, colors: Faces, seam: number): string {
  const f = faces(edge);
  const stroke = `stroke="#0a0a0b" stroke-width="${seam}" stroke-linejoin="round"`;
  return (
    `<g id="${id}">` +
    `<polygon points="${f.left}" fill="${colors.left}" ${stroke}/>` +
    `<polygon points="${f.right}" fill="${colors.right}" ${stroke}/>` +
    `<polygon points="${f.top}" fill="${colors.top}" ${stroke}/>` +
    `</g>`
  );
}

const RING_EDGE = 11;
const DOT_EDGE = 21;

/** The cubes, defined once and placed with <use>. */
export const DEFS =
  "<defs>" +
  symbol("vx-core", UNIT, { top: "#f4f4f6", left: "#c6c6ce", right: "#8c8c96" }, 1.6) +
  symbol("vx-ring", RING_EDGE, { top: "#e6ff9a", left: "#c8ff3e", right: "#93c21f" }, 0.9) +
  symbol("vx-dot", DOT_EDGE, { top: "#f2ffc8", left: "#c8ff3e", right: "#a6d62f" }, 1.2) +
  "</defs>";

export interface Placed {
  x: number;
  y: number;
}

/** Where a cube's corner goes so that its outline is centred on x, y. */
const centred = (x: number, y: number, edge: number): Placed => ({ x: round(x), y: round(y + edge) });

const RING_CUBES = 44;

/** The ring: the ellipse of icon.svg (rx 176, ry 70), split into the half behind the cube and the half in front. */
export function ring(part: "back" | "front"): Placed[] {
  const cubes: Placed[] = [];
  for (let n = 0; n < RING_CUBES; n++) {
    const angle = (n / RING_CUBES) * Math.PI * 2;
    const x = 256 + 176 * Math.cos(angle);
    const y = 256 + 70 * Math.sin(angle);
    if ((y < 256) === (part === "back")) cubes.push(centred(x, y, RING_EDGE));
  }
  // Far cubes first, so near ones cover them.
  return cubes.sort((a, b) => a.y - b.y);
}

export interface CoreVoxel extends Placed {
  /** Position in the drop sequence: bottom layer first, back to front. */
  drop: number;
}

/** The 27 voxels of the cube, in drawing order (far to near), each with its place in the drop sequence. */
export function core(): CoreVoxel[] {
  const cells: { i: number; j: number; k: number }[] = [];
  for (let k = 0; k < 3; k++) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cells.push({ i, j, k });
  const ax = (UNIT * SQRT3) / 2;
  const ay = UNIT / 2;
  const dropOrder = [...cells].sort((a, b) => a.k - b.k || b.i + b.j - (a.i + a.j) || a.i - b.i);
  return cells
    .sort((a, b) => b.i + b.j - b.k - (a.i + a.j - a.k) || a.k - b.k)
    .map((cell) => ({
      x: round(ORIGIN.x + (cell.i - cell.j) * ax),
      y: round(ORIGIN.y - (cell.i + cell.j) * ay - cell.k * UNIT),
      drop: dropOrder.indexOf(cell),
    }));
}

/** The dot on the ring, where icon.svg has it. */
export const DOT: Placed = centred(370, 284, DOT_EDGE);

const uses = (id: string, cubes: Placed[]) => cubes.map((cube) => `<use href="#${id}" x="${cube.x}" y="${cube.y}"/>`).join("");

/**
 * The launch stage as SVG markup: the ring, with empty groups where the animation puts the cube
 * and the dot. `full` draws them too (for a still image of the whole mark).
 */
export function stage(full = false): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" aria-hidden="true">${mark(full)}</svg>`;
}

/** The inside of `stage`, to wrap in another SVG (the app icon). */
export function mark(full: boolean): string {
  return (
    DEFS +
    `<g>${uses("vx-ring", ring("back"))}</g>` +
    `<g id="launch-core">${full ? uses("vx-core", core()) : ""}</g>` +
    `<g>${uses("vx-ring", ring("front"))}</g>` +
    `<g id="launch-dot">${full ? uses("vx-dot", [DOT]) : ""}</g>`
  );
}
