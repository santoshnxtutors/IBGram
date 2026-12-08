import { AdminShell } from "../../_components/AdminShell";
import { AdminPageHeader } from "../../_components/AdminPrimitives";
import { requireCapability } from "../../_lib/access";
import { formatIstLabel, listReports, nextRuns } from "../../_lib/reports";
import { listViews, viewHref } from "../../_lib/saved-views";
import { isQueryableSurface } from "../../_lib/surface-query";
import { SURFACE_KEYS, getSurface } from "../../_lib/surfaces";
import { MetricRail } from "../../_ui/page-shell";
import { ReportsClient, type ReportRow, type ViewOption } from "./ReportsClient";

/**
 * Scheduled reports: the list, and the form that creates one.
 *
 * Everything that reads a clock or computes a send time happens here, on the
 * server, and arrives in the client as a finished label. `computeNextRun` lives
 * in a `server-only` module, a browser clock is untrustworthy, and a time
 * formatted during a client render is a hydration mismatch — three reasons for
 * the same rule.
 */

export const dynamic = "force-dynamic";
export const metadata = { title: "Scheduled reports | IB Gram Admin" };

const BASE_PATH = "/admin/system/reports";

/**
 * Every queryable surface key is also its route segment — /admin/leads,
 * /admin/tutors, /admin/people. Kept as one line rather than a second table
 * that would silently drift from SURFACES; a key that stops matching its route
 * turns this into a map.
 */
function surfacePath(surface: string): string {
  return `/admin/${surface}`;
}

export default async function ScheduledReportsPage() {
  const ctx = await requireCapability("analytics.view");

  const now = new Date();
  const held: ReadonlySet<string> = ctx.capabilities;

  let rows: ReportRow[] = [];
  let views: ViewOption[] = [];
  let loadError: string | null = null;

  try {
    const [reports, viewsBySurface] = await Promise.all([
      listReports(),
      Promise.all(SURFACE_KEYS.map((surface) => listViews({ surface }))),
    ]);

    // Own views only. `createReport` refuses a view belonging to someone else,
    // so offering a shared one would be a dropdown of guaranteed failures.
    const mine = viewsBySurface.flat().filter((view) => view.mine);
    const byId = new Map(mine.map((view) => [view.id, view]));

    // Countable lists only, for the same reason: `createReport` refuses the rest.
    views = mine
      .filter((view) => isQueryableSurface(view.surface))
      .map((view) => ({
        id: view.id,
        name: view.name,
        surfaceLabel: getSurface(view.surface)?.label ?? view.surface,
      }));

    rows = reports.map((report) => {
      const view = byId.get(report.savedViewId);
      return {
        id: report.id,
        name: report.name,
        savedViewName: report.savedViewName,
        // Links to the view with its filters and sort applied, so "what does
        // this report actually send" is one click rather than a guess.
        savedViewHref: view ? viewHref(surfacePath(view.surface), view) : null,
        surfaceLabel: getSurface(report.surface)?.label ?? report.surface,
        summary: report.summary,
        format: report.format,
        recipients: report.recipients,
        active: report.active,
        lastRunLabel: report.lastRunAt ? formatIstLabel(report.lastRunAt) : null,
        lastError: report.lastError,
        nextRunIso: report.nextRunAt ? report.nextRunAt.toISOString() : null,
        nextSends: nextRuns(report, now, 3).map((at) => ({
          at: at.toISOString(),
          label: formatIstLabel(at),
        })),
      };
    });
  } catch (error) {
    // A stored row with an impossible cadence or hour makes `nextRuns` throw,
    // so the mapping sits inside the try with the reads: one bad schedule must
    // not take the page that would let you delete it down with it.
    loadError = error instanceof Error ? error.message : "Could not load scheduled reports.";
  }

  // Where to go to make a view, when there are none: the first countable surface
  // this person can actually open, so the link is never a 404.
  const suggested =
    SURFACE_KEYS.filter(isQueryableSurface)
      .map((key) => getSurface(key))
      .find((surface) => surface && held.has(surface.viewCapability)) ?? null;

  /**
   * `data.export` is the gate on scheduling, not `analytics.view`: a report is
   * an export that repeats. Managers and leads hold analytics but not export,
   * so they can read this page and see nothing to create with — which is worth
   * saying out loud rather than leaving as an inert button.
   */
  const mayExport = held.has("data.export");

  /**
   * The cutover owner signs in from the environment and has no StaffMember row,
   * which `ScheduledReport.staffId` is a foreign key onto. Said here rather
   * than letting it surface as a save failure after the form is filled in.
   */
  const blockedReason = ctx.staffId.startsWith("env:")
    ? "Scheduled reports are filed against a staff record, and your sign-in is the environment owner rather than a staff member. Ask an owner to add you to the staff directory first."
    : null;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="System"
        title="Scheduled reports"
        description="A saved view, mailed on a timer by the automation tick. Each email carries the row count and a link to the view — never the rows themselves, so reading them still takes signing in. Changing the view changes the report."
      />

      <MetricRail
        metrics={[
          { label: "Scheduled", value: rows.length },
          { label: "Active", value: rows.filter((row) => row.active).length },
          { label: "Paused", value: rows.filter((row) => !row.active).length },
          { label: "Failing", value: rows.filter((row) => row.lastError !== null).length },
          { label: "Saved views", value: views.length },
        ]}
      />

      {loadError ? (
        <p
          role="alert"
          className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
          style={{
            background: "var(--ac-danger-50)",
            color: "var(--ac-danger)",
            fontSize: "var(--ac-text-xs)",
          }}
        >
          {loadError}
        </p>
      ) : (
        <ReportsClient
          basePath={BASE_PATH}
          reports={rows}
          views={views}
          nowIso={now.toISOString()}
          mayExport={mayExport}
          blockedReason={blockedReason}
          newViewHref={suggested ? surfacePath(suggested.key) : null}
          newViewLabel={suggested?.label ?? null}
          defaultRecipients={ctx.email ? [ctx.email] : []}
          // Must match ReportBuilder's own opening state (weekly, Monday,
          // 08:00) or the panel shows a schedule for settings it is not using.
          initialRuns={nextRuns({ cadence: "weekly", sendHour: 8, sendWeekday: 1, createdAt: now }, now, 3).map(
            (at) => ({ at: at.toISOString(), label: formatIstLabel(at) }),
          )}
        />
      )}
    </AdminShell>
  );
}
