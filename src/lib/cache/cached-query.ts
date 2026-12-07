import "server-only";

import { unstable_cache } from "next/cache";

/**
 * How long tag-backed data is served before a background refresh.
 *
 * Every edit made in the app revalidates the data's tag, so this window only
 * bounds rows written outside it (scripts, SQL). It used to be 60-600 s, and
 * Next renders a page for the SHORTEST data window it reads: 7,842 pages that
 * declare a day were re-rendered every 1-5 minutes by traffic alone.
 */
export const TAGGED_DATA_REVALIDATE = 6 * 60 * 60;

/** Rows that stay hidden until a future publishedAt (blog posts, reach pages) appear within this. */
export const SCHEDULED_DATA_REVALIDATE = 60 * 60;

/**
 * unstable_cache that never stores a failure.
 *
 * unstable_cache keeps whatever its function returns. The loaders caught their
 * own errors and returned null or [], so one database timeout was cached as
 * "no tutors" for the whole window: every /tutor-profile/ page 404'd and pages
 * regenerated meanwhile baked in empty sections. Here the query throws through
 * the cache, so nothing is stored and a stale entry keeps being served while
 * its refresh fails; only this call gets `fallback`.
 */
export function cachedQuery<A extends unknown[], T>(
  query: (...args: A) => Promise<T>,
  keyParts: string[],
  options: { tags: string[]; revalidate: number },
  fallback: T,
): (...args: A) => Promise<T> {
  const cached = unstable_cache(query, keyParts, options);
  return (...args) => cached(...args).catch(() => fallback);
}
