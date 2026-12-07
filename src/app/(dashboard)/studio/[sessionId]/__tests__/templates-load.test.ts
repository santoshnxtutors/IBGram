import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A tutor's board templates follow them from lesson to lesson: read by their
 * own user id across rooms, re-saves folded to the newest, and the display cap
 * applied after the fold so duplicates do not eat slots.
 */

const db = vi.hoisted(() => ({
  seat: { userId: "tutor-u", role: "tutor", invisible: false } as { userId: string; role: string; invisible: boolean } | null,
  studioEvent: { findMany: vi.fn() },
  studioRoom: { findUnique: vi.fn() },
  syllabusTopic: { findMany: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/studio/seat", () => ({ participantOf: vi.fn(async () => db.seat) }));

const { listTemplatesAction, syllabusSuggestionsAction } = await import("../pages-actions");
const { MAX_TEMPLATES } = await import("@/lib/studio/pages");

const row = (templateId: string, at: number, name = templateId) => ({
  at: new Date(at),
  payload: { templateId, name, subject: "", reference: "", elements: [{ id: "e", version: 1 }] },
});

beforeEach(() => {
  db.seat = { userId: "tutor-u", role: "tutor", invisible: false };
  db.studioEvent.findMany.mockReset();
});

describe("listTemplatesAction", () => {
  it("reads every room's saves for this tutor, folds re-saves, then caps", async () => {
    // Newest first, as the query orders them: t0 re-saved, then 25 distinct.
    const rows = [row("t0", 1_000, "Axis pair v2"), row("t0", 999, "Axis pair")];
    for (let i = 1; i <= 25; i++) rows.push(row(`t${i}`, 900 - i));
    db.studioEvent.findMany.mockResolvedValue(rows);

    const list = await listTemplatesAction({ roomId: "room-next-week" });

    const where = db.studioEvent.findMany.mock.calls[0]![0].where;
    expect(where).toEqual({ kind: "template.save", actorUserId: "tutor-u" });
    expect(list).toHaveLength(MAX_TEMPLATES);
    expect(list[0]!.name).toBe("Axis pair v2");
    expect(new Set(list.map((t) => t.id)).size).toBe(MAX_TEMPLATES);
  });

  it("gives a student nothing", async () => {
    db.seat = { userId: "stu", role: "student", invisible: false };
    expect(await listTemplatesAction({ roomId: "room-1" })).toEqual([]);
    expect(db.studioEvent.findMany).not.toHaveBeenCalled();
  });
});

describe("syllabusSuggestionsAction", () => {
  it("matches the class's own subject the way the seed slugs it", async () => {
    db.studioRoom.findUnique.mockResolvedValue({ session: { subject: "Physics  (HL)" } });
    db.syllabusTopic.findMany.mockResolvedValue([{ topic: "Kinematics", unit: "A.1" }]);

    expect(await syllabusSuggestionsAction({ roomId: "room-1" })).toEqual([{ topic: "Kinematics", unit: "A.1" }]);
    expect(db.syllabusTopic.findMany.mock.calls[0]![0].where).toEqual({ subjectSlug: "physics hl", active: true });
  });

  it("suggests nothing when the table is not there yet", async () => {
    db.studioRoom.findUnique.mockResolvedValue({ session: { subject: "Physics" } });
    db.syllabusTopic.findMany.mockRejectedValue(Object.assign(new Error("missing"), { code: "P2021" }));

    expect(await syllabusSuggestionsAction({ roomId: "room-1" })).toEqual([]);
  });
});
