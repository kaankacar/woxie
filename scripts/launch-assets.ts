// Writes the app icons, the iPhone launch images, and the launch blocks of index.html from one
// drawing (apps/web/src/launch/voxels.ts), so the icon, the launch image and the launch animation match.
//
//   pnpm --filter @agent-wallet/scripts launch:assets
//
// Run it again after a change to voxels.ts. It uses the system Chrome to draw the PNGs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { mark, stage } from "../apps/web/src/launch/voxels.js";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "../apps/web");
const PUBLIC = join(WEB, "public");
const BG = "#0a0a0b";

/**
 * iPhones in portrait: CSS size, pixel ratio, and the status bar height. With the "black" status
 * bar the page starts below it, so the ring in the image sits in the middle of the rest.
 */
const PHONES = [
  { w: 440, h: 956, dpr: 3, bar: 62, name: "16/17 Pro Max" },
  { w: 420, h: 912, dpr: 3, bar: 59, name: "Air" },
  { w: 402, h: 874, dpr: 3, bar: 62, name: "16/17 Pro, 17" },
  { w: 430, h: 932, dpr: 3, bar: 59, name: "14 Pro Max, 15 Plus/Pro Max, 16 Plus" },
  { w: 393, h: 852, dpr: 3, bar: 59, name: "14 Pro, 15, 15 Pro, 16, 16e" },
  { w: 428, h: 926, dpr: 3, bar: 47, name: "12/13 Pro Max, 14 Plus" },
  { w: 390, h: 844, dpr: 3, bar: 47, name: "12, 13, 14" },
  { w: 375, h: 812, dpr: 3, bar: 44, name: "X, XS, 11 Pro, 12/13 mini" },
  { w: 414, h: 896, dpr: 3, bar: 44, name: "XS Max, 11 Pro Max" },
  { w: 414, h: 896, dpr: 2, bar: 48, name: "XR, 11" },
  { w: 414, h: 736, dpr: 3, bar: 20, name: "8 Plus" },
  { w: 375, h: 667, dpr: 2, bar: 20, name: "SE, 8" },
];

/** The same rules as the #launch styles below: the stage is min(64vw, 280px) wide. */
const stageWidth = (w: number) => Math.min(0.64 * w, 280);

const iconSvg = (scale: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${BG}"/>` +
  `<g transform="translate(256 256) scale(${scale}) translate(-256 -256)">${mark(true)}</g></svg>`;

/** The mark fills the iPhone icon. Android's maskable icon keeps it inside the safe circle. */
const ICON_SCALE = 1.3;
const MASKABLE_SCALE = 0.92;

const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }) });

async function draw(file: string, html: string, width: number, height: number, dpr = 1): Promise<void> {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: dpr });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:${BG};overflow:hidden">${html}</body></html>`);
  await page.screenshot({ path: file, type: "png" });
  await page.close();
}

try {
  writeFileSync(join(PUBLIC, "icon.svg"), `${iconSvg(ICON_SCALE)}\n`);
  for (const [file, size, scale] of [
    ["apple-touch-icon.png", 180, ICON_SCALE],
    ["icon-192.png", 192, ICON_SCALE],
    ["icon-512.png", 512, ICON_SCALE],
    ["icon-maskable-512.png", 512, MASKABLE_SCALE],
  ] as const) {
    await draw(join(PUBLIC, file), iconSvg(scale).replace("<svg ", `<svg width="${size}" height="${size}" style="display:block" `), size, size);
    console.log(`  ✓ ${file}`);
  }

  mkdirSync(join(PUBLIC, "splash"), { recursive: true });
  const links: string[] = [];
  for (const phone of PHONES) {
    const file = `splash/${phone.w}x${phone.h}@${phone.dpr}.png`;
    const ring = stage(false).replace("<svg ", `<svg style="width:${stageWidth(phone.w)}px;height:auto;display:block" `);
    await draw(
      join(PUBLIC, file),
      `<div style="position:absolute;left:0;right:0;top:${phone.bar}px;bottom:0;display:flex;align-items:center;justify-content:center">${ring}</div>`,
      phone.w,
      phone.h,
      phone.dpr,
    );
    links.push(
      `    <link rel="apple-touch-startup-image" media="screen and (device-width: ${phone.w}px) and (device-height: ${phone.h}px) and (-webkit-device-pixel-ratio: ${phone.dpr}) and (orientation: portrait)" href="/${file}" />`,
    );
    console.log(`  ✓ ${file} (${phone.name})`);
  }

  const head = [
    "    <style>",
    `      #launch{position:fixed;inset:0;z-index:2147483000;display:none;align-items:center;justify-content:center;background:${BG};transition:opacity .22s ease;animation:launch-timeout 0s linear 6s forwards}`,
    "      @media (display-mode: standalone){#launch{display:flex}}",
    "      html.standalone #launch{display:flex}",
    "      @media (prefers-reduced-motion: reduce){#launch{display:none!important}}",
    "      #launch svg{width:min(64vw,280px);height:auto;display:block}",
    "      #launch.done{opacity:0;pointer-events:none}",
    "      #launch .drop{animation:vox-drop .28s cubic-bezier(.3,.7,.4,1) var(--d) both}",
    "      @keyframes vox-drop{0%{transform:translateY(-150px);opacity:0}30%{opacity:1}78%{transform:translateY(4px)}100%{transform:translateY(0);opacity:1}}",
    "      @keyframes launch-timeout{to{opacity:0;visibility:hidden;pointer-events:none}}",
    "    </style>",
    '    <script>if (navigator.standalone) document.documentElement.classList.add("standalone");</script>',
    ...links,
  ].join("\n");
  const body = `    <div id="launch" aria-hidden="true">${stage(false)}</div>`;

  const indexFile = join(WEB, "index.html");
  const index = readFileSync(indexFile, "utf8");
  const replace = (text: string, name: string, content: string) => {
    const pattern = new RegExp(`(<!-- ${name}:start[^>]*-->)[\\s\\S]*?(\\n\\s*<!-- ${name}:end -->)`);
    if (!pattern.test(text)) throw new Error(`index.html has no ${name} markers.`);
    return text.replace(pattern, (_all, start: string, end: string) => `${start}\n${content}${end}`);
  };
  writeFileSync(indexFile, replace(replace(index, "launch-head", head), "launch-body", body));
  console.log("  ✓ index.html");
} finally {
  await browser.close();
}
