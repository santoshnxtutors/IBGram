import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * A cancellation fee is finance (`money.rates`). Without it the session
 * loaders must not even read the column, so the row the page serialises
 * carries no figure. The fake answers like Prisma: a column the select did
 * not ask for is not on the row.
 */
const state = vi.hoisted(() => ({
  held: new Set<string>(),
  selects: [] as Array<Record<string, unknown>>,
  note: null as string | null,
}));

vi.mock("@/lib/db", () => {
  const row = {
    id: "s-1",
    subject: "Physics HL",
    status: "cancelled",
    mode: "online",
    scheduledAt: new Date("2026-04-10T09:00:00Z"),
    durationMinutes: 60,
    tutorId: "tut-1",
    studentId: null,
    packageId: null,
    meetLink: null,
    startedAt: null,
    endedAt: null,
    cancellationFee: "1000",
    cancellationNote: null,
    rescheduledFromId: null,
    cancelledAt: null,
    rescheduledFrom: null,
    rescheduledTo: [],
    tutor: { id: "tut-1", displayName: "Vikram", currency: "INR" },
    student: null,
    package: null,
    attendance: [],
    lessonNotes: [],
  };
  return {
    prisma: {
      teachingSession: {
        findUnique: async (args: { select: Record<string, unknown> }) => {
          state.selects.push(args.select);
          return Object.fromEntries(
            Object.entries({ ...row, cancellationNote: state.note }).filter(
              ([key]) => key !== "cancellationFee" || args.select.cancellationFee === true,
            ),
          );
        },
        // The phase14 side read.
        findMany: async () => [],
      },
      tutorAvailability: { findMany: async () => [] },
      studentProfile: { findMany: async () => [] },
    },
  };
});

vi.mock("../access", () => ({
  can: async (capability: string) => state.held.has(capability),
  isMissingTableError: () => false,
}));

const { loadSession } = await import("../sessions");

beforeEach(() => {
  state.held = new Set();
  state.selects.length = 0;
  state.note = null;
});

describe("the cancellation fee on a session", () => {
  it("is not read or sent without money.rates", async () => {
    const { detail, error } = await loadSession("s-1");

    expect(error).toBeNull();
    expect(state.selects[0]).toMatchObject({ cancellationFee: false });
    // Nor any other rate the fee is worked out from.
    expect(JSON.stringify(state.selects[0])).not.toMatch(/hourlyRate|ratePerSession/);
    expect(detail?.row.cancellationFee).toBeNull();
    expect(JSON.stringify(detail)).not.toContain("1000");
  });

  it("is read and sent with money.rates", async () => {
    state.held = new Set(["money.rates"]);

    const { detail } = await loadSession("s-1");

    expect(state.selects[0]).toMatchObject({ cancellationFee: true });
    expect(detail?.row.cancellationFee).toBe("1000.00");
  });
});

describe("the cancellation note on a session", () => {
  // The sentences src/lib/student/cancellation.ts writes, as the student
  // schedule actions store them.
  const LATE =
    "Cancelling now is inside the 24-hour notice period — you are giving 5 hours. " +
    "You will be charged 50% of the class value: ₹750.00. — Exam clash";
  const STARTED = "Moved late. This class has already started, so moving is charged at 100% of its value: AED 1,500.00.";

  it("keeps the window and the typed note but drops the fee without money.rates", async () => {
    state.note = LATE;
    const late = await loadSession("s-1");
    expect(late.detail?.row.cancellationNote).toBe(
      "Cancelling now is inside the 24-hour notice period — you are giving 5 hours. — Exam clash",
    );
    expect(JSON.stringify(late.detail)).not.toMatch(/750|50%/);

    state.note = STARTED;
    const started = await loadSession("s-1");
    expect(started.detail?.row.cancellationNote).toBe("Moved late.");

    state.note = "Cancelling now is free: you are giving 30 hours' notice, and anything over 24 hours costs nothing. You will be charged ₹0.00 and the session stays on your package.";
    const free = await loadSession("s-1");
    expect(free.detail?.row.cancellationNote).toBe(
      "Cancelling now is free: you are giving 30 hours' notice, and anything over 24 hours costs nothing.",
    );
  });

  it("keeps a typed reason that only mentions a clock time", async () => {
    // Admin and tutor cancels append the typed reason after the policy sentence.
    state.note = "Free to cancel, so nothing is charged. — Tutor unwell, moved to 4.30 pm Friday";
    const { detail } = await loadSession("s-1");
    expect(detail?.row.cancellationNote).toBe(state.note);
  });

  it("is shown whole with money.rates", async () => {
    state.held = new Set(["money.rates"]);
    state.note = LATE;

    const { detail } = await loadSession("s-1");

    expect(detail?.row.cancellationNote).toBe(LATE);
  });
});
