import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The lesson note's door. `note-actions.ts` kept a private copy of the seat
 * lookup that never read `removed`, so a tutor ops had put out of a class
 * could go on writing that class's note and its draft into the record.
 */

const db = vi.hoisted(() => ({
  seat: { userId: "tutor-1", role: "tutor", invisible: false, removed: false },
  events: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => ({ id: "tutor-1" })) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: { findUnique: vi.fn(async () => db.seat) },
    studioRoom: {
      findUnique: vi.fn(async () => ({
        id: "room-1",
        sessionId: "sess-1",
        session: { subject: "Maths", scheduledAt: new Date(), durationMinutes: 60, studentId: "s-1", student: null },
      })),
    },
    studioEvent: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        db.events.push(data);
        return data;
      }),
    },
  },
}));
vi.mock("../../../tutor/_lib/t3-actions", () => ({ markAttendanceAction: vi.fn(), saveLessonNoteAction: vi.fn() }));

const { saveNoteDraftAction } = await import("../note-actions");

beforeEach(() => {
  db.seat = { userId: "tutor-1", role: "tutor", invisible: false, removed: false };
  db.events = [];
});

describe("the note draft", () => {
  it("is written for the class's tutor", async () => {
    await saveNoteDraftAction({ roomId: "room-1", topicsCovered: "Vectors" });
    expect(db.events).toHaveLength(1);
  });

  it("is refused to a tutor ops removed from the class", async () => {
    db.seat.removed = true;
    await saveNoteDraftAction({ roomId: "room-1", topicsCovered: "Vectors" });
    expect(db.events).toEqual([]);
  });
});
