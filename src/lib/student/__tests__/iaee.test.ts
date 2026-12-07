import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The student's read-only IA / EE view. What would leak if it were wrong:
 * a `?doc=` belonging to somebody else opening their text, or a query not
 * keyed to the signed-in student.
 */

const db = {
  iaEeDocument: { findMany: vi.fn(), findFirst: vi.fn() },
  iaEeRevision: { findMany: vi.fn() },
};
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const { loadStudentIaEe } = await import("../iaee");

const at = new Date("2026-12-08T09:00:00.000Z");
const studioBody = JSON.stringify({
  paragraphs: [
    { id: "p1", version: 1, versionNonce: 1, text: "Research question", criterion: null },
    { id: "p2", version: 2, versionNonce: 2, text: "gone", criterion: null, deleted: true },
  ],
});

beforeEach(() => {
  vi.clearAllMocks();
  db.iaEeDocument.findMany.mockResolvedValue([
    { id: "doc_1", title: "Physics IA", updatedAt: at, tutor: { displayName: "Ms Rao" } },
  ]);
  db.iaEeDocument.findFirst.mockResolvedValue({ body: studioBody });
  db.iaEeRevision.findMany.mockResolvedValue([
    { id: "r2", createdAt: at, body: "mine", authorUserId: "stu_1", author: { firstName: "Aarav", lastName: null } },
    { id: "r1", createdAt: at, body: studioBody, authorUserId: null, author: null },
  ]);
});

describe("loadStudentIaEe", () => {
  it("scopes every read to the student and ignores a document id that is not theirs", async () => {
    const view = await loadStudentIaEe("stu_1", "someone_elses_doc");
    if (view === "not-migrated") throw new Error("unexpected");

    expect(db.iaEeDocument.findMany.mock.calls[0]![0].where).toEqual({ studentId: "stu_1" });
    expect(db.iaEeDocument.findFirst.mock.calls[0]![0].where).toEqual({ id: "doc_1", studentId: "stu_1" });
    expect(db.iaEeRevision.findMany.mock.calls[0]![0].where).toEqual({ documentId: "doc_1", document: { studentId: "stu_1" } });
    expect(view.open?.id).toBe("doc_1");
    // The Studio JSON body is shown as text, soft-deleted paragraphs left out.
    expect(view.open?.text).toBe("Research question");
    expect(view.open?.revisions.map((rev) => [rev.author, rev.preview])).toEqual([
      ["You", "mine"],
      ["A deleted account", "Research question"],
    ]);
  });

  it("degrades to not-migrated before phase14", async () => {
    db.iaEeDocument.findMany.mockRejectedValue(Object.assign(new Error("missing"), { code: "P2021" }));
    expect(await loadStudentIaEe("stu_1", null)).toBe("not-migrated");
  });
});
