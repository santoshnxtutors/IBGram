import { redirect } from "next/navigation";
import Link from "next/link";
import { AdminShell } from "../_components/AdminShell";
import { AdminCard, AdminDataTable, AdminStatusBadge } from "../_components/AdminPrimitives";
import { can, canSeeContactDetails, getStaffContext } from "../_lib/access";
import { getAdminDashboardSummary, type AdminDashboardSummary } from "@/lib/admin/dashboard";
import { getAdminAnalytics } from "@/lib/admin/analytics";
import {
  ActivityLogs,
  AnalyticsUnavailable,
  Breakdowns,
  BusinessPulse,
  CardHeading,
  DegradedNotice,
  NeedsAttention,
  SectionHeading,
  StatRail,
  Stat,
  TrendCharts,
} from "./AnalyticsSections";
import { ResponseBands } from "./ResponseBands";

export const dynamic = "force-dynamic";

function timestamp(value: string | Date) {
  const date = typeof value === "string" ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? "—" : date.toISOString().slice(0, 16).replace("T", " ");
}

const JUMPS = [
  { id: "business", label: "Business" },
  { id: "content", label: "Content & SEO" },
  { id: "inventory", label: "Inventory" },
  { id: "activity", label: "Activity" },
];

/** One compact line instead of a full-width banner — the state still reads at a glance. */
function ConnectionBanner({ state, error }: { state: AdminDashboardSummary["state"]; error: string | null }) {
  if (state === "live") return null;

  if (state === "empty") {
    return (
      <div className="mb-5 rounded-xl border border-[var(--ac-azure-500)] bg-[var(--ac-azure-50)] p-4">
        <p className="text-xs font-black uppercase tracking-[0.16em] text-[var(--ac-azure-600)]">Database connected · no content yet</p>
        <p className="mt-2 text-sm font-medium leading-relaxed text-[var(--ac-azure-600)]">Prisma is reachable but the tables are empty. Populate them in one command:</p>
        <pre className="mt-3 overflow-auto rounded-md bg-[var(--ac-surface-2)] p-3 text-xs leading-6 text-[var(--ac-ok)]">
          <code>npm run db:import-all</code>
        </pre>
      </div>
    );
  }

  return (
    <div className="mb-5 rounded-xl border border-[var(--ac-orange-500)] bg-[var(--ac-warn-50)] p-4">
      <p className="text-xs font-black uppercase tracking-[0.16em] text-[var(--ac-warn)]">Database unreachable</p>
      <p className="mt-2 text-sm font-medium leading-relaxed text-[var(--ac-warn)]">
        The admin app cannot reach PostgreSQL via Prisma. Check <code>DATABASE_URL</code>, network reachability to the DB host, and run{" "}
        <code>npx prisma migrate deploy</code> if the schema is missing.
      </p>
      {error && <p className="mt-3 rounded-md bg-[var(--ac-surface-2)] p-3 font-mono text-xs leading-6 text-[var(--ac-warn)]">{error}</p>}
    </div>
  );
}

