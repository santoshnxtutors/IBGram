import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A ceiling on files per sender in the class chat, checked before anything is
 * stored: a seat in one class was enough to loop uploads into the disk or the
 * media quota.
 */

const db = vi.hoisted(() => ({ recentFiles: 0 }));

const seat = (userId: string, role: string) => ({
  userId,
  role,
  invisible: false,
  removed: false,
  user: { id: userId, firstName: "A", lastName: "B", email: `${userId}@example.test`, avatarUrl: null },
});

// Admission is its own gate with its own tests (admission.test.ts); every seat here is in.
vi.mock("@/lib/studio/admission", () => ({ admittedTo: vi.fn(async () => true) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioRoom: {
      findUnique: vi.fn(async () => ({
        id: "room-1",
        status: "live",
        session: { subject: "Maths AA HL" },
        participants: [seat("u-tutor", "tutor"), seat("u-student", "student")],
      })),
    },
    thread: {
      findFirst: vi.fn(async () => ({
        id: "thread-1",
        kind: "classroom",
        status: "active",
        subject: "Maths AA HL class",
        createdAt: new Date(),
      })),
    },
    threadParticipant: { findMany: vi.fn(async () => []), createMany: vi.fn(async () => ({ count: 0 })), updateMany: vi.fn() },
    userBlock: { findFirst: vi.fn(async () => null) },
    message: {
      // This sender's files in the last minute, newest first, up to `take`.
      findMany: vi.fn(async ({ take }: { take: number }) =>
        Array.from({ length: Math.min(db.recentFiles, take) }, (_, i) => ({ id: `m-${i}` })),
      ),
    },
  },
}));
vi.mock("@/lib/chat/service", () => ({
  MESSAGE_MAX: 4000,
  ATTACHMENT_MAX_BYTES: 25 * 1024 * 1024,
  deleteMessage: vi.fn(),
}));
const storeUpload = vi.hoisted(() => vi.fn(async () => ({ url: "/api/media/chat/x/photo.png" })));
vi.mock("@/lib/uploads", () => ({ storeUpload }));

const { postClassroomMessage } = await import("../classroom-chat");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("files in the class chat", () => {
  it("refuses a sixth file inside a minute, before storing it", async () => {
    db.recentFiles = 5;
    const photo = new File(["png"], "working.png", { type: "image/png" });

    const result = await postClassroomMessage("sess-1", "u-student", { body: "", file: photo });

    expect(result).toMatchObject({ ok: false, status: 429 });
    expect(storeUpload).not.toHaveBeenCalled();
  });
});
