/**
 * The period a payout run opens on: last calendar month, end exclusive.
 *
 * A clock, taken as a parameter and called outside any component, so the page
 * cannot render two different defaults in one pass and a test can pin the day.
 *
 * It lives here rather than in `page.tsx` because Next.js rejects any export
 * from a page file that is not a route export — see `subject.ts` in the demand
 * folder for the same move and the build failure that forced it.
 */
export function defaultPeriod(now: Date = new Date()): { start: string; end: string } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}
