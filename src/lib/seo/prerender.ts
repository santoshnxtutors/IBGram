/**
 * How many pages of a route `next build` pre-renders.
 *
 * Every SEO route lists thousands of slugs. Rendering them all at build time
 * takes hours on a hosted runner (one worker, ~1-2 s a page) and makes a 10 GB
 * output, so CI sets SEO_PRERENDER_LIMIT and only the first pages of each
 * list are built. Every route has `dynamicParams` on and a `revalidate`
 * window, so the rest render on their first visit and are then cached.
 * Unset (local builds, tests): the full list, as before.
 */
export function prerenderSlice<T>(params: readonly T[]): T[] {
  const limit = Number(process.env.SEO_PRERENDER_LIMIT ?? "");
  if (!Number.isFinite(limit) || limit <= 0) return [...params];
  return params.slice(0, limit);
}
