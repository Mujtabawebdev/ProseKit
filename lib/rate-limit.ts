/**
 * Simple in-memory rate limiter per IP.
 * Tracks request counts within a sliding time window.
 */

interface RateBucket {
  count: number;
  resetAt: number;
}

const store = new Map<string, RateBucket>();

// Clean up expired entries every 2 minutes
let lastCleanup = Date.now();
const CLEANUP_INTERVAL = 120_000;

function cleanup() {
  const now = Date.now();
  if (now - lastCleanup < CLEANUP_INTERVAL) return;
  lastCleanup = now;
  for (const [key, bucket] of store) {
    if (now >= bucket.resetAt) store.delete(key);
  }
}

/**
 * Resolve the client IP for rate limiting without trusting values the client
 * can forge.
 *
 * - On Vercel, `x-vercel-forwarded-for` / `x-real-ip` are set by the platform
 *   edge and overwrite anything the client sent.
 * - Elsewhere, a reverse proxy (nginx, Cloudflare, ...) APPENDS the peer
 *   address to `x-forwarded-for`, so only the right-most entries are written
 *   by infrastructure. The left-most entries are whatever the client sent.
 *   TRUSTED_PROXY_HOPS (default 1) says how many proxies sit in front of the
 *   app; we take the entry that the outermost trusted proxy appended.
 *
 * Note: the counter is in memory, so on serverless platforms each instance has
 * its own counter. For a hard global limit use a shared store (Redis/Upstash).
 */
export function getClientIp(headers: Headers): string {
  if (process.env.VERCEL) {
    const vercel = headers.get('x-vercel-forwarded-for') || headers.get('x-real-ip');
    if (vercel) return vercel.split(',')[0].trim();
  }
  const xff = headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',').map((p) => p.trim()).filter(Boolean);
    const hops = Math.max(1, Number.parseInt(process.env.TRUSTED_PROXY_HOPS || '1', 10) || 1);
    const ip = parts[Math.max(0, parts.length - hops)];
    if (ip) return ip;
  }
  return headers.get('x-real-ip')?.trim() || 'unknown';
}

export function checkRateLimit(
  ip: string,
  maxRequests: number = 30,
  windowMs: number = 60_000,
): { allowed: boolean; remaining: number } {
  cleanup();

  const now = Date.now();
  let bucket = store.get(ip);

  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + windowMs };
    store.set(ip, bucket);
  }

  bucket.count++;
  const remaining = Math.max(0, maxRequests - bucket.count);
  return { allowed: bucket.count <= maxRequests, remaining };
}
