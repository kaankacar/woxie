import { formatXlm } from "@agent-wallet/core";

/** "+100 XLM" or "−2 KALE" from signed stroops. */
export function signedXlm(stroops: string, code = "XLM"): string {
  const value = BigInt(stroops);
  return `${value < 0n ? "−" : "+"}${formatXlm(value < 0n ? -value : value)} ${code}`;
}

/** "14:05" for a unix time in seconds, in the user's time zone. */
export const clockTime = (seconds: number) =>
  new Date(seconds * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** "4:05" from a number of seconds. */
export function countdown(seconds: number): string {
  const value = Math.max(0, Math.round(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

export function timeAgo(at: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.round(hours / 24)} d`;
}

export const periodText = (days: number) => (days === 1 ? "per day" : `per ${days} days`);

export function dateInDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
