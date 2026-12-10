import type { NextRequest } from "next/server";

import { eraseDueDeletions } from "@/app/admin/_lib/account-deletion";
import { sendMonthlyInvoices } from "@/app/admin/_lib/invoice-mail";
import { sendDueReports } from "@/app/admin/_lib/report-sender";
import { tick } from "@/lib/automation/tick";
import { recordJobRun } from "@/lib/platform/jobs";

export const dynamic = "force-dynamic";

/**
 * The scheduler tick, over HTTP: point a cron at this and scheduled rules run.
 *
 * The sweep itself lives in `src/lib/automation/tick.ts`. This file is the
 * gate and nothing else — a `route.ts` may only export the HTTP verbs, so a
 * sweep defined here could never be imported, and the engine could only be
 * exercised through a running web server. Splitting them means the same code
 * path can be run locally from `scripts/automation/run-tick.ts` before any of
 * it is deployed.
 *
 * Authenticated by a shared secret rather than by the admin session, for the
 * same reason the lead SLA sweep is: a scheduler has no cookie. The auth block
 * below is deliberately identical to `/api/leads/sweep` — same env-var-or-
 * refuse rule, same 404-not-401, same constant-time compare — so the two cron
 * endpoints cannot drift into having different gates, which is how one of a
 * pair ends up weaker than the other.
 */
export async function POST(request: NextRequest) {
  const expected = process.env.AUTOMATION_TICK_SECRET;
  if (!expected) {
    return Response.json(
      { error: "AUTOMATION_TICK_SECRET is not configured, so the scheduler is disabled." },
      { status: 503 },
    );
  }

  // Bearer header only: a secret in `?key=` lands in nginx access logs.
  const header = request.headers.get("authorization") ?? "";
  const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const key = bearer;

  if (!timingSafeEqual(key, expected)) {
    // 404, not 401: the same disclosure rule the admin routes follow. A 401
    // confirms the endpoint exists and is worth attacking.
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  try {
    const result = await tick();
    // Scheduled reports ride the same cron. Their failure is reported, never
    // allowed to fail the rule sweep.
    let reports: Awaited<ReturnType<typeof sendDueReports>> | { error: string };
    try {
      reports = (await recordJobRun("scheduled-reports", () => sendDueReports())) ?? { error: "Paused" };
    } catch (error) {
      reports = { error: error instanceof Error ? error.message : "Reports failed" };
    }
    // Self-service deletions whose 30-day window has ended. Same footing as
    // reports: reported, never allowed to fail the rule sweep.
    let deletions: Awaited<ReturnType<typeof eraseDueDeletions>> | { error: string };
    try {
      deletions = (await recordJobRun("account-deletions", () => eraseDueDeletions())) ?? { error: "Paused" };
    } catch (error) {
      deletions = { error: error instanceof Error ? error.message : "Deletion sweep failed" };
    }
    // Last month's invoices on the 1st. Same footing as reports.
    let invoices: Awaited<ReturnType<typeof sendMonthlyInvoices>> | { error: string };
    try {
      invoices = (await recordJobRun("monthly-invoices", () => sendMonthlyInvoices())) ?? { error: "Paused" };
    } catch (error) {
      invoices = { error: error instanceof Error ? error.message : "Monthly invoices failed" };
    }
    return Response.json({ ...result, reports, deletions, invoices });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Tick failed" },
      { status: 500 },
    );
  }
}

/**
 * Constant-time string comparison.
 *
 * A plain `===` on a secret leaks its length and prefix through response
 * timing. Comparing every character regardless of an early mismatch costs
 * nothing here and removes the oracle.
 */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
