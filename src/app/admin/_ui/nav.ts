/**
 * The console's information architecture: ten groups, every destination two
 * clicks from the rail. Replaces the old flat list of 31 links.
 *
 * Shared by the rail, the mobile sheet, the breadcrumbs and the command
 * palette — one source of truth, so a route can never appear in one and not
 * the others.
 */

export type NavItem = {
  label: string;
  href: string;
  /**
   * Capability required to reach this destination. The rail hides items the
   * viewer does not hold; the route itself still calls requireCapability, so
   * hiding is a courtesy and never the security boundary.
   *
   * It must still MATCH what the route enforces. For a long time 25 entries
   * here declared nothing while their routes enforced plenty, which does not
   * leak anything — the route refuses — but it offers a viewer a rail full of
   * links that answer 404 when clicked, and a console that lies about what you
   * can do is its own kind of broken. `page-gates.test.ts` now checks both
   * directions.
   */
  capability?: string;
  /** Extra path prefixes that should also light this item up. */
  match?: string[];
  /**
   * Match this path and nothing below it.
   *
   * For a hub whose children are rail items in their own right. `/admin/seo`
   * is the SEO health board AND the parent of seven sub-surfaces; without this
   * flag it claims `/admin/seo/redirects` as a child, the Redirects item
   * claims it too, and two rail entries highlight at once — the invariant
   * `nav.test.ts` calls "never lets two items claim the same path".
   *
   * The cost is that an `/admin/seo/<new>` route nobody adds here has no
   * claimant at all: no rail highlight, and `breadcrumbsFor` falls back to
   * "Admin". That is the right trade — a missing breadcrumb is visible and
   * cheap, and adding the route here is required anyway.
   */
  exact?: boolean;
  /** Keywords the command palette searches in addition to the label. */
  keywords?: string;
};

export type NavGroup = {
  id: string;
  label: string;
  items: NavItem[];
};

