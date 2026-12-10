import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `bookDemo` when a parallel booking used the day's last guardian request.
 *
 * The early `guardianCapReached` read can be stale. The check that holds is
 * the one `recordGuardianRequest` makes under the student's lock, and it
 * answers null when the cap is used. A null must refuse with the cap's
 * sentence and nothing written: not a booked class with no request behind it,
 * and not a "request sent" whose consent row was never written.
 */

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const tx = {
  $queryRaw: vi.fn(),
  teachingSession: { findMany: vi.fn(), create: vi.fn() },
  demoBooking: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  demoRequest: { create: vi.fn() },
  notification: { create: vi.fn() },
};

const db = {
  tutor: { findFirst: vi.fn() },
  tutorAvailability: { findMany: vi.fn() },
  tutorAvailabilityException: { findMany: vi.fn() },
  teachingHoliday: { findMany: vi.fn() },
  $transaction: vi.fn(),
};

const h = {
  getServerUser: vi.fn(),
  minorConsentFor: vi.fn(),
  blockRefusal: vi.fn(),
  announceDemo: vi.fn(),
  requestGuardianConsent: vi.fn(),
  recordGuardianRequest: vi.fn(),
  emailGuardianLink: vi.fn(),
  guardianCapReached: vi.fn(),
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/leads/ingest", () => ({ ingestLead: vi.fn() }));
vi.mock("@/lib/chat/service", () => ({ MESSAGE_MAX: 4000, openConversation: vi.fn(), postMessage: vi.fn() }));
vi.mock("@/lib/chat/safety", () => ({ blockRefusal: h.blockRefusal }));
vi.mock("@/lib/booking/checkout-loader", () => ({ minorConsentFor: h.minorConsentFor }));
vi.mock("@/lib/student/guardian-consent", () => ({
  GUARDIAN_CAP_MESSAGE: "Too many today.",
  requestGuardianConsent: h.requestGuardianConsent,
  recordGuardianRequest: h.recordGuardianRequest,
  emailGuardianLink: h.emailGuardianLink,
  guardianCapReached: h.guardianCapReached,
}));
vi.mock("@/lib/studio/demo-booking", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/studio/demo-booking")>()),
  announceDemo: h.announceDemo,
}));

const { bookDemo } = await import("../actions");

/** Tuesday 1 December 2026, 08:00 UTC. */
const NOW = new Date("2026-12-01T08:00:00.000Z");
/** Thursday 3 December, 15:30 in Kolkata: inside the slot below. */
const INSIDE = "2026-12-03T10:00:00.000Z";
/** The same Thursday at 19:30 in Kolkata, after the slot has closed: a request. */
const AFTER_HOURS = "2026-12-03T14:00:00.000Z";

const withGuardian = (scheduledAt: string) =>
  bookDemo({
    tutorId: "t-1",
    subject: "IB Maths AA HL",
    scheduledAt,
    guardianEmail: "mum@example.com",
    guardianConsent: true,
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);

  h.getServerUser.mockResolvedValue({ id: "u-s-1", email: "asha@example.com", firstName: "Asha", lastName: "Rao" });
  h.minorConsentFor.mockResolvedValue({
    ok: false,
    code: "CONSENT_MISSING",
    ask: "parent-consent",
    message: "A parent or guardian has to agree first.",
  });
  h.blockRefusal.mockResolvedValue(null);
  // The early read says one is left; a parallel booking takes it before the write.
  h.guardianCapReached.mockResolvedValue(false);
  h.recordGuardianRequest.mockResolvedValue(null);
  h.requestGuardianConsent.mockResolvedValue(null);

  db.tutor.findFirst.mockResolvedValue({
    id: "t-1",
    userId: "u-t-1",
    displayName: "Priya Menon",
    acceptingStudents: true,
    owner: { email: "priya@example.com" },
  });
  db.tutorAvailability.findMany.mockResolvedValue([
    {
      dayOfWeek: 4,
      startTime: "15:00",
      endTime: "18:00",
      timezone: "Asia/Kolkata",
      isActive: true,
      effectiveFrom: null,
      effectiveTo: null,
    },
  ]);
  db.tutorAvailabilityException.findMany.mockResolvedValue([]);
  db.teachingHoliday.findMany.mockResolvedValue([]);
  db.$transaction.mockImplementation(async (fn: (client: typeof tx) => unknown) => fn(tx));

  tx.$queryRaw.mockResolvedValue([]);
  tx.teachingSession.findMany.mockResolvedValue([]);
  tx.teachingSession.create.mockResolvedValue({ id: "s-1" });
  tx.demoBooking.findMany.mockResolvedValue([]);
  tx.demoBooking.create.mockResolvedValue({ id: "b-1" });
  tx.demoBooking.update.mockResolvedValue({ id: "b-1" });
  tx.demoRequest.create.mockResolvedValue({ id: "r-1" });
  tx.notification.create.mockResolvedValue({ id: "n-1" });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("bookDemo — the guardian cap taken by a parallel booking", () => {
  it("refuses a bookable hour with the cap's sentence, before the booking writes anything", async () => {
    expect(await withGuardian(INSIDE)).toEqual({ kind: "refused", message: "Too many today." });

    expect(h.recordGuardianRequest).toHaveBeenCalledWith(tx, expect.objectContaining({ studentId: "u-s-1" }));
    expect(tx.demoBooking.create).not.toHaveBeenCalled();
    expect(tx.demoRequest.create).not.toHaveBeenCalled();
    expect(tx.teachingSession.create).not.toHaveBeenCalled();
    expect(h.emailGuardianLink).not.toHaveBeenCalled();
    expect(h.announceDemo).not.toHaveBeenCalled();
  });

  it("refuses a request with the cap's sentence, not 'request sent' over a consent row that was never written", async () => {
    expect(await withGuardian(AFTER_HOURS)).toEqual({ kind: "refused", message: "Too many today." });

    expect(h.requestGuardianConsent).toHaveBeenCalledWith(expect.objectContaining({ guardianEmail: "mum@example.com" }));
    expect(tx.demoBooking.create).not.toHaveBeenCalled();
  });
});
