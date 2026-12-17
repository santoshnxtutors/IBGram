import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A tutor's board templates follow them from lesson to lesson: read by their
 * own user id across rooms, re-saves folded to the newest, and the display cap
 * applied after the fold so duplicates do not eat slots.
 */

const db = vi.hoisted(() => ({
  seat: { userId: "tutor-u", role: "tutor", invisible: false } as { userId: string; role: string; invisible: boolean } | null,
  studioEvent: { findMany: vi.fn(), create: vi.fn() },
  studioTemplate: { findMany: vi.fn(), count: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  studioRoom: { findUnique: vi.fn() },
  syllabusTopic: { findMany: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/studio/seat", () => ({ participantOf: vi.fn(async () => db.seat) }));

const { deleteTemplateAction, listTemplatesAction, paperPageAction, saveTemplateAction, syllabusSuggestionsAction } =
  await import("../pages-actions");
const { MAX_TEMPLATES } = await import("@/lib/studio/pages");

const row = (templateId: string, at: number, name = templateId) => ({
  kind: "template.save",
  at: new Date(at),
  payload: { templateId, name, subject: "", reference: "", elements: [{ id: "e", version: 1 }] },
});

type Saved = { id: string; tutorUserId: string; name: string };
/** The template table as the saving tests find it and leave it. */
let saved: Saved[];

beforeEach(() => {
  saved = [];
  db.seat = { userId: "tutor-u", role: "tutor", invisible: false };
  db.studioEvent.findMany.mockReset();
  db.studioEvent.create.mockReset();
  db.studioTemplate.findMany.mockReset().mockResolvedValue([]);
  db.studioTemplate.create.mockReset().mockImplementation(async ({ data }: { data: Saved }) => {
    if (saved.some((kept) => kept.id === data.id)) throw Object.assign(new Error("taken"), { code: "P2002" });
    saved.push({ ...data });
  });
  db.studioTemplate.updateMany
    .mockReset()
    .mockImplementation(async ({ where, data }: { where: Pick<Saved, "id" | "tutorUserId">; data: Partial<Saved> }) => {
      const hits = saved.filter((kept) => kept.id === where.id && kept.tutorUserId === where.tutorUserId);
      for (const kept of hits) Object.assign(kept, data);
      return { count: hits.length };
    });
  db.studioTemplate.count
    .mockReset()
    .mockImplementation(
      async ({ where }: { where: { tutorUserId: string; id: { not: string } } }) =>
        saved.filter((kept) => kept.tutorUserId === where.tutorUserId && kept.id !== where.id.not).length,
    );
  db.studioTemplate.deleteMany.mockReset();
});

const missing = () => Object.assign(new Error("missing"), { code: "P2021" });

describe("listTemplatesAction", () => {
  it("reads every room's saves for this tutor, folds re-saves, then caps", async () => {
    // Newest first, as the query orders them: t0 re-saved, then 25 distinct.
    const rows = [row("t0", 1_000, "Axis pair v2"), row("t0", 999, "Axis pair")];
    for (let i = 1; i <= 25; i++) rows.push(row(`t${i}`, 900 - i));
    db.studioEvent.findMany.mockResolvedValue(rows);

    const list = await listTemplatesAction({ roomId: "room-next-week" });

    const where = db.studioEvent.findMany.mock.calls[0]![0].where;
    expect(where).toEqual({ kind: { in: ["template.save", "template.delete"] }, actorUserId: "tutor-u" });
    expect(list).toHaveLength(MAX_TEMPLATES);
    expect(list[0]!.name).toBe("Axis pair v2");
    expect(new Set(list.map((t) => t.id)).size).toBe(MAX_TEMPLATES);
  });

  it("puts the tutor's own table first and hides a deleted legacy template", async () => {
    db.studioTemplate.findMany.mockResolvedValue([
      { id: "t0", name: "Axis pair (table)", content: { subject: "Maths", reference: "", elements: [] }, updatedAt: new Date(2_000) },
    ]);
    db.studioEvent.findMany.mockResolvedValue([
      { kind: "template.delete", at: new Date(1_500), payload: { templateId: "gone" } },
      row("t0", 1_000, "Axis pair (event)"),
      row("gone", 900),
      row("kept", 800),
    ]);

    const list = await listTemplatesAction({ roomId: "room-1" });
    expect(list.map((t) => t.name)).toEqual(["Axis pair (table)", "kept"]);
  });

  it("still lists legacy templates before the table is migrated", async () => {
    db.studioTemplate.findMany.mockRejectedValue(missing());
    db.studioEvent.findMany.mockResolvedValue([row("t1", 1_000)]);
    expect((await listTemplatesAction({ roomId: "room-1" })).map((t) => t.id)).toEqual(["t1"]);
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

describe("saving and deleting", () => {
  const save = { roomId: "room-1", templateId: "t9", name: " Grid ", subject: "", reference: "", elements: [{ id: "e", version: 1, versionNonce: 2 }] };

  it("saves to the tutor's own library, not the room", async () => {
    expect(await saveTemplateAction(save)).toEqual({ ok: true });
    expect(db.studioTemplate.create.mock.calls[0]![0].data).toMatchObject({ id: "t9", tutorUserId: "tutor-u", name: "Grid" });
    expect(db.studioEvent.create).not.toHaveBeenCalled();
  });

  const full = (tutorUserId: string) =>
    Array.from({ length: MAX_TEMPLATES }, (_, index) => ({ id: `${tutorUserId}-${index}`, tutorUserId, name: "Kept" }));

  it("keeps as many as the list shows, and says no to one more", async () => {
    saved = full("tutor-u");
    expect(await saveTemplateAction(save)).toEqual({ ok: false });
    expect(saved).toEqual(full("tutor-u"));
    // Refused, not written into the room's events instead.
    expect(db.studioEvent.create).not.toHaveBeenCalled();
  });

  it("counts only the tutor's own towards that", async () => {
    saved = full("somebody-else");
    expect(await saveTemplateAction(save)).toEqual({ ok: true });
  });

  it("still saves over one of the tutor's own when they are at the limit", async () => {
    saved = [...full("tutor-u").slice(1), { id: "t9", tutorUserId: "tutor-u", name: "Old grid" }];
    expect(await saveTemplateAction(save)).toEqual({ ok: true });
    expect(saved).toHaveLength(MAX_TEMPLATES);
    expect(saved.at(-1)).toMatchObject({ id: "t9", name: "Grid" });
  });

  it("says yes again to the same save sent twice, one after the other or together", async () => {
    expect(await saveTemplateAction(save)).toEqual({ ok: true });
    expect(await saveTemplateAction(save)).toEqual({ ok: true });
    expect(saved).toHaveLength(1);

    saved = [];
    expect(await Promise.all([saveTemplateAction(save), saveTemplateAction(save)])).toEqual([{ ok: true }, { ok: true }]);
    expect(saved).toHaveLength(1);
  });

  it("leaves a template of somebody else's alone when its id is sent", async () => {
    saved = [{ id: "t9", tutorUserId: "somebody-else", name: "Theirs" }];
    expect(await saveTemplateAction(save)).toEqual({ ok: false });
    expect(saved).toEqual([{ id: "t9", tutorUserId: "somebody-else", name: "Theirs" }]);
  });

  it("falls back to the room event while the table is missing", async () => {
    for (const query of [db.studioTemplate.updateMany, db.studioTemplate.count, db.studioTemplate.create]) {
      query.mockRejectedValue(missing());
    }
    expect(await saveTemplateAction(save)).toEqual({ ok: true });
    expect(db.studioEvent.create.mock.calls[0]![0].data.kind).toBe("template.save");
  });

  it("deletes only the caller's own row and tombstones the legacy copy", async () => {
    await deleteTemplateAction({ roomId: "room-1", templateId: "t9" });
    expect(db.studioTemplate.deleteMany.mock.calls[0]![0].where).toEqual({ id: "t9", tutorUserId: "tutor-u" });
    expect(db.studioEvent.create.mock.calls[0]![0].data).toMatchObject({ kind: "template.delete", payload: { templateId: "t9" } });
  });

  it("refuses a student", async () => {
    db.seat = { userId: "stu", role: "student", invisible: false };
    expect(await saveTemplateAction(save)).toEqual({ ok: false });
    expect(await deleteTemplateAction({ roomId: "room-1", templateId: "t9" })).toEqual({ ok: false });
    expect(db.studioTemplate.create).not.toHaveBeenCalled();
  });
});

describe("paper", () => {
  const chalk = { style: "plain", colour: "green" };
  const save = { roomId: "room-1", templateId: "t9", name: "Chalk", subject: "", reference: "", elements: [] };

  it("is kept with a template and read back with it; one saved before paper has none", async () => {
    expect(await saveTemplateAction({ ...save, paper: chalk })).toEqual({ ok: true });
    expect(db.studioTemplate.create.mock.calls[0]![0].data.content).toMatchObject({ paper: chalk });

    db.studioTemplate.findMany.mockResolvedValue([
      { id: "t9", name: "Chalk", content: { subject: "", reference: "", paper: chalk, elements: [] }, updatedAt: new Date(2_000) },
      { id: "t1", name: "Old", content: { subject: "", reference: "", elements: [] }, updatedAt: new Date(1_000) },
    ]);
    db.studioEvent.findMany.mockResolvedValue([]);
    const list = await listTemplatesAction({ roomId: "room-1" });
    expect(list.map((template) => template.paper)).toEqual([chalk, undefined]);
  });

  it("is recorded for a page by the tutor alone, and only as one of ours", async () => {
    await paperPageAction({ roomId: "room-1", pageId: "page-2", style: "plain", colour: "<b>" });
    expect(db.studioEvent.create.mock.calls[0]![0].data).toMatchObject({
      kind: "page.paper",
      payload: { pageId: "page-2", style: "plain", colour: "white" },
    });

    db.seat = { userId: "stu", role: "student", invisible: false };
    await paperPageAction({ roomId: "room-1", pageId: "page-2", ...chalk });
    expect(db.studioEvent.create).toHaveBeenCalledOnce();
  });
});