export const NAV_GROUPS: NavGroup[] = [
  {
    id: "today",
    label: "Today",
    items: [
      { label: "Home", href: "/admin/dashboard", match: ["/admin"], keywords: "overview start command centre" },
      { label: "My work today", href: "/admin/work", capability: "leads.manage", keywords: "jobs tasks queue outcome undo due overdue today call followup" },
      { label: "Inbox", href: "/admin/inbox", capability: "convos.view", keywords: "notifications alerts escalations breaches unread notices" },
    ],
  },
  {
    id: "people",
    label: "People",
    items: [
      { label: "People & access", href: "/admin/people", capability: "people.view", keywords: "staff access roles levels L0 L1 L2 L3 super admin role grants permissions team users admins" },
      // Nested under People & access, so `isNavItemActive` lets the deeper
      // href own this page rather than lighting both items.
      { label: "Org chart", href: "/admin/people/hierarchy", capability: "people.view", keywords: "hierarchy org chart reporting line reports to manager team tree levels L0 L1 L2 L3 super admin role" },
      { label: "Tutors", href: "/admin/tutors", capability: "people.view", keywords: "teachers staff educators" },
      { label: "Tutor signups", href: "/admin/tutor-signups", capability: "people.view", keywords: "new tutor registrations" },
      { label: "Tutor applications", href: "/admin/tutor-applications", capability: "tutors.edit", keywords: "apply" },
      { label: "New tutor apps", href: "/admin/new-tutor-apps", capability: "people.view", keywords: "onboarding" },
      { label: "Student signups", href: "/admin/student-signups", capability: "people.view", keywords: "learners registrations" },
      { label: "Students", href: "/admin/students", capability: "people.view", keywords: "learners pupils children 360 record" },
      { label: "Families", href: "/admin/families", capability: "people.view", keywords: "parents guardians household consent siblings" },
      { label: "Verification", href: "/admin/verification", capability: "tutors.verify", keywords: "documents id degree approve reject desk queue" },
      { label: "Quality", href: "/admin/quality", capability: "people.view", keywords: "band score ranking board tutor rating" },
      /**
       * "Assign tutor-student", not "Add student / tutor".
       *
       * The page's purpose changed: it is now where an operator assigns a
       * tutor to a student for a period, which writes a `TuitionPackage` with
       * an audited reason. Creating a login still lives there, but it is the
       * secondary job.
       *
       * The old keywords are kept so anybody searching the nav for "add
       * student", "create account" or "new tutor" still lands here — a
       * rename that loses the search term it used to answer is a rename that
       * hides the page.
       */
      {
        label: "Assign tutor-student",
        href: "/admin/accounts",
        capability: "people.view",
        keywords: "assign tutor student package add create account new login",
      },
      { label: "Tutor visibility", href: "/admin/tutor-visibility", capability: "tutors.edit", keywords: "publish hide pause" },
    ],
  },
  {
    id: "demand",
    label: "Demand",
    items: [
      { label: "Problems", href: "/admin/problems", capability: "people.edit", keywords: "help stuck escalation blocked question answer reply take assign" },
      { label: "Cover & handover", href: "/admin/cover", capability: "people.edit", keywords: "move all work give back leave absence handover queue transfer" },
      { label: "Demand desk", href: "/admin/demand", capability: "leads.view", keywords: "queue sla owner routing unassigned breached pipeline funnel work" },
      { label: "Funnel", href: "/admin/funnel", capability: "leads.view", keywords: "conversion enquiry demo paid pipeline report reconcile" },
      { label: "Leads & messages", href: "/admin/leads", capability: "leads.view", keywords: "enquiries contact forms" },
      { label: "Demo bookings", href: "/admin/demo-bookings", capability: "leads.view", keywords: "trial class schedule" },
      { label: "Jobs", href: "/admin/jobs", capability: "content.edit", keywords: "vacancies roles hiring" },
      { label: "Job applications", href: "/admin/job-applications", capability: "people.view", keywords: "applicants" },
    ],
  },
  {
    id: "conversations",
    label: "Conversations",
    items: [
      // Distinct first segments, like the Automation group. `/admin/inbox` is
      // the Phase 1-6 notifications inbox and stays where it is: naming this
      // one "inbox" too would have made one href a prefix of the other, and
      // two rail items would highlight at once.
      //
      // Each capability here is the one its route actually calls
      // requireCapability with — `page-gates.test.ts` checks both directions,
      // and a rail that claims more than the route enforces is a console
      // lying to its operator.
      { label: "Conversations", href: "/admin/conversations", capability: "convos.view", keywords: "threads inbox messages chat support tutoring sla unanswered breached join observe participant city" },
      { label: "Broadcasts", href: "/admin/broadcasts", capability: "broadcast.send", keywords: "announcement audience send email in-app recipients read acknowledged blast" },
      { label: "Team chat", href: "/admin/team-chat", capability: "convos.send", keywords: "staff direct group announcement got it acknowledge colleague internal" },
    ],
  },
  {
    id: "money",
    label: "Money",
    items: [
      { label: "Payments", href: "/admin/payments", capability: "money.view", keywords: "razorpay orders revenue invoices" },
      { label: "Approvals", href: "/admin/approvals", capability: "money.approve", keywords: "refund payout approve decline reason confirm queue money decision sign off" },
      { label: "Refunds", href: "/admin/refunds", capability: "money.view", keywords: "refund chargeback return money back razorpay settle" },
      { label: "Payouts", href: "/admin/payouts", capability: "money.view", keywords: "tutor statement commission net period mark paid bank reference owed" },
      { label: "Packages", href: "/admin/packages", capability: "money.view", keywords: "tuition sessions prepaid balance remaining deferred low balance expire extend transfer" },
      { label: "Invoices", href: "/admin/invoices", capability: "money.view", keywords: "invoice number issue void draft paid overdue due tax print pdf" },
      { label: "Reconciliation", href: "/admin/reconciliation", capability: "money.view", keywords: "settlement razorpay mismatch queue bank statement import" },
      { label: "Finance insights", href: "/admin/finance", capability: "money.view", keywords: "revenue collection rate ageing refund rate ltv lifetime value abandoned mrr recognised" },
      { label: "Teacher Pro", href: "/admin/subscriptions", capability: "tutors.plan", keywords: "subscription plan pro grant extend revoke comp earned paid past papers entitlement upgrade" },
    ],
  },
  {
    id: "teaching",
    label: "Teaching",
    items: [
      // Three distinct first segments. `/admin/sessions/[id]` is a child of the
      // first and is deliberately NOT a nav item of its own: `isNavItemActive`
      // matches children, so a second entry would light two rail items at once.
      //
      // Each capability here is the one its route actually calls
      // requireCapability with — `page-gates.test.ts` checks both directions,
      // and a rail that claims more than the route enforces is a console lying
      // to its operator.
      { label: "Sessions", href: "/admin/sessions", capability: "sessions.manage", keywords: "classes calendar lesson schedule reschedule cancel no-show fee timezone local time ledger live now meet link" },
      { label: "Attendance", href: "/admin/attendance", capability: "attendance.manage", keywords: "present absent late excused mark correct tutor marked band remaining sessions earnings parent notification" },
      { label: "Timetable", href: "/admin/timetable", capability: "sessions.manage", keywords: "availability weekly slots hours conflict double booked uncovered timezone term holiday" },
      // Phase 11. `classroom.watch` was already one of the 36 capabilities
      // before the Studio existed — the plan reserved this door.
      { label: "Studio", href: "/admin/studio", capability: "classroom.watch", keywords: "live class room presence who is in watch observe wall nobody joined tutor missing board whiteboard" },
      // The decision queue, distinct from the two CRUD tables below it.
      // Labelled "Review queue" rather than "Reviews" because an item with
      // that label already points at /admin/testimonials, and a rail with two
      // "Reviews" is a rail nobody trusts. Neither href is a prefix of the
      // other, so only one item highlights at a time.
      { label: "Review queue", href: "/admin/reviews", capability: "reviews.moderate", keywords: "moderation queue approve reject publish hide fraud duplicate burst reply as business review request campaign flagged pending" },
      { label: "Teacher reviews", href: "/admin/teacher-reviews", capability: "reviews.moderate", keywords: "ratings feedback moderation" },
      { label: "Reviews", href: "/admin/testimonials", capability: "reviews.moderate", keywords: "testimonials" },
      { label: "Success stories", href: "/admin/success-stories", capability: "reviews.moderate", keywords: "case studies results" },
    ],
  },
  {
    id: "content",
    label: "Content",
    items: [
      { label: "Pages", href: "/admin/pages", capability: "content.edit", keywords: "cms landing content" },
      { label: "Homepage", href: "/admin/homepage", capability: "content.edit", keywords: "front page sections" },
      { label: "Blog", href: "/admin/blog", capability: "content.edit", keywords: "posts articles" },
      { label: "FAQs", href: "/admin/faqs", capability: "content.edit", keywords: "questions answers" },
      { label: "Menus", href: "/admin/menus", capability: "content.edit", keywords: "navigation footer header" },
      // `/admin/assets` is the pre-Phase-9 grid. It still renders, so it stays
      // as a `match` alias rather than a second rail item — two entries would
      // both highlight and neither would say which one is current.
      { label: "Media library", href: "/admin/media", capability: "media.manage", match: ["/admin/assets"], keywords: "images files uploads alt text orphan unused folders" },
      { label: "Imports", href: "/admin/imports", capability: "content.edit", keywords: "csv bulk upload" },
    ],
  },
  {
    id: "growth",
    label: "Growth",
    /**
     * Phase 9 lane D — the content/SEO fold.
     *
     * Six of these were reachable only by typing the URL: `/admin/seo` links
     * to none of its own children, and nothing else did either. They held
     * capabilities nobody could find, which is the loss this fold exists to
     * prevent — see `docs/phase9-content-checklist.md`.
     *
     * `/admin/seo` carries `exact` because every route under it is an item of
     * its own; see the flag's own note. The consequence is a standing rule: a
     * NEW `/admin/seo/<thing>` must be added here or it has no claimant at
     * all. No href here is a prefix of another at a segment boundary except
     * that deliberate parent, and
     * `/admin/seo-generator` (an alias of the generator) is not a child of
     * `/admin/seo` — `isNavItemActive` compares `${candidate}/`, so the
     * hyphen keeps them apart.
     */
    items: [
      { label: "SEO health", href: "/admin/seo", capability: "seo.manage", exact: true, keywords: "search optimisation metadata titles descriptions h1 schema thin content duplicate weak internal links board" },
      { label: "Link graph", href: "/admin/seo/health", capability: "seo.manage", keywords: "orphans internal link graph deploy gap undeployed stale redirect chain loop canonical conflict duplicate title structured data schema nightly artefact" },
      // The Search Console boards. Added here by lane D because `exact` on
      // `/admin/seo` means a route under it with no entry of its own has NO
      // claimant at all — no rail highlight and an "Admin" breadcrumb — so
      // every child has to be listed, not just the ones this lane built.
      { label: "Search performance", href: "/admin/seo/performance", capability: "seo.manage", keywords: "search console gsc clicks impressions ctr position query page country device date comparison" },
      /**
       * `/admin/analytics`, not `/admin/seo/analytics`: GA4 is not a Search
       * Console board, and putting it under `/admin/seo` would make it a child
       * of the `exact` hub for no gain. Listed in Growth beside the boards it
       * joins against, since the landing-page table is the reason to open it.
       */
      { label: "Analytics (GA4)", href: "/admin/analytics", capability: "seo.manage", keywords: "ga4 google analytics sessions users conversions engagement source medium channel landing pages tracking gap attribution correlate" },
      { label: "CTR opportunities", href: "/admin/seo/ctr-opportunities", capability: "seo.manage", keywords: "click through rate low ctr high impressions title rewrite opportunity board gsc" },
      { label: "Position movement", href: "/admin/seo/movement", capability: "seo.manage", keywords: "rank moved up down position change winners losers board gsc" },
      { label: "Index coverage", href: "/admin/seo/coverage", capability: "seo.manage", keywords: "coverage state excluded crawled not indexed discovered last crawl time sample verdict gsc" },
      { label: "Inspect a URL", href: "/admin/seo/inspect", capability: "seo.manage", keywords: "url inspection live test canonical google chose crawl date verdict gsc" },
      // `/admin/seo/sitemaps` is the Search Console board: what Google has
      // recorded per sitemap, and the re-submit button. `/admin/seo/sitemap`
      // below is the CMS's own sitemap surface and is a different thing.
      // Neither href is a prefix of the other — `isNavItemActive` compares
      // `${candidate}/`, so "sitemaps" is not a child of "sitemap" — but the
      // labels are kept apart so the rail does not read as a duplicate.
      { label: "Sitemap submission", href: "/admin/seo/sitemaps", capability: "seo.manage", keywords: "resubmit submit sitemap status errors warnings last downloaded lag index children gsc" },
      { label: "Index queue", href: "/admin/seo/index-queue", capability: "seo.manage", keywords: "request indexing queue quota inspection budget recrawl ask google gsc" },
      { label: "Canonicals", href: "/admin/seo/canonicals", capability: "seo.manage", keywords: "canonical duplicate conflict self referencing rel" },
      { label: "Indexing", href: "/admin/seo/indexing", capability: "seo.manage", keywords: "index noindex crawl coverage request google" },
      { label: "Keyword clusters", href: "/admin/seo/keyword-clusters", capability: "seo.manage", keywords: "primary secondary keyword group intent target cluster" },
      { label: "Anchor text", href: "/admin/seo/anchor-text", capability: "seo.manage", keywords: "anchor variant link text rotation weight over optimisation exact match" },
      { label: "Redirects", href: "/admin/seo/redirects", capability: "seo.manage", keywords: "301 302 redirect chain moved url" },
      { label: "Robots", href: "/admin/seo/robots", capability: "seo.manage", keywords: "robots.txt disallow user agent crawler" },
      { label: "Sitemap", href: "/admin/seo/sitemap", capability: "seo.manage", keywords: "sitemap.xml submitted urls lastmod" },
      { label: "AI generator", href: "/admin/generator", capability: "seo.manage", match: ["/admin/seo-generator"], keywords: "page generator ai write seo-generator" },
      // Not `/admin/generator/runs`: `isNavItemActive` matches child routes, so
      // a child would light "AI generator" too and two rail items would be
      // current at once. A sibling segment keeps exactly one lit.
      { label: "Generator runs", href: "/admin/generator-jobs", capability: "seo.manage", keywords: "queue batch job progress similarity gate duplicate per page logs" },
      { label: "Search gaps", href: "/admin/search-gaps", capability: "seo.manage", keywords: "search log zero results unmet unserved demand seo backlog what people searched" },
      { label: "Internal links", href: "/admin/internal-links", capability: "seo.manage", keywords: "linking graph orphans" },
      // Moved out of People: it is gated on seo.manage and its subject is the
      // reach of tutor profile pages, not the tutors themselves.
      { label: "Tutor reach", href: "/admin/tutor-reach", capability: "seo.manage", keywords: "profile pages seo tutor landing coverage" },
      { label: "Locations", href: "/admin/locations", capability: "content.edit", keywords: "cities areas sectors societies schools" },
    ],
  },
  {
    id: "logs",
    label: "Logs",
    /**
     * Phase 10's logs console is "one door, ten surfaces". Seven of them were
     * built and then reachable only by typing the URL: `/admin/logs` redirects
     * to the overview, `logs/[surface]` renders the rest, and neither had a
     * rail entry — so a board nobody can find is a board nobody reads, which
     * is the same as not having built it.
     *
     * `/admin/logs` itself is deliberately absent: it is a redirect, and its
     * path is a prefix of every item below, which is the condition
     * `nav.test.ts` calls "never lets two items claim the same path".
     */
    items: [
      { label: "Logs overview", href: "/admin/logs/overview", capability: "logs.view", keywords: "console door ten surfaces summary counts last 24 hours" },
      { label: "Activity", href: "/admin/logs/activity", capability: "logs.view", keywords: "page views opened who looked at what attributed unattributed" },
      { label: "Sign-ins", href: "/admin/logs/sign-ins", capability: "logs.view", keywords: "login logout failed lockout denied impersonate view as thread read attempts" },
      { label: "Searches", href: "/admin/logs/searches", capability: "logs.view", keywords: "who searched what query palette lookup" },
      { label: "Visits", href: "/admin/logs/visits", capability: "logs.view", keywords: "sessions traffic pages visited" },
      { label: "Staff work", href: "/admin/logs/staff-work", capability: "logs.view", keywords: "throughput per person outcomes handled queue done" },
      { label: "Exports", href: "/admin/logs/exports", capability: "logs.view", keywords: "downloads csv approvals rows released who took data out" },
      { label: "Audit trail", href: "/admin/logs/audit", capability: "logs.view", keywords: "mutations before after diff who changed what" },
      { label: "Audit logs", href: "/admin/audit-logs", capability: "logs.view", keywords: "history changes who did what" },
      { label: "Reveal log", href: "/admin/logs/reveals", capability: "logs.view", keywords: "pii unmask contact details who looked" },
      { label: "Automation runs", href: "/admin/logs/automation", capability: "logs.view", keywords: "rule fired trace steps dry run skipped ceiling looped killed why did this happen" },
      { label: "App logs", href: "/admin/logs/app", capability: "logs.view", keywords: "pm2 stdout stderr error out stream tail follow live regex search server log permalink download" },
      // `/admin/email-log`, not `/admin/email`: no href may be a prefix of
      // another or two rail items highlight at once, and `/admin/email` would
      // swallow `/admin/email-templates`.
      { label: "Email centre", href: "/admin/email-log", capability: "logs.view", keywords: "outbound sent bounced complained suppressed throttled dry run opened clicked resend ses suppression list did they get the email" },
    ],
  },
  {
    id: "automation",
    label: "Automation",
    items: [
      // Distinct first segments. No href here may be a prefix of another, or
      // two rail items highlight at once.
      { label: "Rules", href: "/admin/rules", capability: "automation.manage", keywords: "automation trigger condition action when if then dry run ceiling loop kill switch builder" },
      { label: "Macros", href: "/admin/macros", capability: "automation.manage", keywords: "one click bundle actions toolbar bulk saved steps" },
      { label: "Canned replies", href: "/admin/replies", capability: "automation.manage", keywords: "saved reply template snippet inbox tags usage" },
      { label: "Campaigns", href: "/admin/campaigns", capability: "automation.manage", keywords: "scheduled send saved view audience template recipient ceiling" },
    ],
  },
  {
    id: "system",
    label: "System",
    items: [
      { label: "Roles & levels", href: "/admin/system/roles", capability: "access.manage", keywords: "roles levels L0 L1 L2 L3 super admin role hierarchy org chart permissions capability matrix ceiling grants access review quarterly who can what" },
      { label: "Commission rules", href: "/admin/system/commission", capability: "money.view", keywords: "rate percentage flat fee global city tutor subject priority ladder effective take cut" },
      { label: "Routing & SLA", href: "/admin/system/routing", capability: "automation.manage", keywords: "rules round robin least loaded skill match named escalation breach queue assign owner" },
      { label: "Scheduled reports", href: "/admin/system/reports", capability: "analytics.view", keywords: "report builder email schedule saved view daily weekly recurring" },
      { label: "Teams", href: "/admin/system/teams", capability: "people.view", keywords: "squads groups membership lead" },
      { label: "Pending deletions", href: "/admin/system/deletions", capability: "people.view", keywords: "delete my account erase dpdp 30 day window cancel deletion scheduled" },
      { label: "Data retention", href: "/admin/system/retention", capability: "platform.view", keywords: "retention policy purge old logs expired sessions stale exports dry run cleanup" },
      { label: "Notifications", href: "/admin/system/notifications", capability: "settings.manage", keywords: "coverage matrix events audiences channels inapp email digest throttle dry run kill switch halt email volume guard ceiling who gets told" },
      { label: "Email templates", href: "/admin/email-templates", capability: "settings.manage", keywords: "wording subject body variable picker preview send test version history restore receipt credentials demo reminder" },

      /**
       * Phase 10's three operator surfaces. All three were built, gated and
       * tested, and none of them was in the rail — so the integrations hub,
       * the platform console and the webhook inbox existed only for somebody
       * who already knew the URL.
       *
       * Capabilities match what the routes enforce (`integrations.manage`,
       * `platform.view`), which `page-gates.test.ts` checks in both
       * directions: a rail entry that over-claims offers a link that 404s,
       * and one that under-claims hides a surface the viewer may use.
       */
      { label: "Integrations", href: "/admin/integrations", capability: "integrations.manage", keywords: "credentials api keys secrets test connection health rotate razorpay ses s3 gsc ga4 cloudinary turnstile sentry livekit turn calendar" },
      { label: "Platform", href: "/admin/platform", capability: "platform.view", keywords: "vps server pm2 nginx postgres connections deploy history tls expiry ses quota bounce s3 usage scheduled work logs tail observability" },
      { label: "Webhook inbox", href: "/admin/webhooks", capability: "integrations.manage", keywords: "inbound razorpay ses signature verified rejected replay failure queue raw payload" },

      { label: "Settings", href: "/admin/settings", capability: "settings.manage", keywords: "configuration site options" },
    ],
  },
];

