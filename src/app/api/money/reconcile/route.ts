import type { NextRequest } from "next/server";

import { razorpay } from "@/lib/razorpay";
import { razorpayKeys } from "@/lib/integrations/runtime";
import {
  resolvePeriod,
  settlementLineFromRecon,
  type RazorpayReconItem,
} from "@/lib/money/settlement-import";
import type { SettlementLine } from "@/lib/money/reconcile";
import { REACH_ALL, isMissingTableError, type StaffContext } from "@/app/admin/_lib/access";
import type { Capability } from "@/app/admin/_lib/capabilities";
import { runReconciliation } from "@/app/admin/reconciliation/run-reconciliation";

export const dynamic = "force-dynamic";

/**
 * Reconciliation, as an endpoint a scheduler can call.
 *
 * Somebody has to pull the settlement report. Left to a person uploading a CSV,
 * reconciliation happens when the month is closed — which is the one time it is
 * too late to find a lost webhook, because the student has already been told
 * their payment did not go through. Pointed at by a daily cron, the mismatch
 * queue is never more than a day stale.
 *
 * Safe to call at any frequency, and that is load-bearing rather than
 * incidental: `SettlementRecord` is unique on (settlement reference, payment
 * id), so a second run over the same batch writes nothing. A scheduler that
 * fires twice, or a retry after a timeout, cannot duplicate the queue.
 *
 * Authenticated by a shared secret rather than by the admin session, because a
 * scheduler has no cookie. Without `MONEY_RECONCILE_SECRET` configured the
 * route refuses outright instead of defaulting to open — the same rule the
 * leads sweep follows, and more important here: this endpoint reads the money
 * and writes the queue the finance team works from.
 */

/** Razorpay's recon report is paged, 100 items at a time. */
const PAGE_SIZE = 100;

/**
 * A ceiling on the paging loop.
 *
 * Not expected to be reached — 10,000 settled transactions in one month is far
 * beyond current volume — but an unbounded `while` around a network call that
 * the far end could keep answering is how a cron job becomes an outage.
 */
const MAX_PAGES = 100;

/**
 * The actor a scheduled run is recorded as.
 *
 * `mutateAs` needs somebody to attribute the write to, and a cron is not a
 * staff member. Rather than borrow a real person's identity — which would put
 * their name on rows they never saw — this says what it is. The `env:` prefix
 * is what makes `mutateAs` store a null actor id instead of violating the
 * foreign key, and `viewer` because a scheduler holds no authority: it imports
 * what the gateway said and resolves nothing.
 */
const SCHEDULER: StaffContext = {
  staffId: "env:money-reconcile-cron",
  userId: "env:money-reconcile-cron",
  username: "money-reconcile-cron",
  email: null,
  level: "viewer",
  capabilities: new Set<Capability>(),
  scopes: [],
  roleId: null,
  roleName: null,
  reach: REACH_ALL,
  impersonating: null,
  ip: null,
  userAgent: null,
};

export async function POST(request: NextRequest) {
  const expected = process.env.MONEY_RECONCILE_SECRET;
  if (!expected) {
    return Response.json(
      { error: "MONEY_RECONCILE_SECRET is not configured, so scheduled reconciliation is disabled." },
      { status: 503 },
    );
  }

  // Bearer header or `?key=`, because schedulers differ in what they can send.
  const header = request.headers.get("authorization") ?? "";
  const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const key = bearer || request.nextUrl.searchParams.get("key") || "";

  if (!timingSafeEqual(key, expected)) {
    // 404, not 401: the same disclosure rule the admin routes follow. A 401
    // confirms the endpoint exists and is worth attacking.
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  if (!(await razorpayKeys())) {
    /**
     * Degraded, not failed, and above all not invented.
     *
     * Without credentials there is no report to read, and the only wrong answer
     * here is a plausible one: a run that reports "0 mismatches" would tell the
     * finance team the books agree when nothing was compared at all. So it says
     * what is missing, and `ok: false` keeps it out of any success count.
     */
    return Response.json({
      ok: false,
      configured: false,
      message:
        "Razorpay credentials are not set on this environment, so there is no settlement report to pull. Nothing was reconciled and nothing was written.",
    });
  }

  const params = request.nextUrl.searchParams;
  const period = resolvePeriod(params.get("year"), params.get("month"), params.get("day"));
  if ("error" in period) return Response.json({ error: period.error }, { status: 422 });

  try {
    const lines: SettlementLine[] = [];
    let skipped = 0;
    let fetched = 0;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const search = new URLSearchParams({
        year: String(period.year),
        month: String(period.month),
        count: String(PAGE_SIZE),
        skip: String(page * PAGE_SIZE),
      });
      if (period.day) search.set("day", String(period.day));

      const batch = await razorpay<{ items?: RazorpayReconItem[] }>(
        `/settlements/recon/combined?${search.toString()}`,
      );
      const items = batch.items ?? [];
      fetched += items.length;

      for (const item of items) {
        const line = settlementLineFromRecon(item);
        // Refunds, adjustments and transfers are counted, never dropped in
        // silence: a report whose totals do not add up is worth knowing about.
        if (line) lines.push(line);
        else skipped += 1;
      }

      if (items.length < PAGE_SIZE) break;
    }

    const run = await runReconciliation({ lines, ctx: SCHEDULER, ignored: skipped });
    return Response.json({ ok: true, period, fetched, ...run });
  } catch (error) {
    if (isMissingTableError(error)) {
      return Response.json(
        {
          ok: false,
          error:
            "The reconciliation tables do not exist on this environment yet — the Phase 5 migration has not been run.",
        },
        { status: 503 },
      );
    }
    return Response.json(
      { ok: false, error: error instanceof Error ? error.message : "Reconciliation failed" },
      { status: 500 },
    );
  }
}

/**
 * Constant-time comparison.
 *
 * A plain `===` on a secret leaks its length and prefix through response
 * timing. The cost here is a few microseconds and the alternative is a
 * guessable key on an endpoint that writes.
 */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
