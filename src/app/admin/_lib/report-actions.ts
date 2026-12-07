"use server";

import { revalidatePath } from "next/cache";

import { AccessDeniedError, getStaffContext } from "./access";
import { AuditRequiredError } from "./audit";
import {
  ReportError,
  createReport,
  deleteReport,
  formatIstLabel,
  listReports,
  nextRuns,
  setReportActive,
  updateReport,
  type ScheduledReport,
} from "./reports";

/**
 * Server actions behind the report builder.
 *
 * Every one returns a result object rather than throwing, for the same reason
 * the saved-view actions do: a thrown error in a server action reaches the
 * browser as an opaque digest in production, so "that address is not valid"
 * would arrive as "An error occurred in the Server Components render".
 *
 * A refusal from the capability gate is the exception — `notFound()` must
 * propagate so Next renders the 404 that hides the route's existence.
 */

export type ReportResult = { ok: true; report: ScheduledReport } | { ok: false; error: string };
export type ReportVoidResult = { ok: true; message?: string } | { ok: false; error: string };
export type ReportListResult = { ok: true; reports: ScheduledReport[] } | { ok: false; error: string };

/** One previewed send: the instant, and the IST label the form renders. */
export type ReportRunPreview = { at: string; label: string };
export type ReportPreviewResult = { ok: true; runs: ReportRunPreview[] } | { ok: false; error: string };

/**
 * Only /admin paths may be revalidated. The path arrives from the browser, and
 * `revalidatePath` on an attacker-chosen path is a way to dump someone else's
 * cache from a logged-in tab. A bad path is ignored rather than failing the
 * write that already succeeded.
 */
const ADMIN_PATH = /^\/admin(?:\/[A-Za-z0-9._~-]+)*\/?$/;

function refreshSurface(surfacePath: unknown): void {
  if (typeof surfacePath !== "string" || !ADMIN_PATH.test(surfacePath)) return;
  revalidatePath(surfacePath);
}

/** Expected failures become sentences; anything unexpected still throws. */
function readableError(caught: unknown): string {
  if (caught instanceof ReportError) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  throw caught;
}

export type CreateReportArgs = {
  savedViewId: string;
  surfacePath?: string;
  name: string;
  cadence: string;
  sendHour: number;
  sendWeekday?: number;
  recipients: string[];
  format?: string;
  reason?: string;
};

export async function createReportAction(args: CreateReportArgs): Promise<ReportResult> {
  try {
    const report = await createReport({
      savedViewId: args.savedViewId,
      name: args.name,
      cadence: args.cadence,
      sendHour: args.sendHour,
      sendWeekday: args.sendWeekday,
      recipients: args.recipients,
      format: args.format,
      reason: args.reason,
    });
    refreshSurface(args.surfacePath);
    return { ok: true, report };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}

export type UpdateReportArgs = {
  id: string;
  surfacePath?: string;
  name?: string;
  cadence?: string;
  sendHour?: number;
  sendWeekday?: number;
  recipients?: string[];
  format?: string;
  reason?: string;
};

export async function updateReportAction(args: UpdateReportArgs): Promise<ReportResult> {
  try {
    const report = await updateReport({
      id: args.id,
      name: args.name,
      cadence: args.cadence,
      sendHour: args.sendHour,
      sendWeekday: args.sendWeekday,
      recipients: args.recipients,
      format: args.format,
      reason: args.reason,
    });
    refreshSurface(args.surfacePath);
    return { ok: true, report };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}

export async function setReportActiveAction(args: {
  id: string;
  active: boolean;
  reason?: string;
  surfacePath?: string;
}): Promise<ReportResult> {
  try {
    const report = await setReportActive({ id: args.id, active: args.active, reason: args.reason });
    refreshSurface(args.surfacePath);
    return { ok: true, report };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}

export async function deleteReportAction(args: {
  id: string;
  reason: string;
  surfacePath?: string;
}): Promise<ReportVoidResult> {
  try {
    await deleteReport({ id: args.id, reason: args.reason });
    refreshSurface(args.surfacePath);
    return { ok: true, message: "Report deleted. Nothing further will be sent." };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}

export async function listReportsAction(args: { savedViewId?: string } = {}): Promise<ReportListResult> {
  try {
    return { ok: true, reports: await listReports({ savedViewId: args.savedViewId }) };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}

/**
 * The next three send times for a schedule that has not been saved yet.
 *
 * Computed here rather than in the form because `reports.ts` is `server-only`
 * and importing it into a client component breaks the bundle. The round trip
 * is worth it: a client-side copy of the schedule maths could disagree with the
 * scheduler, and a preview that lies about when a report will send is worse
 * than no preview. `now` comes from the server for the same reason — a browser
 * clock is both untrustworthy and a hydration mismatch waiting to happen.
 */
export async function previewReportRunsAction(args: {
  cadence: string;
  sendHour: number;
  sendWeekday?: number;
  /** For the monthly cadence: the day of the month it anchors to. */
  anchorAt?: string | null;
  count?: number;
}): Promise<ReportPreviewResult> {
  // Not a data read, but still gated: an ungated server action is a public
  // endpoint, and this one is reachable by anyone who can guess its id.
  const ctx = await getStaffContext();
  if (!ctx) return { ok: false, error: "Your session has expired. Sign in again." };

  try {
    const now = new Date();
    const anchored = args.anchorAt ? new Date(args.anchorAt) : now;
    const count = Math.min(Math.max(Math.trunc(args.count ?? 3), 1), 12);

    const runs = nextRuns(
      {
        cadence: args.cadence,
        sendHour: args.sendHour,
        sendWeekday: args.sendWeekday ?? 1,
        createdAt: Number.isNaN(anchored.getTime()) ? now : anchored,
      },
      now,
      count,
    );

    return { ok: true, runs: runs.map((at) => ({ at: at.toISOString(), label: formatIstLabel(at) })) };
  } catch (caught) {
    return { ok: false, error: readableError(caught) };
  }
}