/** Flat list of every destination, for the command palette and breadcrumbs. */
export const NAV_ITEMS: Array<NavItem & { group: string }> = NAV_GROUPS.flatMap((group) =>
  group.items.map((item) => ({ ...item, group: group.label })),
);

/** Every capability some rail item asks for — what the shell resolves once per request. */
export const NAV_CAPABILITIES: string[] = [
  ...new Set(NAV_ITEMS.flatMap((item) => (item.capability ? [item.capability] : []))),
];

/**
 * The rail a person holding `held` should see: items they cannot open are
 * dropped, and so is any group left empty. A courtesy, never the boundary —
 * every route still enforces its own capability.
 */
export function visibleNavGroups(held: ReadonlySet<string>, groups: NavGroup[] = NAV_GROUPS): NavGroup[] {
  return groups
    .map((group) => ({ ...group, items: group.items.filter((item) => !item.capability || held.has(item.capability)) }))
    .filter((group) => group.items.length > 0);
}

/** Normalise a pathname for comparison: no trailing slash, no query. */
export function normalisePath(pathname: string): string {
  const path = pathname.split("?")[0]?.split("#")[0] ?? pathname;
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

/**
 * Is `item` the destination the given pathname belongs to?
 *
 * Exact match, or a path segment below it (so /admin/pages/123/edit lights up
 * "Pages"), or one of the item's extra `match` prefixes. The segment boundary
 * check matters: /admin/tutor-signups must not light up /admin/tutors.
 */
export function isNavItemActive(item: NavItem, pathname: string): boolean {
  const current = normalisePath(pathname);
  const candidates = [item.href, ...(item.match ?? [])].map(normalisePath);

  return candidates.some((candidate) => {
    if (current === candidate) return true;
    // A hub whose children are rail items of their own matches itself only.
    if (item.exact) return false;
    // "/admin" is every admin page's prefix, so it only ever matches exactly.
    if (candidate === "/admin") return false;
    if (!current.startsWith(`${candidate}/`)) return false;
    // A rail item nested below this one owns its own subtree: /admin/people
    // keeps a person's page, /admin/people/hierarchy belongs to Org chart.
    return !NAV_ITEMS.some((other) => {
      const href = normalisePath(other.href);
      return href.startsWith(`${candidate}/`) && (current === href || (!other.exact && current.startsWith(`${href}/`)));
    });
  });
}

/** The group that owns the current path, if any. */
export function activeGroupId(pathname: string): string | null {
  for (const group of NAV_GROUPS) {
    if (group.items.some((item) => isNavItemActive(item, pathname))) return group.id;
  }
  return null;
}

/**
 * Breadcrumbs derived from the route — never hardcoded.
 * /admin/pages/abc/edit  →  Content › Pages › Edit
 */
export function breadcrumbsFor(pathname: string): Array<{ label: string; href?: string }> {
  const current = normalisePath(pathname);
  if (current === "/admin" || current === "/admin/dashboard") return [{ label: "Home" }];

  const owner = NAV_ITEMS.find((item) => isNavItemActive(item, current));
  if (!owner) return [{ label: "Admin" }];

  const crumbs: Array<{ label: string; href?: string }> = [
    { label: owner.group },
    { label: owner.label, href: owner.href },
  ];

  // Slice by the candidate that actually matched, not by owner.href: for an
  // alias (/admin/seo-generator -> AI generator) the two differ, and slicing by
  // the shorter href left a fragment that rendered as a crumb called "Ator".
  const matched = [owner.href, ...(owner.match ?? [])]
    .map(normalisePath)
    .filter((candidate) => current === candidate || current.startsWith(`${candidate}/`))
    .sort((a, b) => b.length - a.length)[0] ?? normalisePath(owner.href);
  const rest = current.slice(matched.length).split("/").filter(Boolean);
  for (const segment of rest) {
    if (looksLikeId(segment)) continue;
    crumbs.push({ label: titleCase(segment) });
  }

  // The last crumb is where you are, so it is not a link.
  const last = crumbs[crumbs.length - 1];
  if (last) delete last.href;
  return crumbs;
}

/**
 * Ids are noise in a breadcrumb, so they are dropped and only action segments
 * are named. Action segments ("edit", "internal-links", "seo") are words and
 * carry no digits; cuids, uuids and numeric ids all do. Matching on "digits
 * present" rather than on a hex pattern is what makes this work for cuids like
 * `clx9h2k1a0000abcd`, whose letters run past `f`.
 */
function looksLikeId(segment: string): boolean {
  // A positive test, not "contains a digit": the old rule swallowed real slugs
  // like `top-10-ib-tips` and `sector-56`, which made a blog post's breadcrumb
  // identical to the blog index's and removed the link back up.
  if (/^\d+$/.test(segment)) return true;
  // uuid
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)) return true;
  // cuid / cuid2 / nanoid: one token, no separators, long, mixed alphanumeric
  return segment.length >= 12 && /^[a-z0-9]+$/i.test(segment) && /\d/.test(segment) && /[a-z]/i.test(segment);
}

function titleCase(segment: string): string {
  const spaced = segment.replace(/[-_]/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
