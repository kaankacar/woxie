// Renders the PNG app icons from apps/web/public/icon.svg with headless Chrome.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const PUBLIC = resolve(import.meta.dirname, "../apps/web/public");
const svg = readFileSync(resolve(PUBLIC, "icon.svg"), "utf8");
const sizes: [string, number][] = [
  ["icon-192.png", 192],
  ["icon-512.png", 512],
  ["apple-touch-icon.png", 180],
];

const browser = await chromium.launch({ channel: "chrome", headless: true });
for (const [name, size] of sizes) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>html,body{margin:0;background:#0a0a0b}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: resolve(PUBLIC, name) });
  await page.close();
  console.log(`wrote ${name}`);
}
await browser.close();
