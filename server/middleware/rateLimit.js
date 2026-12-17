/**
 * Lightweight in-memory per-IP fixed-window rate limiter middleware.
 * Protects paid external API endpoints (/api/extract-document,
 * /api/extract-intent, /api/summarize-scheme, /api/tts) from abuse.
 */

const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_REQUESTS = 30;
const MAX_TRACKED_IPS = 10_000;

export function createRateLimiter({
  windowMs = Number(process.env.RATE_LIMIT_WINDOW_MS) || DEFAULT_WINDOW_MS,
  maxRequests = Number(process.env.RATE_LIMIT_MAX) || DEFAULT_MAX_REQUESTS,
  now = () => Date.now(),
} = {}) {
  const buckets = new Map();

  const pruneExpired = (ts) => {
    for (const [ip, entry] of buckets.entries()) {
      if (ts >= entry.resetAt) {
        buckets.delete(ip);
      }
    }
    while (buckets.size > MAX_TRACKED_IPS) {
      buckets.delete(buckets.keys().next().value);
    }
  };

  const middleware = (req, res, next) => {
    const ts = now();
    if (buckets.size > MAX_TRACKED_IPS / 2) {
      pruneExpired(ts);
    }

    const ip =
      (typeof req.ip === 'string' && req.ip) ||
      req.socket?.remoteAddress ||
      'unknown';

    let entry = buckets.get(ip);
    if (!entry || ts >= entry.resetAt) {
      entry = { count: 0, resetAt: ts + windowMs };
      buckets.set(ip, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, maxRequests - entry.count);
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (entry.count > maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - ts) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: 'rate_limit_exceeded',
        retry_after_seconds: retryAfterSeconds,
      });
    }

    return next();
  };

  middleware._buckets = buckets;
  return middleware;
}
