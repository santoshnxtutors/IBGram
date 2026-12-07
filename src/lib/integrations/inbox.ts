import "server-only";

/**
 * The webhook inbox: every inbound delivery, stored raw, with its
 * signature-verification result beside it.
 *
 * Called from the public webhook routes. Everything here is BEST EFFORT and
 * never throws: a webhook endpoint that 500s because its own audit row could
 * not be written has made the problem worse — Razorpay retries for hours and
 * SNS retries harder. The inbox is evidence, not a gate.
 */
import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { redact, sha256 } from "./crypto";
import { dedupeKeyFor, type InboundSource, type InboundStatus } from "./webhooks";

/** True only for "the table does not exist yet", matched by code. */
function missingTable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2021" || code === "42P01") return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && missingTable(cause));
}

/**
 * Headers worth keeping, with the signature itself redacted.
 *
 * The signature header is kept as a REDACTED entry rather than dropped: an
 * operator diagnosing a rotated secret needs to know the header was present.
 * Absent and redacted look the same if it is dropped, and those are the two
 * states that have to be told apart.
 */
function headerDigest(headers: Headers): Record<string, unknown> {
  const keep = [
    "content-type",
    "user-agent",
    "x-razorpay-signature",
    "x-razorpay-event-id",
    "x-amz-sns-message-type",
    "x-amz-sns-topic-arn",
  ];
  const out: Record<string, string> = {};
  for (const name of keep) {
    const value = headers.get(name);
    if (value !== null) out[name] = value;
  }
  return redact(out);
}

/** The body is kept verbatim, but not without a ceiling. 128KB is ~20x a Razorpay event. */
const MAX_RAW_BODY = 128 * 1024;
/** An unsigned body is anybody's POST, stored before any limit applies: enough to diagnose a rotated secret, no more. */
const MAX_UNSIGNED_BODY = 1024;

export type RecordInboundInput = {
  source: InboundSource;
  request: Request;
  rawBody: string;
  /** The verification verdict. Never inferred — the caller has just done it. */
  signatureOk: boolean;
  /** The provider's event name, e.g. "payment.captured" or "Bounce". */
  kind: string;
};

/**
 * Store a delivery. Returns its row id, or null if it could not be stored.
 *
 * Upserts on (source, dedupeKey), so a provider's own retry of the same event
 * updates one row instead of filling the inbox with copies of a delivery that
 * happened once.
 */
export async function recordInbound(input: RecordInboundInput): Promise<string | null> {
  try {
    // Unsigned, the event-id header is the sender's claim: keyed on it, a forged
    // id flips a real delivery's row to rejected and a random one makes a new
    // row per request. Keyed on the body instead.
    const dedupeKey = input.signatureOk
      ? dedupeKeyFor(input.source, input.request.headers, input.rawBody)
      : `${input.source}:sha256:${sha256(input.rawBody)}`;
    const status: InboundStatus = input.signatureOk ? "received" : "rejected";

    const integration = await prisma.integration
      .findUnique({ where: { key: input.source }, select: { id: true } })
      .catch(() => null);

    const row = await prisma.integrationEvent.upsert({
      where: { source_dedupeKey: { source: input.source, dedupeKey } },
      create: {
        source: input.source,
        integrationId: integration?.id ?? null,
        direction: "in",
        kind: input.kind,
        status,
        signatureOk: input.signatureOk,
        rawBody: input.rawBody.slice(0, input.signatureOk ? MAX_RAW_BODY : MAX_UNSIGNED_BODY),
        dedupeKey,
        payload: headerDigest(input.request.headers) as Prisma.InputJsonValue,
      },
      // A redelivery of the same event: status and kind are refreshed, but
      // replayCount is NOT reset, because the count is of how often a human
      // has pushed the button. A rejected delivery and its signed retry are
      // keyed differently, so they are two rows and the rejection stays visible.
      update: { status, signatureOk: input.signatureOk, kind: input.kind },
      select: { id: true },
    });
    return row.id;
  } catch (error) {
    if (!missingTable(error)) {
      console.error(`[integrations] could not record an inbound ${input.source} webhook:`, error);
    }
    return null;
  }
}

/**
 * Stamp the outcome once the handler has run.
 *
 * `failed` is the failure queue: a delivery whose signature verified — so we
 * know it was real — and whose handling threw. That is the row that means a
 * payment may not have recorded, and it is the one the inbox sorts to the top.
 */
export async function settleInbound(
  id: string | null,
  outcome: {
    ok: boolean;
    error?: string;
    /** A better name for the event than the envelope's, once it is known. */
    kind?: string;
  },
): Promise<void> {
  if (!id) return;
  try {
    await prisma.integrationEvent.update({
      where: { id },
      data: {
        status: outcome.ok ? "received" : "failed",
        error: outcome.ok ? null : (outcome.error ?? "The handler failed and gave no reason.").slice(0, 1000),
        ...(outcome.kind ? { kind: outcome.kind } : {}),
      },
      select: { id: true },
    });
  } catch (error) {
    if (!missingTable(error)) {
      console.error("[integrations] could not settle an inbound webhook:", error);
    }
  }
}

/** Record a call this system made outwards — a connection test, for now. */
export async function recordOutbound(input: {
  source: string;
  kind: string;
  ok: boolean;
  message: string;
  ms: number;
}): Promise<void> {
  try {
    const integration = await prisma.integration
      .findUnique({ where: { key: input.source }, select: { id: true } })
      .catch(() => null);
    await prisma.integrationEvent.create({
      data: {
        source: input.source,
        integrationId: integration?.id ?? null,
        direction: "out",
        kind: input.kind,
        status: input.ok ? "ok" : "failed",
        error: input.ok ? null : input.message.slice(0, 1000),
        // `message` has already been scrubbed by `probeIntegration`; `redact`
        // is the second belt, in case a future caller forgets.
        payload: redact({ message: input.message, ms: input.ms }) as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
  } catch (error) {
    if (!missingTable(error)) {
      console.error("[integrations] could not record an outbound call:", error);
    }
  }
}
