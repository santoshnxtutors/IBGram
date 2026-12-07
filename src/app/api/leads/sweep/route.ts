import type { NextRequest } from "next/server";

import { sweepBreaches } from "@/lib/leads/breach";

export const dynamic = "force-dynamic";

/**
 * The SLA breach sweep, as an endpoint a scheduler can call.
 *
 * A breach is stamped, not derived, so something has to do the stamping. This
 * is that something: point a cron at it every few minutes and a lead that
 * passes its deadline gets `slaBreachedAt`, an escalation target and an audit
 * row — which is what turns the orange spine on the demand desk from a
 * calculation into a fact with a time.
 *
 * Safe to call at any frequency. `newlyBreached` only returns leads with no
 * stamp, and the update is guarded on `slaBreachedAt: null` in its WHERE, so
 * two overlapping runs cannot escalate the same lead twice.
 *
 * Authenticated by a shared secret rather than by the admin session: a
 * scheduler has no cookie. Without `LEADS_SWEEP_SECRET` configured the route
 * refuses outright instead of defaulting to open — an unauthenticated endpoint
 * that writes to every overdue lead is not something to leave on by accident.
 */
export async function POST(request: NextRequest) {
  const expected = process.env.LEADS_SWEEP_SECRET;
  if (!expected) {
    return Response.json(
      { error: "LEADS_SWEEP_SECRET is not configured, so the sweep is disabled." },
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

  try {
    const result = await sweepBreaches();
    return Response.json({ ok: true, ...result });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Sweep failed" },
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
