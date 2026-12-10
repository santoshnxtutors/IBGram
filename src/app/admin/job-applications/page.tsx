import { prisma } from "@/lib/db";
import { AdminShell } from "../_components/AdminShell";
import { AdminCard, AdminEmptyState, AdminMetricCard, AdminPageHeader, adminFilterHref } from "../_components/AdminPrimitives";
import { can, canSeeContactDetails, requireCapability, type StaffContext } from "../_lib/access";
import { maskEmail, maskPhone } from "../_lib/masking";
import { scopeWhere, withScope } from "../_lib/scope";
import { JobApplicationsClient } from "./JobApplicationsClient";

export const dynamic = "force-dynamic";

type ApplicationWithJob = Awaited<ReturnType<typeof prisma.jobApplication.findMany>>[number] & {
  job?: { slug: string; title: string; department: string } | null;
};

/**
 * Phase 9 lane D: the demand-desk row behind each application.
 *
 * `/api/jobs/[slug]/applications` and `/api/tutor-applications` both call
 * `ingestLead` with `sourceType: "JobApplication"`, so a new application is
 * already a `Lead` and already appears on /admin/demand. This page never said
 * so, which left two queues over the same people with no way to tell whether
 * the other one knew about a given person.
 *
 * One extra query keyed on `(sourceType, sourceId)` — the same natural key
 * ingestion is idempotent on. A missing row is the fact worth showing: it
 * means that application never reached the desk, which was true of all 30 live
 * rows before `database/migrations/phase9/003-backfill-job-application-leads.sql`.
 */
type LeadLink = { leadId: string; stage: string; owner: string | null; closed: boolean };

async function leadsForApplications(
  ids: string[],
  viewer: StaffContext,
): Promise<{ links: Map<string, LeadLink>; onDesk: number }> {
  const out = new Map<string, LeadLink>();
  let onDesk = 0;
  if (ids.length === 0) return { links: out, onDesk };

  // The link names the lead's owner and stage, so it follows the desk's own
  // territory and record reach: no chip for a lead this viewer cannot open.
  const where = { sourceType: "JobApplication", sourceId: { in: ids } };
  const scope = scopeWhere(viewer, "demand");
  try {
    const [leads, total] = await Promise.all([
      prisma.lead.findMany({
        where: withScope(where, scope),
        select: {
          id: true,
          sourceId: true,
          stage: true,
          closedAt: true,
          owner: { select: { user: { select: { username: true } } } },
        },
      }),
      // A lead outside their reach still reached the desk. Counted (a number,
      // nothing about the lead) so the banner does not call it missing.
      scope ? prisma.lead.count({ where }) : null,
    ]);
    onDesk = total ?? leads.length;
    for (const lead of leads) {
      out.set(lead.sourceId, {
        leadId: lead.id,
        stage: lead.stage,
        owner: lead.owner?.user?.username ?? null,
        closed: lead.closedAt !== null,
      });
    }
  } catch {
    // The desk being unreadable must not blank the applications queue, which
    // is the thing this page exists for. The chips simply do not render.
  }
  return { links: out, onDesk };
}

