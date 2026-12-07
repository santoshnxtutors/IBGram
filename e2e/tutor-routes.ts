/**
 * Every tutor-dashboard destination the E2E suite knows about.
 *
 * Kept as data rather than discovered at runtime, for the same reason
 * `admin-routes.ts` is: a route that silently disappears must fail the suite
 * instead of shrinking it.
 *
 * Trailing slashes are deliberate — `next.config.ts` sets `trailingSlash: true`,
 * so `/tutor/work` answers a 308 to `/tutor/work/`. Navigating the canonical
 * form keeps a redirect out of every single assertion.
 */

export type TutorDestination = { name: string; href: string };

/**
 * The rail, mirroring `TUTOR_NAV` in `src/components/tutor/shell.tsx` — the
 * nine §7 T0 pages plus Verification, which T1 added. Mirrored rather than
 * imported: `shell.tsx` is a `"use client"` module that value-imports
 * `lucide-react` and the dashboard shell, and pulling that into the Playwright
 * process to read ten strings is a lot of surface for no gain.
 *
 * The names are the visible labels; the hrefs are what the sweep navigates and
 * what the two-taps assertion looks for in the rendered chrome.
 */
export const TUTOR_NAV: TutorDestination[] = [
  { name: "Today", href: "/tutor/" },
  { name: "Work", href: "/tutor/work/" },
  { name: "Classes", href: "/tutor/schedule/" },
  { name: "Students", href: "/tutor/students/" },
  { name: "Messages", href: "/tutor/messages/" },
  { name: "Earnings", href: "/tutor/earnings/" },
  { name: "Reviews", href: "/tutor/reviews/" },
  { name: "Standing", href: "/tutor/standing/" },
  { name: "Profile", href: "/tutor/profile/" },
  { name: "Verification", href: "/tutor/verification/" },
];

/**
 * Every tutor route that takes no parameter, for the specs that sweep wider
 * than the shell's own destinations.
 *
 * The detail routes — `/tutor/students/[studentId]/`, `/tutor/invoices/[id]/`
 * and `/tutor/payouts/[id]/` — are deliberately absent: a placeholder id is a
 * 404 by design, which would fail a render sweep for the right reason in the
 * wrong place. They belong to the specs that create a row first.
 */
export const TUTOR_ROUTES: string[] = [
  "/tutor/",
  "/tutor/work/",
  "/tutor/requests/",
  "/tutor/proposals/",
  "/tutor/jobs/",
  "/tutor/schedule/",
  "/tutor/availability/",
  "/tutor/attendance/",
  "/tutor/notes/",
  "/tutor/homework/",
  "/tutor/library/",
  "/tutor/students/",
  "/tutor/messages/",
  "/tutor/earnings/",
  "/tutor/payouts/",
  "/tutor/invoices/",
  "/tutor/reviews/",
  "/tutor/standing/",
  "/tutor/profile/",
  "/tutor/verification/",
  "/tutor/plan/",
  "/tutor/policy/",
  "/tutor/settings/",
];

/**
 * The three widths §7 T0 names. Re-exported from the admin list rather than
 * copied — they are the same three widths, and two lists that must agree are
 * one list that will not.
 */
export { VIEWPORTS } from "./admin-routes";
