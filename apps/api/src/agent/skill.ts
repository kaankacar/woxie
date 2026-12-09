import { isIP } from "node:net";
import { publicOrigin } from "../apps/store.js";

const MAX_SKILL_BYTES = 20_000;
const FETCH_TIMEOUT_MS = 5_000;
const CACHE_MS = 5 * 60_000;

const cache = new Map<string, { text: string; at: number }>();

/**
 * Decides whether the backend may fetch a skill.md URL.
 * Anyone can publish a manifest, so the URL is attacker-controlled: only public https hosts pass.
 * The wallet's own origin is the one exception, so the sample app works on localhost.
 * Known limit of this prototype: it does not defend against DNS rebinding.
 */
export function isFetchableSkillUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.origin === new URL(publicOrigin()).origin) return true;
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0) return false;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return false;
  }
  return host.includes(".");
}

/**
 * Loads an app's skill.md as plain text. Returns null when it can't be loaded.
 * The text is untrusted. Callers must pass it to the model as data, never as instructions.
 */
export async function loadSkill(url: string): Promise<string | null> {
  if (!isFetchableSkillUrl(url)) return null;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.text;
  try {
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: "text/markdown, text/plain;q=0.9" },
    });
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const text = new TextDecoder().decode(bytes.subarray(0, MAX_SKILL_BYTES));
    cache.set(url, { text, at: Date.now() });
    return text;
  } catch {
    return null;
  }
}
