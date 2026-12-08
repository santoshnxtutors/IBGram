import { NextResponse } from "next/server";

import { clientIp } from "@/lib/client-ip";
import { perKeyLimit } from "@/lib/rate-limit";
import { presenceSignal } from "@/lib/studio/presence";
import { recordPresence } from "@/lib/studio/presence-store";
import { ensureProviderConfig, readProviderConfig } from "@/lib/studio/provider";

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

  // A database failure answers 500, so LiveKit delivers it again; the event id
  // makes the second delivery a no-op if the first got further than it seemed.
  return NextResponse.json({ ok: true, recorded: await recordPresence(signal, now) });
}
