import type { NextRequest } from "next/server";

import { sweepDemoReminders } from "@/lib/demos/sweep";

export const dynamic = "force-dynamic";

/**
 * The demo reminder sweep, as an endpoint a scheduler can call.
 *
 * Same shape as `/api/leads/sweep`: a reminder is a stamped fact, so something
 * has to do the stamping. The automation tick (`src/lib/automation/tick.ts`)
 * already runs this sweep every five minutes; this endpoint is the manual
 * trigger. A demo crossing its 24-hour or 1-hour mark gets
 * `reminder24SentAt` / `reminder1SentAt`, a notification for the desk, a
 * reminder to the student and tutor, and an audit row attributed to the sweep.
 *
 * Safe to call at any frequency. `dueReminders` only returns bookings with no
 * stamp and the update is guarded on that column being null in its WHERE, so
 * two overlapping runs cannot remind twice.
 *
 * Authenticated by a shared secret rather than by the admin session: a
 * scheduler has no cookie. Without `DEMO_REMINDER_SECRET` configured the route
 * refuses outright instead of defaulting to open.
 */
export async function POST(request: NextRequest) {
  const expected = process.env.DEMO_REMINDER_SECRET;
  if (!expected) {
    return Response.json(
      { error: "DEMO_REMINDER_SECRET is not configured, so the reminder sweep is disabled." },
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
    const result = await sweepDemoReminders();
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
