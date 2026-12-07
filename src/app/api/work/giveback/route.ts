import type { NextRequest } from "next/server";

import { runGiveBack } from "@/lib/work/giveback";

export const dynamic = "force-dynamic";

/**
 * The give-back sweep, as an endpoint a scheduler can call.
 *
 * "Move all work to…" is a cover arrangement, not a transfer: every moved lead
 * and work item carries `giveBackAt`. Something has to actually hand them back,
 * and until this existed the only trigger was a button somebody had to
 * remember to press — which means a week's cover quietly becomes permanent the
 * first time nobody presses it.
 *
 * Safe at any frequency. `runGiveBack` guards every row update on
 * `giveBackAt: { not: null, lte: now }` in the WHERE and clears the stamp in
 * the same statement, so two overlapping runs cannot bounce a row between two
 * people.
 *
 * Authenticated by a shared secret, not a session: a scheduler has no cookie.
 * Without `WORK_GIVEBACK_SECRET` the route refuses rather than defaulting to
 * open — an unauthenticated endpoint that reassigns everybody's queue is not
 * something to leave on because a variable was forgotten.
 */
export async function POST(request: NextRequest) {
  const expected = process.env.WORK_GIVEBACK_SECRET;
  if (!expected) {
    return Response.json(
      { error: "WORK_GIVEBACK_SECRET is not configured, so the give-back sweep is disabled." },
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
    const result = await runGiveBack();
    return Response.json({ ok: true, ...result });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Give-back sweep failed" },
      { status: 500 },
    );
  }
}

/**
 * Constant-time comparison.
 *
 * A plain `===` leaks the secret's length and prefix through response timing.
 * Written out rather than using `crypto.timingSafeEqual`, which throws on a
 * length mismatch and would itself become a timing signal unless padded first.
 */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
