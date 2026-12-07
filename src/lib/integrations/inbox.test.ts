// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { sha256 } from "./crypto";

/**
 * The webhook routes store every delivery BEFORE checking its signature. An
 * unsigned one is anybody's POST, so it must not be able to store 128KB a
 * request, or pick its own dedupe key through the event-id header. The
 * database is mocked: .env points at production.
 */

const db = vi.hoisted(() => ({
  integration: { findUnique: vi.fn(async () => null) },
  integrationEvent: { upsert: vi.fn(async () => ({ id: "row-1" })) },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));

const { recordInbound } = await import("./inbox");

describe("recordInbound", () => {
  it("keeps 1KB of an unsigned body and ignores its claimed event id", async () => {
    const rawBody = "x".repeat(128 * 1024);
    const request = new Request("http://localhost/api/payment/webhook/", {
      method: "POST",
      headers: { "x-razorpay-event-id": "evt_real_delivery", "x-razorpay-signature": "forged" },
    });

    await recordInbound({ source: "razorpay", request, rawBody, signatureOk: false, kind: "payment.captured" });

    const [args] = db.integrationEvent.upsert.mock.calls[0] as unknown as [
      { where: { source_dedupeKey: { dedupeKey: string } }; create: { rawBody: string } },
    ];
    expect(args.create.rawBody.length).toBeLessThanOrEqual(1024);
    // Keyed on its own bytes, so it can never reach the verified row "razorpay:evt_real_delivery".
    expect(args.where.source_dedupeKey.dedupeKey).toBe(`razorpay:sha256:${sha256(rawBody)}`);
  });
});
