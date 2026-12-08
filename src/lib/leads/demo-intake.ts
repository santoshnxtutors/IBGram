import "server-only";

import { prisma } from "@/lib/db";

import { ingestLead } from "./ingest";

/**
 * Demo requests onto the demand desk.
 *
 * A `DemoRequest` is written by the Express backend (`POST /bookings`) and by
 * the student dashboard's own booking action, and neither process can run
 * `ingestLead` at that moment: the backend is a separate Node app with no
 * access to the Next modules, and the routing rules, SLA policy and business
 * hours all live here. So the booking modal hands the new request's id straight
 * back to `recordDemoRequestLead` (owned in seconds), and this sweep catches
 * every request that path missed — a tab closed between the two calls, the
 * dashboard's proposal-booking path — on the next tick.
 *
 * Unanswered asks only (`status: "new"`). A "scheduled" request is already
 * answered: an admin booked it (usually from a lead that already exists) or the
 * family booked a confirmed slot themselves. Filing it as a new lead would
 * start a first-response clock nobody has to beat, breach it, escalate it, and
 * count the same family twice in the funnel.
 *
 * Idempotent because `ingestLead` is: it keys the Lead on
 * `(DemoRequest, id)` and returns an existing one untouched, so a request the
 * modal already ingested costs one indexed read and is never re-routed.
 */

/** Only recent requests. Older ones predate this sweep and were never desk work. */
const WINDOW_MS = 24 * 60 * 60_000;

/** How many requests one pass reads, and how many it may ingest. */
const SCAN_LIMIT = 500;
const INGEST_LIMIT = 100;

export type DemoLeadSweepResult = { scanned: number; ingested: number; failed: number };

/**
 * ponytail: reads the window's newest 500 requests and diffs them against the
 * Lead table in memory. Past ~500 demo requests a day, swap this for a
 * NOT EXISTS query so nothing older than the newest 500 is ever skipped.
 */
export async function sweepDemoRequestLeads(now: Date = new Date()): Promise<DemoLeadSweepResult> {
  const recent = await prisma.demoRequest.findMany({
    where: { status: "new", createdAt: { gte: new Date(now.getTime() - WINDOW_MS), lte: now } },
    orderBy: { createdAt: "desc" },
    take: SCAN_LIMIT,
    select: { id: true, subject: true },
  });
  if (recent.length === 0) return { scanned: 0, ingested: 0, failed: 0 };

  const owned = await prisma.lead.findMany({
    where: { sourceType: "DemoRequest", sourceId: { in: recent.map((row) => row.id) } },
    select: { sourceId: true },
  });
  const have = new Set(owned.map((row) => row.sourceId));

  let ingested = 0;
  let failed = 0;
  for (const row of recent.filter((request) => !have.has(request.id)).slice(0, INGEST_LIMIT)) {
    // Never throws: a request that cannot be routed comes back with no lead
    // id, is counted, and the next tick tries it again.
    const result = await ingestLead({ sourceType: "DemoRequest", sourceId: row.id, subject: row.subject, now });
    if (result.leadId) ingested += 1;
    else failed += 1;
  }

  return { scanned: recent.length, ingested, failed };
}