export default async function AdminDashboardPage() {
  // Sequential on purpose: with no PRISMA_CONNECTION_LIMIT set the pool is a
  // single connection, so running both query sets at once would only queue.
  // Gate before the queries, not only in AdminShell: an anonymous hit should cost nothing.
  if (!(await getStaffContext())) redirect("/admin/login/");
  const summary = await getAdminDashboardSummary();
  const analytics = await getAdminAnalytics();

  /*
   * This page is everyone's home page, so it carries no requireCapability() —
   * gating it would lock a viewer out of the console entirely. The money on it
   * is the exception: /admin/payments enforces money.view, and this dashboard
   * was rendering the same revenue totals and the same per-order customer names
   * to anyone signed in, which made that gate decorative. Resolved once here
   * and passed down, so one query answers it for every section.
   */
  const showMoney = await can("money.view");
  // Same reasoning for the activity logs: each one is gated on the capability
  // its own page needs, and contact details are masked below lead level.
  const [signIns, leads, people, seeContacts] = await Promise.all([
    can("logs.view"),
    can("leads.view"),
    can("people.view"),
    canSeeContactDetails(),
  ]);
  const access = { signIns, leads, people, seeContacts };

  const seoTone: "emerald" | "amber" | "rose" =
    summary.seo.avgSeoScore >= 75 ? "emerald" : summary.seo.avgSeoScore >= 50 ? "amber" : "rose";
  const missingMeta = summary.seo.missingMetaTitle + summary.seo.missingMetaDescription;
  const allPages = summary.pages.total + summary.tutorPages.total + summary.cms.blogPosts;

  return (
    <AdminShell>
      {/* ───────────── command bar ───────────── */}
      {/* Work first. The page title is a label, not a billboard. */}
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3 border-b border-[var(--ac-line)] pb-4">
        <div className="min-w-0">
          <h1 className="ac-title">Control overview</h1>
          <p className="mt-1 text-[length:var(--ac-text-base)] text-[var(--ac-ink-2)]">
            Everything running on IB Gram, live from PostgreSQL.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[length:var(--ac-text-xs)] text-[var(--ac-ink-3)]">
          {summary.state === "live" && (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-[6px] rounded-full bg-[var(--ac-green-600)]" />
              Live · {analytics.dbLatencyMs} ms
            </span>
          )}
          <span className="ac-data">{timestamp(analytics.generatedAt)} UTC</span>
          <nav className="flex flex-wrap gap-3">
            {JUMPS.map((j) => (
              <a key={j.id} href={`#${j.id}`} className="ac-section hover:text-[var(--ac-navy-500)]">
                {j.label}
              </a>
            ))}
          </nav>
        </div>
      </header>

      <ConnectionBanner state={summary.state} error={summary.error} />
      <DegradedNotice degraded={analytics.degraded} />

      {/* ───────────── what needs an admin ───────────── */}
      {/* Phase 4: how fast demand is answered.
          OUTSIDE the analytics ternary on purpose — it runs its own queries and
          returns null on its own failure, so it neither depends on the shared
          analytics loader nor disappears when that loader degrades. */}
      <ResponseBands />

      {analytics.state === "ok" ? (
        <NeedsAttention analytics={analytics} showMoney={showMoney} />
      ) : (
        <AnalyticsUnavailable analytics={analytics} />
      )}

      {/* ───────────── business ───────────── */}
      {analytics.state === "ok" && (
        <section className="mt-8">
          <SectionHeading
            id="business"
            title="Business"
            // The hint has to match the tiles underneath it: promising "money in"
            // to someone the rail shows no money to reads as a loading failure.
            hint={
              showMoney
                ? "Money in, demand coming through, and the people on both sides of it."
                : "Demand coming through, and the people on both sides of it."
            }
          />
          <BusinessPulse analytics={analytics} showMoney={showMoney} />
          <div className="mt-4">
            <TrendCharts analytics={analytics} showMoney={showMoney} />
          </div>
        </section>
      )}

      {/* ───────────── content & SEO ───────────── */}
      <section className="mt-8">
        <SectionHeading id="content" title="Content & SEO" hint="Generated routes, tutor pages, the location tree and indexing health." />

        <StatRail className="sm:grid-cols-2 xl:grid-cols-4">
          <Stat big label="Pages total" value={allPages} href="/admin/pages" detail={`${summary.pages.total} generated · ${summary.tutorPages.total} tutor reach · ${summary.cms.blogPosts} blog`} />
          <Stat big label="Published" value={summary.pages.published} tone="emerald" href="/admin/pages?status=published" detail={`${summary.pages.draft} drafts · ${summary.pages.approved} approved`} />
          <Stat
            big
            label="Needs review"
            value={summary.pages.needsReview}
            tone={summary.pages.needsReview > 0 ? "amber" : "emerald"}
            href="/admin/pages?status=needs_review"
            detail="Approve or revise before publishing"
          />
          <Stat big label="Average SEO score" value={summary.seo.avgSeoScore} tone={seoTone} href="/admin/seo" detail="Average GeneratedPage.qualityScore" />

          <Stat label="Tutors" value={summary.tutors.total} href="/admin/tutors" detail={`${summary.tutors.active} active · ${summary.tutors.verified} verified`} />
          <Stat
            label="Tutors missing location"
            value={summary.tutors.missingLocation}
            tone={summary.tutors.missingLocation > 0 ? "amber" : "emerald"}
            href="/admin/tutors"
            detail="No TutorLocation rows"
          />
          <Stat label="Tutor reach pages" value={summary.tutorPages.total} href="/admin/tutor-reach" detail={`${summary.tutorPages.published} published`} />
          <Stat label="Cities covered" value={summary.locations.cities} href="/admin/locations" detail={`${summary.locations.countries} countries · ${summary.locations.states} states`} />

          <Stat label="Areas / sectors / societies" value={`${summary.locations.areas} / ${summary.locations.sectors} / ${summary.locations.societies}`} href="/admin/locations" detail="Micro-locations in the location tree" />
          <Stat label="Generated area pages" value={summary.pages.byType.area} href="/admin/pages?group=local" />
          <Stat label="Generated sector pages" value={summary.pages.byType.sector} href="/admin/pages?group=local" />
          <Stat label="Generated society pages" value={summary.pages.byType.society} href="/admin/pages?group=local" />

          <Stat label="Noindex pages" value={summary.pages.noindex} tone={summary.pages.noindex > 0 ? "amber" : "slate"} detail="Excluded from sitemap.xml" />
          <Stat
            label="Broken / unlinked targets"
            value={summary.internalLinks.withoutTarget}
            tone={summary.internalLinks.withoutTarget > 0 ? "rose" : "emerald"}
            href="/admin/internal-links?only=broken"
            detail={`${summary.internalLinks.total} internal links total`}
          />
          <Stat
            label="Missing metadata"
            value={missingMeta}
            tone={missingMeta > 0 ? "rose" : "emerald"}
            href="/admin/seo"
            detail={`${summary.seo.missingMetaTitle} titles · ${summary.seo.missingMetaDescription} descriptions`}
          />
          <Stat label="Sitemap entries" value={summary.seo.sitemapEntries} tone="sky" detail={`${summary.pages.sitemapIncluded} pages flagged for sitemap`} />
        </StatRail>

        <div className="mt-4 grid gap-4 xl:grid-cols-3">
          <AdminCard className="xl:col-span-2">
            <CardHeading title="Page pipeline" hint="Where every generated page sits right now." href="/admin/pages" />
            <StatRail className="sm:grid-cols-2 xl:grid-cols-4">
              {(
                [
                  ["Published", summary.pages.published, "bg-[var(--ac-navy-500)]"],
                  ["Approved", summary.pages.approved, "bg-[var(--ac-azure-500)]"],
                  ["Needs review", summary.pages.needsReview, "bg-[var(--ac-orange-500)]"],
                  ["Draft", summary.pages.draft, "bg-[var(--ac-danger)]"],
                ] as const
              ).map(([label, value, color]) => {
                const width = Math.min(100, Math.round((value / Math.max(1, summary.pages.total)) * 100));
                return (
                  <div key={label} className="rounded-xl border border-[var(--ac-line)] bg-[var(--ac-surface-2)] p-3.5">
                    <p className="text-[10px] font-black uppercase tracking-[0.18em] text-[var(--ac-ink-3)]">{label}</p>
                    <p className="mt-2 text-2xl font-black leading-none text-[var(--ac-ink)]">{value}</p>
                    <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--ac-surface)]">
                      <div className={`${color} h-full rounded-full`} style={{ width: `${width}%` }} />
                    </div>
                    <p className="mt-1.5 text-[10px] font-bold text-[var(--ac-ink-3)]">{width}% of all pages</p>
                  </div>
                );
              })}
            </StatRail>
          </AdminCard>

          <AdminCard>
            <CardHeading title="SEO governance" href="/admin/seo" />
            <div className="grid grid-cols-2 gap-3">
              {(
                [
                  ["Redirects", summary.seo.activeRedirects, `${summary.seo.redirects} total`],
                  ["Canonicals", summary.seo.canonicals, undefined],
                  ["Robots rules", summary.seo.robotsRules, undefined],
                  ["Sitemap entries", summary.seo.sitemapEntries, undefined],
                  ["Missing H1", summary.seo.missingH1, undefined],
                  ["Missing canonical", summary.seo.missingCanonical, undefined],
                ] as const
              ).map(([label, value, hint]) => (
                <div key={label} className="rounded-xl border border-[var(--ac-line)] bg-[var(--ac-surface-2)] p-3">
                  <p className="text-[10px] font-black uppercase tracking-[0.16em] text-[var(--ac-ink-3)]">{label}</p>
                  <p className="mt-1 text-2xl font-black leading-none text-[var(--ac-ink)]">{value}</p>
                  {hint && <p className="mt-1 text-[10px] font-semibold text-[var(--ac-ink-3)]">{hint}</p>}
                </div>
              ))}
            </div>
          </AdminCard>
        </div>
      </section>

      {/* ───────────── inventory ───────────── */}
      <section className="mt-8">
        <SectionHeading id="inventory" title="Inventory" hint="Everything the CMS holds, and the latest page edits." />
        <div className="grid gap-4 xl:grid-cols-3">
          <AdminCard>
            <CardHeading title="CMS inventory" href="/admin/homepage" />
            <ul className="space-y-2 text-sm font-bold text-[var(--ac-ink-2)]">
              {(
                [
                  ["Homepage sections", summary.cms.homepageSections, "/admin/homepage"],
                  ["Testimonials", summary.cms.testimonials, "/admin/testimonials"],
                  ["Success stories", summary.cms.successStories, "/admin/success-stories"],
                  ["Blog posts", summary.cms.blogPosts, "/admin/blog"],
                  ["Blog categories", summary.cms.blogCategories, "/admin/blog"],
                  ["FAQ items", summary.cms.faqItems, "/admin/faqs"],
                  ["Navigation menus", `${summary.cms.navigationMenus} (${summary.cms.navigationMenuItems} items)`, "/admin/menus"],
                  ["Footer blocks", summary.cms.footerBlocks, "/admin/menus"],
                  ["CTA blocks", summary.cms.ctaBlocks, "/admin/homepage"],
                  ["Media assets", summary.cms.mediaAssets, "/admin/assets"],
                  ["Admin & app users", `${summary.users.total} (${summary.users.active} active)`, "/admin/people"],
                ] as const
              ).map(([label, value, href]) => (
                <li key={label}>
                  <Link href={href} className="flex items-center justify-between rounded-lg px-2 py-1.5 transition-colors hover:bg-[var(--ac-azure-50)] hover:text-[var(--ac-ink)]">
                    <span>{label}</span>
                    <span className="text-[var(--ac-ink)]">{value}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </AdminCard>

          <AdminCard className="xl:col-span-2">
            <CardHeading title="Recently updated pages" hint="The last ten edits across every generated route." href="/admin/pages" />
            <AdminDataTable
              columns={["Path", "Title", "Status", "Updated"]}
              empty="No GeneratedPage rows yet. Run npm run db:import-all to populate."
              rows={summary.activity.recentPageUpdates.map((page) => [
                <code key={`p-${page.id}`} className="text-xs text-[var(--ac-ink-2)]">{page.fullPath}</code>,
                page.title ?? "Untitled",
                <AdminStatusBadge key={page.id} status={page.status as never} />,
                timestamp(page.updatedAt),
              ])}
            />
          </AdminCard>
        </div>

        {analytics.state === "ok" && (
          <div className="mt-4">
            <Breakdowns analytics={analytics} />
          </div>
        )}
      </section>

      {/* ───────────── activity ───────────── */}
      <section className="mt-8">
        <SectionHeading
          id="activity"
          title="Activity"
          hint={`Who did what, when — publishing, admin actions, sign-ins${showMoney ? ", money" : ""} and bookings.`}
        />

        <div className="grid gap-4 xl:grid-cols-2">
          <AdminCard>
            <CardHeading title="Page publish log" hint="Edits and publishes on generated pages." href="/admin/pages" />
            <AdminDataTable
              columns={["Time", "Action", "Page", "From → To"]}
              empty="No publish events yet. Edit and save any page to record one."
              rows={summary.activity.recentPagePublishLogs.map((log) => [
                timestamp(log.createdAt),
                log.action,
                <code key={`pp-${log.id}`} className="text-xs text-[var(--ac-ink-2)]">{log.pagePath ?? log.pageTitle ?? log.pageId}</code>,
                <span key={`s-${log.id}`} className="text-xs font-semibold text-[var(--ac-ink-2)]">
                  {log.fromStatus ?? "—"} → {log.toStatus ?? "—"}
                </span>,
              ])}
            />
          </AdminCard>

          {signIns && (
          <AdminCard>
            <CardHeading title="Admin audit" hint="Every authenticated mutation." href="/admin/audit-logs" />
            <AdminDataTable
              columns={["Time", "Actor", "Action", "Entity"]}
              empty="No AuditLog rows yet. Authenticated mutations record here."
              rows={summary.activity.recentAuditLogs.map((log) => [
                timestamp(log.createdAt),
                log.actor ?? "system",
                log.action,
                `${log.entityType}${log.entityId ? `:${log.entityId.slice(0, 8)}` : ""}`,
              ])}
            />
          </AdminCard>
          )}
        </div>

        {analytics.state === "ok" && (
          <div className="mt-4">
            <ActivityLogs analytics={analytics} showMoney={showMoney} access={access} />
          </div>
        )}
      </section>
    </AdminShell>
  );
}
