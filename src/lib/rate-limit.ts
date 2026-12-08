/**
 * A fixed-window counter per key (usually `clientIp(headers)`), one bucket per
 * call site. `tooMany(key)` counts the attempt and says whether it is over.
 *
 * In memory, per process: with NEXT_INSTANCES=N each process keeps its own
 * budget, so N times the attempts get through. Fine for flood guards; public
 * abuse limits use sharedLimit (src/lib/rate-limit-shared.ts), which counts in
 * Postgres and falls back to this. Kept free of database imports on purpose:
 * src/lib/cache/revalidation.ts imports it.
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