export default async function AdminJobApplicationsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  // Every row carries an applicant's name, email, phone, resume and photo. That
  // is people's contact data, so reading the queue needs people.view.
  const ctx = await requireCapability("people.view");
  // Owners and leads read contact details as they are; everyone else gets the
  // masked string plus a logged, reason-gated reveal. Masked HERE, so the real
  // value is never in the page source for someone who did not reveal it.
  // Expected pay is money: without money.view it is not even read, so it is
  // absent from the page source and the card has no Compensation line at all.
  const [showContact, showPay] = await Promise.all([canSeeContactDetails(), can("money.view")]);
  let items: ApplicationWithJob[] = [];
  let dbError: string | null = null;

  try {
    items = await prisma.jobApplication.findMany({
      orderBy: [{ createdAt: "desc" }],
      take: 300,
      include: { job: { select: { slug: true, title: true, department: true } } },
      omit: { expectedCompensation: !showPay },
    });
  } catch (err) {
    dbError = err instanceof Error ? err.message : String(err);
  }

  const { links: leadByApplication, onDesk } = await leadsForApplications(items.map((item) => item.id), ctx);

  const serialised = items.map((item) => ({
    lead: leadByApplication.get(item.id) ?? null,
    id: item.id,
    jobId: item.jobId,
    jobTitleSnapshot: item.jobTitleSnapshot,
    status: item.status,
    firstName: item.firstName,
    lastName: item.lastName,
    email: showContact ? item.email : maskEmail(item.email),
    phone: item.phone ? (showContact ? item.phone : maskPhone(item.phone)) : null,
    currentLocation: item.currentLocation,
    currentRole: item.currentRole,
    experienceYears: item.experienceYears,
    noticePeriod: item.noticePeriod,
    ...(showPay ? { expectedCompensation: item.expectedCompensation } : {}),
    linkedInUrl: item.linkedInUrl,
    portfolioUrl: item.portfolioUrl,
    resumeUrl: item.resumeUrl,
    resumeFilename: item.resumeFilename,
    photoUrl: item.photoUrl,
    photoFilename: item.photoFilename,
    coverLetter: item.coverLetter,
    answersJson: item.answersJson,
    adminNotes: item.adminNotes,
    createdAt: item.createdAt.toISOString(),
    job: item.job ?? null,
  }));

  const received = serialised.filter((item) => item.status === "received").length;
  const reviewing = serialised.filter((item) => item.status === "reviewing").length;
  const shortlisted = serialised.filter((item) => item.status === "shortlisted").length;
  const offDesk = serialised.length - onDesk;
  const { status: filter } = await searchParams;
  // Clicking a metric card filters the list below; clicking it again clears it.
  const href = (value: string) => adminFilterHref("/admin/job-applications", { status: filter }, "status", value);
  const visible = filter ? serialised.filter((item) => item.status === filter) : serialised;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Careers"
        title="Job Applications"
        description="Review applications submitted from public job pages. Click any box below to filter the list, update statuses, inspect resumes, and keep internal notes. Every application is also a lead on the demand desk — each card links to its row there."
      />
      <div className="mb-5 grid gap-4 md:grid-cols-4">
        <AdminMetricCard label="All applications" value={serialised.length} href="/admin/job-applications" active={!filter} />
        <AdminMetricCard label="Received" value={received} tone="amber" href={href("received")} active={filter === "received"} />
        <AdminMetricCard label="Reviewing" value={reviewing} tone="sky" href={href("reviewing")} active={filter === "reviewing"} />
        <AdminMetricCard label="Shortlisted" value={shortlisted} tone="emerald" href={href("shortlisted")} active={filter === "shortlisted"} />
      </div>

      {/* Said rather than left to be noticed: an application with no Lead row
          is invisible to routing, the SLA clock and the funnel, and the only
          symptom is a report that quietly undercounts. */}
      {!dbError && offDesk > 0 && (
        <div className="mb-5 rounded-lg border border-[var(--ac-line)] bg-[var(--ac-surface)] p-4">
          <p className="text-sm font-bold text-[var(--ac-ink)]">
            {offDesk} of {serialised.length} application{serialised.length === 1 ? "" : "s"} never reached the demand desk.
          </p>
          <p className="mt-1 text-xs font-semibold text-[var(--ac-ink-2)]">
            New applications are routed automatically. These predate that, so they carry no owner, no SLA clock
            and no place in the funnel. Run{" "}
            <code className="font-mono">database/migrations/phase9/003-backfill-job-application-leads.sql</code>{" "}
            to put them there — it maps each application&rsquo;s own status onto a pipeline stage and is safe to
            run twice.
          </p>
        </div>
      )}

      <AdminCard>
        {dbError ? (
          <AdminEmptyState title="Database not reachable" detail={dbError} />
        ) : (
          <JobApplicationsClient items={visible} contactVisible={showContact} payVisible={showPay} />
        )}
      </AdminCard>
    </AdminShell>
  );
}
