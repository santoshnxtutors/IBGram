/**
 * The lead pipeline, as data.
 *
 * Its own module, with no `"use server"`, for the same reason
 * `reconciliation/resolutions.ts` is: **a `"use server"` file may only export
 * async functions.** These two lived in `lead-actions.ts`, which is one, so
 * `/admin/demand` failed at page-data collection with
 *
 *   A "use server" file can only export async functions, found object.
 *
 * — twenty minutes into `next build`, naming no file of ours and no export.
 * It was not a typecheck error, so `tsc` passed it, and it only appeared once
 * three earlier build failures had been cleared out of the way.
 *
 * `page-exports.test.ts` now also scans every `"use server"` file for a
 * non-async export, so the next one of these costs a second instead of a build.
 */

/** The pipeline, and the only values a stage may hold. */
export const STAGES = [
  { value: "new", label: "New" },
  { value: "contacted", label: "Contacted" },
  { value: "qualified", label: "Qualified" },
  { value: "demo", label: "Demo booked" },
  { value: "won", label: "Won" },
  { value: "lost", label: "Lost" },
] as const;

/** How a lead may be closed out. */
export const OUTCOMES = ["won", "lost", "duplicate", "spam"] as const;
