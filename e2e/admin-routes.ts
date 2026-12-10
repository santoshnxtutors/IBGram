/**
 * Every admin destination the render spec sweeps.
 *
 * Kept as data rather than discovered at runtime so a route that silently
 * disappears fails the suite instead of shrinking it.
 */
export const ADMIN_ROUTES: string[] = [
  "/admin/dashboard/",
  "/admin/accounts/",
  "/admin/assets/",
  "/admin/audit-logs/",
  // Phase 6.
  "/admin/rules/",
  "/admin/macros/",
  "/admin/replies/",
  "/admin/campaigns/",
  "/admin/logs/automation/",
  "/admin/blog/",
  "/admin/demo-bookings/",
  "/admin/faqs/",
  "/admin/generator/",
  "/admin/homepage/",
  "/admin/imports/",
  "/admin/internal-links/",
  // Phase 9 lane C.
  "/admin/media/",
  "/admin/generator-jobs/",
  "/admin/job-applications/",
  "/admin/jobs/",
  "/admin/demand/",
  "/admin/work/",
  "/admin/problems/",
  "/admin/cover/",
  "/admin/inbox/",
  "/admin/search-gaps/",
  "/admin/funnel/",
  "/admin/leads/",
  "/admin/locations/",
  // Phase 1A/1B surfaces.
  "/admin/logs/reveals/",
  "/admin/locations/areas/",
  "/admin/locations/cities/",
  "/admin/locations/schools/",
  "/admin/locations/sectors/",
  "/admin/locations/societies/",
  "/admin/menus/",
  "/admin/new-tutor-apps/",
  "/admin/pages/",
  "/admin/pages/new/",
  "/admin/payments/",
  "/admin/approvals/",
  "/admin/refunds/",
  "/admin/payouts/",
  "/admin/packages/",
  "/admin/invoices/",
  "/admin/reconciliation/",
  "/admin/finance/",
  "/admin/system/commission/",
  "/admin/quality/",
  "/admin/people/",
  "/admin/people/add/",
  "/admin/people/hierarchy/",
  "/admin/seo/",
  "/admin/seo/canonicals/",
  // Phase 9 lane B. Renders with or without its nightly artefact — the
  // no-artefact state is the one this sweep actually exercises on CI, and it
  // must be a sentence explaining itself, never a blank page or a 500.
  "/admin/seo/health/",
  "/admin/seo/indexing/",
  /**
   * Phase 9 lane D.
   *
   * Both render before their tables hold anything — which is their state on
   * CI and was their state in production when they were written: the
   * `KeywordCluster` and `AnchorTextVariant` tables exist and are empty. An
   * empty table here must be the sentence explaining what the surface is for,
   * never a blank panel, and both also catch P2021 and say "the migration has
   * not run" rather than 500ing.
   */
  "/admin/seo/keyword-clusters/",
  "/admin/seo/anchor-text/",
  "/admin/seo/redirects/",
  "/admin/seo/robots/",
  "/admin/seo/sitemap/",
  /**
   * Phase 9 lane A — the Search Console boards.
   *
   * Every one of these renders without reaching Google: no credential, an
   * expired key and a rate limit are all a sentence on the page, so this
   * sweep passes on CI where there is no service account at all. That is the
   * behaviour being swept for — a board that 500s or shows an empty table
   * when the API is unreachable is the specific defect this lane was told to
   * avoid, and CI is exactly that condition.
   *
   * `/admin/seo/coverage/` and `/admin/seo/index-queue/` additionally render
   * before their migration has run, as "the migration has not run".
   */
  "/admin/seo/performance/",
  "/admin/seo/ctr-opportunities/",
  "/admin/seo/movement/",
  "/admin/seo/problem-pages/",
  "/admin/seo/coverage/",
  "/admin/seo/inspect/",
  "/admin/seo/sitemaps/",
  "/admin/seo/index-queue/",
  "/admin/seo-generator/",
  "/admin/families/",
  "/admin/students/",
  "/admin/settings/",
  "/admin/system/reports/",
  "/admin/system/roles/",
  "/admin/system/roles/new/",
  "/admin/system/routing/",
  "/admin/system/teams/",
  "/admin/student-signups/",
  "/admin/success-stories/",
  "/admin/teacher-reviews/",
  "/admin/testimonials/",
  "/admin/tutor-applications/",
  "/admin/tutor-reach/",
  "/admin/tutor-signups/",
  "/admin/tutor-visibility/",
  "/admin/tutors/",
  "/admin/verification/",
  "/admin/tutors/new/",
  "/admin/ui-gallery/",
  "/admin/users/",

  /**
   * Phase 7 — Conversations.
   *
   * Added WITH the routes, not after a timeout. Leaving them off this list
   * does not merely skip a warm-up: `next dev` compiles a route on first
   * request and serialises those compiles, so the first timed test to touch a
   * cold Phase 7 page spent the whole 120s navigation budget compiling it and
   * failed with `page.goto: Timeout exceeded` — an error that says nothing
   * about the page and everything about the order things were compiled in.
   * Four tests failed that way before these six lines existed.
   */
  "/admin/conversations/",
  "/admin/broadcasts/",
  "/admin/team-chat/",
  "/admin/email-log/",
  "/admin/email-templates/",
  "/admin/system/notifications/",
  /**
   * Phase 8.
   *
   * `/admin/sessions/[id]` is deliberately absent: the detail route is
   * capability-gated deny-by-404, so a placeholder id returns 404 and would
   * fail this sweep for the right reason in the wrong place. It is covered by
   * its own spec, which creates a session first.
   */
  "/admin/sessions/",
  "/admin/attendance/",
  "/admin/timetable/",
  "/admin/reviews/",
  /**
   * Phase 10 — the logs console.
   *
   * `/admin/logs/` itself is deliberately absent: it is a redirect to the
   * overview, so sweeping it would only test Next's redirect. So is
   * `/admin/logs/person/[id]`, which needs a real person — a placeholder id
   * answers 404 by design and would fail this sweep for the right reason in
   * the wrong place.
   */
  "/admin/logs/overview/",
  "/admin/logs/activity/",
  "/admin/logs/sign-ins/",
  "/admin/logs/searches/",
  "/admin/logs/visits/",
  "/admin/logs/staff-work/",
  "/admin/logs/exports/",
  "/admin/logs/audit/",

  /**
   * Phase 10 lane D - the platform console.
   *
   * Swept with no VPS agent configured, which is the state CI and every
   * developer machine are in. That is the point: the page must render the
   * "agent not reachable" sentence for the surfaces that need one and still
   * show Postgres, email and scheduled work, rather than erroring.
   */
  "/admin/platform/",

  /**
   * Phase 10 lane A — the integrations hub and the webhook inbox.
   *
   * Both sweep in the state CI is actually in: no INTEGRATION_ENCRYPTION_KEY
   * and no Phase 10 migration. That is the behaviour under test — the hub
   * must render every provider plus the sentence explaining that nothing can
   * be saved until a key is set, and the inbox must say "the migration has
   * not run", rather than either of them erroring or showing a blank table.
   *
   * No connection test is fired by a page render, so this sweep reaches no
   * third party.
   */
  "/admin/integrations/",
  "/admin/webhooks/",

  // Phase 11 — the Studio wall.
  "/admin/studio/",
];

/** Viewports every route must survive. 360px is the phone floor. */
export const VIEWPORTS = [
  { name: "phone", width: 360, height: 740 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
] as const;
