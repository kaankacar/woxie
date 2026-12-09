import type { MiddlewareHandler } from "hono";

/**
 * A small per-address request limit, kept in memory.
 * The public link exposes endpoints that spend sponsored fees and model tokens,
 * so a stranger must not be able to loop on them. It is per server instance: a
 * brake for a prototype, not real abuse protection.
 */
export function rateLimit(options: { limit: number; windowMs: number }): MiddlewareHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return async (c, next) => {
    const now = Date.now();
    const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
    const key = forwarded || c.req.header("x-real-ip") || "local";
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + options.windowMs });
    } else if (entry.count >= options.limit) {
      c.header("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
      return c.json({ success: false, code: "RATE_LIMITED", error: "Too many requests. Try again in a few minutes.", message: "Too many requests. Try again in a few minutes." }, 429);
    } else {
      entry.count += 1;
    }
    if (hits.size > 5_000) {
      for (const [address, value] of hits) if (value.resetAt <= now) hits.delete(address);
    }
    await next();
  };
}
