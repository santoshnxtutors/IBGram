/**
 * A fixed-window counter per key (usually `clientIp(headers)`), one bucket per
 * call site. `tooMany(key)` counts the attempt and says whether it is over.
 *
 * ponytail: in memory, per process. Right for the single PM2 instance; move it
 * to Redis or Postgres if the app is ever scaled out.
 */
export function perKeyLimit(limit: number, windowMs: number): (key: string) => boolean {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (key) => {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt < now) {
      if (hits.size > 5000) hits.clear();
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return false;
    }
    return ++entry.count > limit;
  };
}
