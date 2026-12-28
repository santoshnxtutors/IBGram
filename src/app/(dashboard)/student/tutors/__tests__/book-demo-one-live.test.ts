import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * One live demo per family per tutor.
 *
 * `bookDemo` turns any free hour into a confirmed class, so with no cap one
 * account could book every open hour of a tutor's week and real families would
 * see the tutor as full. The mocks mirror book-demo.test.ts.
 */

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

type Where = { status?: unknown };

const tx = {
  $queryRaw: vi.fn(async () => []),
  teachingSession: { findMany: vi.fn(async () => []), create: vi.fn(async () => ({ id: "s-1" })) },
  demoBooking: {
    // The clash read asks for `status: "confirmed"`; the cap asks for the live
    // statuses. Only the cap finds the family's existing demo.
    findMany: vi.fn(async (args: { where: Where }) =>
      typeof args.where.status === "object" && state.liveDemo ? [{ id: "b-live" }] : [],
    ),
    create: vi.fn(async () => ({ id: "b-1" })),
    update: vi.fn(async () => ({ id: "b-1" })),
  },
  demoRequest: { create: vi.fn(async () => ({ id: "r-1" })) },
  notification: { create: vi.fn(async () => ({ id: "n-1" })) },
};

const state = { liveDemo: false };

const db = {
  tutor: {
    findFirst: vi.fn(async () => ({
      id: "t-1",
      userId: "u-t-1",
      displayName: "Priya Menon",
      acceptingStudents: true,
      owner: { email: "priya@example.com" },
    })),
  },
  tutorAvailability: {
    findMany: vi.fn(async () => [
      { dayOfWeek: 4, startTime: "15:00", endTime: "18:00", timezone: "Asia/Kolkata", isActive: true, effectiveFrom: null, effectiveTo: null },
    ]),
  },
  tutorAvailabilityException: { findMany: vi.fn(async () => []) },
  teachingHoliday: { findMany: vi.fn(async () => []) },
  $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({
  getServerUser: async () => ({ id: "u-s-1", email: "aarav@example.com", firstName: "Aarav", lastName: "Sharma" }),
}));
vi.mock("@/lib/leads/ingest", () => ({ ingestLead: vi.fn() }));
vi.mock("@/lib/chat/service", () => ({ MESSAGE_MAX: 4000, openConversation: vi.fn(), postMessage: vi.fn() }));
vi.mock("@/lib/chat/safety", () => ({ blockRefusal: async () => null }));
vi.mock("@/lib/booking/checkout-loader", () => ({
  minorConsentFor: async () => ({ ok: false, code: "AGE_UNKNOWN", ask: "date-of-birth", message: "We need a date of birth." }),
}));
vi.mock("@/lib/studio/demo-booking", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/studio/demo-booking")>()),
  announceDemo: vi.fn(async () => ({ chatOpened: true, studentEmailed: true, tutorEmailed: true })),
}));
vi.mock("@/lib/notify/user", () => ({
  notifyUsers: vi.fn(async () => ({ created: 1, duplicates: 0, error: null })),
}));

const { bookDemo } = await import("../actions");

/** Thursday 3 December 2026, 15:30 in Kolkata: inside the tutor's hours. */
const ask = () => bookDemo({ tutorId: "t-1", subject: "IB Maths AA HL", scheduledAt: "2026-12-03T10:00:00.000Z" });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T08:00:00.000Z"));
  state.liveDemo = false;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("bookDemo: one live demo per tutor", () => {
  it("refuses a second demo while the first is still ahead, and writes nothing", async () => {
    state.liveDemo = true;

    const reply = await ask();

    expect(reply).toEqual({
      kind: "refused",
      message: "You already have a demo booked with Priya. Once it has happened, or if you cancel it, you can book another.",
    });
    expect(tx.demoBooking.create).not.toHaveBeenCalled();
    expect(tx.teachingSession.create).not.toHaveBeenCalled();
    // Read under the tutor's row lock, like the clash check.
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.demoBooking.findMany.mock.invocationCallOrder.at(-1)!);
  });

  it("books the first one", async () => {
    expect((await ask()).kind).toBe("request");
    expect(tx.demoBooking.create).toHaveBeenCalledTimes(1);
  });
});
