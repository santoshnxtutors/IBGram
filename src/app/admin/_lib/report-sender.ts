import "server-only";

import { prisma } from "@/lib/db";
import { sendMailRaw } from "@/lib/mail";
import { SITE_URL } from "@/lib/seo/slug-utils";
import { serialiseFilters } from "../_ui/ledger-filters";
import { effectiveCapabilities, type StaffLevelName } from "./capabilities";
import { computeNextRun, dueReports, markReportRun } from "./reports";
import { GRANT_SELECT, LEGACY_GRANT_SELECT, ROLE_SELECT, roleOf, withRoleFallback } from "./role-columns";
import {
  DEFAULT_DENSITY,
  isSavedViewDensity,
  sanitiseColumns,
  sanitiseClauses,
  viewHref,
  withoutWithheld,
} from "./saved-views";
import { countMatching, isQueryableSurface } from "./surface-query";

/**
 * Mail every scheduled report that is due.
 *
 * Called from the tick ROUTE, never from `src/lib/automation/tick.ts`: that file
 * also runs under node via scripts/automation/run-tick.ts, and this module
 * imports server-only code.
 *
 * The email carries the report's name, a row count and a link to the saved
 * view — no rows and no personal data, so the export-approval rule is not
 * bypassed by a timer. Reading the rows still takes signing in.
 */
export async function sendDueReports(now: Date = new Date()): Promise<{ due: number; sent: number; failed: number }> {
  const due = await dueReports(now);
  let sent = 0;
  let failed = 0;

  for (const report of due) {
    // Claim first (compare-and-swap on nextRunAt), so two overlapping ticks
    // cannot both send the same report.
    const claimed = await prisma.scheduledReport.updateMany({
      where: { id: report.id, active: true, nextRunAt: report.nextRunAt },
      data: { nextRunAt: computeNextRun(report, now) },
    });
    if (claimed.count === 0) continue;

    let error: string | null = null;
    try {
      const view = await prisma.savedView.findUnique({
        where: { id: report.savedViewId },
        select: { id: true, surface: true, filters: true, columns: true, sort: true, density: true },
      });
      if (!view) throw new Error("The saved view behind this report no longer exists.");
      // countMatching answers 0 for a list it cannot query; mailing "0 rows" would be false.
      if (!isQueryableSurface(view.surface)) {
        throw new Error("A scheduled report cannot count the list this view is on, so nothing was sent.");
      }

      // The owner's access today, not when the view was saved: a money filter
      // they have since lost must stop answering, and so must the whole report
      // once they can no longer export.
      const capabilities = await ownerCapabilities(report.staffId, now);
      if (!capabilities?.has("data.export")) {
        throw new Error("The report's owner can no longer export, so nothing was sent.");
      }
      const { filters: clauses, sort } = withoutWithheld(
        view.surface,
        { filters: sanitiseClauses(view.filters), sort: view.sort },
        capabilities,
      );
      // Counted inside the report owner's territory, the same rows the link
      // shows them: a Gurgaon operator's report must not mail a national total.
      const scopes = await prisma.staffScope.findMany({
        where: { staffId: report.staffId },
        select: { kind: true, refId: true, startedAt: true, endedAt: true },
      });
      const count = await countMatching(view.surface, serialiseFilters(clauses), { scopes, capabilities });
      const link = `${SITE_URL}${viewHref(`/admin/${view.surface}`, {
        id: view.id,
        filters: clauses,
        columns: sanitiseColumns(view.columns),
        sort,
        density: isSavedViewDensity(view.density) ? view.density : DEFAULT_DENSITY,
      })}`;
      const mail = reportMail(report.name, count, now, link);

      const misses: string[] = [];
      for (const to of report.recipients) {
        if (!(await sendMailRaw({ to, ...mail }))) misses.push(to);
      }
      if (misses.length > 0) error = `Could not send to ${misses.length} of ${report.recipients.length} recipients.`;
    } catch (caught) {
      error = caught instanceof Error ? caught.message : "The report could not be sent.";
    }

    await markReportRun({ id: report.id, error });
    if (error) failed += 1;
    else sent += 1;
  }

  return { due: due.length, sent, failed };
}

/** What the report's owner holds now, read as `getStaffContext` reads it; null when they are gone or not active. */
async function ownerCapabilities(staffId: string, now: Date): Promise<ReadonlySet<string> | null> {
  const { result, rolesReady } = await withRoleFallback((withRoles) =>
    prisma.staffMember.findUnique({
      where: { id: staffId },
      select: {
        level: true,
        status: true,
        ...(withRoles ? ROLE_SELECT : {}),
        grants: { select: withRoles ? GRANT_SELECT : LEGACY_GRANT_SELECT },
      },
    }),
  );
  const staff = result as {
    level: string;
    status: string;
    role?: { capabilities: string[] } | null;
    grants: Array<{ capability: string; expiresAt: Date | null; effect?: string | null }>;
  } | null;
  if (!staff || staff.status !== "active") return null;
  return effectiveCapabilities(staff.level as StaffLevelName, staff.grants, now, roleOf(staff, rolesReady));
}

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function reportMail(name: string, count: number, at: Date, link: string) {
  const when = at.toISOString().slice(0, 16).replace("T", " ");
  const rows = `${count} row${count === 1 ? "" : "s"}`;
  return {
    subject: `${name}: ${rows}`,
    text: `${name}\n${rows} match this view at ${when} UTC.\n\nOpen it: ${link}\n`,
    html: `<p><strong>${escape(name)}</strong></p><p>${rows} match this view at ${when} UTC.</p><p><a href="${escape(link)}">Open the view</a></p>`,
  };
}
