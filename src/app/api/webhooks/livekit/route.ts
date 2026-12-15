import { NextResponse } from "next/server";

import { clientIp } from "@/lib/client-ip";
import { prisma } from "@/lib/db";
import { perKeyLimit } from "@/lib/rate-limit";
import { BREAKOUT_EVENT_LIMIT, BREAKOUT_KINDS, foldBreakouts } from "@/lib/studio/breakout";
import { presenceSignal } from "@/lib/studio/presence";
import { recordPresence } from "@/lib/studio/presence-store";
import { ROOM_DEPARTURE_SECONDS, ensureProviderConfig, readProviderConfig } from "@/lib/studio/provider";

export const dynamic = "force-dynamic";

/**
 * LiveKit's webhook: who the media server says joined and left each class.
 *
 * Configured in the LiveKit project (Settings › Webhooks) as
 * `https://<site>/api/webhooks/livekit/` — with the trailing slash, which this
 * site's `trailingSlash` config would otherwise answer with a redirect
 * instead of the route. LiveKit signs every delivery with the
 * project's API key and secret — the same pair the Studio already signs room
 * tokens with — so verifying it needs no new secret, and an unsigned or
 * wrongly signed body is refused before anything is read from it.
 *
 * What it records is `presence.ts`'s: connected time per seat, a closed tab's
 * real `leftAt`, and an emptied room's seats settled. Everything else LiveKit
 * sends (tracks, egress) is answered 200 and ignored, so it is not retried.
 */

/**
 * Only refusals are limited. A signed delivery is never turned away: a class
 * changeover is thousands of joins, leaves and track events a minute from
 * LiveKit's few addresses, and a per-IP cap on those (this was 600 a minute)
 * dropped real attendance at exactly the busiest moment. An address that keeps
 * posting bodies it cannot sign is shut out for a minute instead.
 */
const tooManyRefusals = perKeyLimit(60, 60_000);
const shutOut = new Map<string, number>();

/** A webhook body is a few kilobytes; anything near this is not one. */
const MAX_BODY_BYTES = 64_000;

/**
 * How far either side of the moment the class room emptied a split still
 * counts. LiveKit stamps the close in whole seconds, its check for an empty
 * room is not instant, and its clock is not ours. Seconds, never a minute: a
 * class that ends just after a split must end when its room closes.
 */
const EMPTIED_SKEW_MS = 5_000;

export async function POST(request: Request) {
  const ip = clientIp(request.headers);
  if ((shutOut.get(ip) ?? 0) > Date.now()) {
    return NextResponse.json({ ok: false, error: "Too many requests." }, { status: 429 });
  }
  // Refused before the body is read, when the sender says how big it is.
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return NextResponse.json({ ok: false, error: "Too large." }, { status: 413 });
  }

  await ensureProviderConfig();
  const config = readProviderConfig();
  // No project configured, so nothing can be verified: refuse rather than trust.
  if (!config) return NextResponse.json({ ok: false, error: "The Studio has no media provider." }, { status: 503 });

  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return NextResponse.json({ ok: false, error: "Too large." }, { status: 413 });

  let event;
  try {
    const { WebhookReceiver } = await import("livekit-server-sdk");
    event = await new WebhookReceiver(config.apiKey, config.apiSecret).receive(
      body,
      request.headers.get("authorization") ?? undefined,
    );
  } catch {
    // Bad signature, expired token, or a body that is not a webhook event.
    if (tooManyRefusals(ip)) {
      if (shutOut.size > 5_000) shutOut.clear();
      shutOut.set(ip, Date.now() + 60_000);
    }
    return NextResponse.json({ ok: false, error: "Not a signed LiveKit webhook." }, { status: 401 });
  }

  const now = new Date();
  const signal = presenceSignal(event, now);
  if (!signal) return NextResponse.json({ ok: true, recorded: "ignored" });

  // The class room empties whenever everybody is in a breakout (the tutor too,
  // once they visit a group) and LiveKit closes it `ROOM_DEPARTURE_SECONDS`
  // later. That is the split, not the end of the class: recorded, it would mark
  // them all gone and, past the scheduled end, end the class under them. So
  // what counts is whether a split was open when the room emptied, worked out
  // from LiveKit's own close time: R pressed while the room waits still closes
  // it on the split, and a late delivery is judged the same. A room that
  // emptied after the split is the class ending. `endOverdueStudioRooms` still
  // ends a class nobody comes back from.
  if (
    signal.kind === "finished" &&
    !signal.breakout &&
    (await splitOpenAround(signal.roomId, signal.at.getTime() - ROOM_DEPARTURE_SECONDS * 1000))
  ) {
    return NextResponse.json({ ok: true, recorded: "ignored" });
  }

  // A database failure answers 500, so LiveKit delivers it again. The event id
  // keeps one row however often it comes, and a join or leave settles the seat
  // again, in case the first delivery kept the row and failed before the seat.
  return NextResponse.json({ ok: true, recorded: await recordPresence(signal, now) });
}

/**
 * Whether this class had breakouts open at any moment within `EMPTIED_SKEW_MS`
 * of `emptied` (epoch ms), folded as `ops-actions.ts` folds them. A split only
 * opens at an event, so it was open in that time if it was at the start or just
 * after an event inside it.
 */
async function splitOpenAround(roomId: string, emptied: number): Promise<boolean> {
  const from = emptied - EMPTIED_SKEW_MS;
  const to = emptied + EMPTIED_SKEW_MS;
  const rows = await prisma.studioEvent.findMany({
    where: { roomId, kind: { in: [...BREAKOUT_KINDS] } },
    orderBy: { at: "desc" },
    take: BREAKOUT_EVENT_LIMIT,
    select: { kind: true, payload: true, at: true },
  });
  const events = [...rows].reverse();
  const moments = [from, ...events.map((event) => event.at.getTime()).filter((at) => at > from && at <= to)];
  return moments.some(
    (moment) => foldBreakouts(events.filter((event) => event.at.getTime() <= moment), new Date(moment)).open,
  );
}
