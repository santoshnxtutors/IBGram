import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/chat/service", () => ({ openConversation: vi.fn() }));
vi.mock("@/lib/mail", () => ({ emailLayout: vi.fn() }));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: vi.fn() }));
vi.mock("../provision", () => ({ ensureStudioRoom: vi.fn() }));

const { syncDemoFromSession } = await import("../demo-booking");

/**
 * A demo is two rows — the booking and its class — and cancelling or moving the
 * class from a timetable used to leave the booking "confirmed" at the old time:
 * the demo desk listed a class that was not happening and reminders went out
 * for it. These pin the reverse sync that every timetable path now calls.
 */

function fakeTx(bookingId: string | null) {
  const writes: Array<{ where: unknown; data: Record<string, unknown> }> = [];
  return {
    writes,
    tx: {
      teachingSession: { findUnique: vi.fn(async () => (bookingId === undefined ? null : { bookingId })) },
      demoBooking: {
        updateMany: vi.fn(async (args: { where: unknown; data: Record<string, unknown> }) => {
          writes.push(args);
          return { count: 1 };
        }),
      },
    } as never,
  };
}

const AT = new Date("2026-12-01T10:00:00Z");

describe("syncDemoFromSession", () => {
  it("cancels the booking when its class is cancelled", async () => {
    const { tx, writes } = fakeTx("b-1");
    await syncDemoFromSession(tx, "s-1", { endedAs: "cancelled", at: AT, reason: "Tutor unwell" });
    expect(writes).toHaveLength(1);
    expect(writes[0]!.data).toEqual({ status: "cancelled", cancelledAt: AT, cancelReason: "Tutor unwell" });
  });

  it("records a no-show as a no-show, not a cancellation", async () => {
    // A no-show is a tutor-quality signal; a cancellation is not.
    const { tx, writes } = fakeTx("b-1");
    await syncDemoFromSession(tx, "s-1", { endedAs: "no_show", at: AT, reason: null });
    expect(writes[0]!.data).toEqual({ status: "no_show", noShowAt: AT });
  });

  it("moves the booking with its class, and re-arms the reminders", async () => {
    const { tx, writes } = fakeTx("b-1");
    await syncDemoFromSession(tx, "s-1", { movedTo: AT });
    expect(writes[0]!.data).toEqual({ scheduledAt: AT, reminder24SentAt: null, reminder1SentAt: null });
  });

  it("only touches a live booking, so a closed one keeps its history", async () => {
    const { tx, writes } = fakeTx("b-1");
    await syncDemoFromSession(tx, "s-1", { movedTo: AT });
    expect(writes[0]!.where).toEqual({ id: "b-1", status: { in: ["requested", "confirmed"] } });
  });

  it("does nothing for a class that is not a demo", async () => {
    const { tx, writes } = fakeTx(null);
    await syncDemoFromSession(tx, "s-1", { endedAs: "cancelled", at: AT, reason: null });
    expect(writes).toHaveLength(0);
  });
});
