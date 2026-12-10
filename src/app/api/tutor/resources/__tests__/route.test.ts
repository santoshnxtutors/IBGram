/**
 * @vitest-environment node
 */
import { readdir, rm } from "node:fs/promises";
import path from "node:path";

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Library files: uploaded to private storage as an Asset owned by the tutor,
 * and opened only by that tutor or by a student (or their parent) the file is
 * attached to.
 */

vi.mock("server-only", () => ({}));

type Member = { familyId: string; userId: string; role: string; leftAt: Date | null };
type MemberWhere = {
  userId?: string;
  familyId?: { in: string[] };
  leftAt?: null;
  role?: string | { in: string[] };
  family?: { members: { some: MemberWhere } };
};
type LinkWhere = { OR: Array<{ studentId?: { in: string[] } }> };

const h = vi.hoisted(() => ({
  user: { id: "u-tutor", accountType: "tutor" } as { id: string; accountType: string } | null,
  assets: [] as Array<Record<string, unknown>>,
  /** The one link to the file, and the student it is attached to. */
  link: null as { id: string; studentId: string } | null,
  /** Every household row, as the table holds it. */
  members: [] as Member[],
  linkWhere: null as unknown,
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => h.user }));
vi.mock("@/lib/db", () => {
  // Filtered as Prisma filters it: a role is an exact match. A filter this
  // does not read is refused, so a new one cannot pass unread.
  const matches = (m: Member, where: MemberWhere): boolean => {
    for (const key of Object.keys(where)) {
      if (!["userId", "familyId", "leftAt", "role", "family"].includes(key)) throw new Error(`unread filter ${key}`);
    }
    const role = where.role;
    const some = where.family?.members.some;
    return (
      (where.userId === undefined || m.userId === where.userId) &&
      (where.familyId === undefined || where.familyId.in.includes(m.familyId)) &&
      (where.leftAt !== null || m.leftAt === null) &&
      (role === undefined || (typeof role === "string" ? m.role === role : role.in.includes(m.role))) &&
      (some === undefined || h.members.some((other) => other.familyId === m.familyId && matches(other, some)))
    );
  };
  const prisma = {
    tutor: { findFirst: async () => ({ id: "t-test-resources" }) },
    asset: {
      count: async () => h.assets.length,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        h.assets.push(data);
        return data;
      },
      findFirst: async ({ where }: { where: { id: string } }) => h.assets.find((a) => a.id === where.id) ?? null,
    },
    familyMember: { findMany: async ({ where }: { where: MemberWhere }) => h.members.filter((m) => matches(m, where)) },
    resourceLink: {
      // Found only when the student it is attached to is among those asked for.
      findFirst: async ({ where }: { where: LinkWhere }) => {
        h.linkWhere = where;
        const students = where.OR[0]?.studentId?.in ?? [];
        return h.link && students.includes(h.link.studentId) ? { id: h.link.id } : null;
      },
    },
  };
  return { prisma, default: prisma };
});

const { GET, POST } = await import("../route");
const { PRIVATE_ROOT } = await import("@/lib/documents/private-root");
const DIR = path.join(PRIVATE_ROOT, "tutor-resources", "t-test-resources");

const upload = (file: File) => {
  const body = new FormData();
  body.set("file", file);
  return POST(new Request("http://localhost/api/tutor/resources/", { method: "POST", body }));
};
const open = (id: string) => GET(new Request(`http://localhost/api/tutor/resources/?id=${id}`));

beforeEach(() => {
  h.user = { id: "u-tutor", accountType: "tutor" };
  h.assets = [];
  h.link = null;
  h.members = [];
});
afterAll(async () => {
  await rm(DIR, { recursive: true, force: true });
});

describe("POST /api/tutor/resources", () => {
  it("stores a PDF privately as an asset the tutor owns", async () => {
    const response = await upload(new File(["%PDF-1.4"], "Kinematics.pdf", { type: "application/pdf" }));
    const body = (await response.json()) as { assetId: string };

    expect(response.status).toBe(201);
    expect(h.assets).toEqual([
      expect.objectContaining({ id: body.assetId, createdById: "u-tutor", provider: "local", url: `/api/tutor/resources/?id=${body.assetId}` }),
    ]);
    expect(String(h.assets[0]!.key)).toMatch(/^tutor-resources\/t-test-resources\/\d+-.+\.pdf$/);
    expect(await readdir(DIR)).toHaveLength(1);
  });

  it("refuses a type it would not serve safely, and a non-tutor", async () => {
    expect((await upload(new File(["<script>"], "x.html", { type: "text/html" }))).status).toBe(415);
    h.user = { id: "u-student", accountType: "student" };
    expect((await upload(new File(["%PDF"], "a.pdf", { type: "application/pdf" }))).status).toBe(403);
    expect(h.assets).toEqual([]);
  });
});

describe("GET /api/tutor/resources", () => {
  const stored = async () => {
    const response = await upload(new File(["%PDF-1.4"], "Kinematics.pdf", { type: "application/pdf" }));
    return ((await response.json()) as { assetId: string }).assetId;
  };

  it("serves the uploader", async () => {
    const id = await stored();
    const response = await open(id);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("serves a student it is attached to, and 404s anyone else", async () => {
    const id = await stored();
    h.link = { id: "link-1", studentId: "u-student" };

    h.user = { id: "u-stranger", accountType: "student" };
    expect((await open(id)).status).toBe(404);

    h.user = { id: "u-student", accountType: "student" };
    expect((await open(id)).status).toBe(200);
    expect(h.linkWhere).toMatchObject({ resource: { assetId: id, isActive: true } });
  });

  it("serves a parent through their child", async () => {
    const id = await stored();
    h.user = { id: "u-parent", accountType: "student" };
    h.members = [
      { familyId: "fam-1", userId: "u-parent", role: "parent", leftAt: null },
      { familyId: "fam-1", userId: "u-child", role: "student", leftAt: null },
    ];
    h.link = { id: "link-1", studentId: "u-child" };

    expect((await open(id)).status).toBe(200);
    expect(JSON.stringify(h.linkWhere)).toContain("u-child");
  });

  // `role` is free text: an import writes "Parent", and a child can be stored
  // as "Student". Matched exactly, both got the parent a 404 for their own
  // child's worksheet.
  it.each([
    ["Parent", "student"],
    [" parent", "student"],
    ["GUARDIAN", "student"],
    ["parent", "Student"],
    ["Parent", " STUDENT "],
  ])("serves a parent stored as %j through a child stored as %j", async (parentRole, childRole) => {
    const id = await stored();
    h.user = { id: "u-parent", accountType: "student" };
    h.members = [
      { familyId: "fam-1", userId: "u-parent", role: parentRole, leftAt: null },
      { familyId: "fam-1", userId: "u-child", role: childRole, leftAt: null },
    ];
    h.link = { id: "link-1", studentId: "u-child" };

    expect((await open(id)).status).toBe(200);
  });

  it("does not serve a parent who has left, a child who has left, a grandparent or a sibling", async () => {
    const id = await stored();
    const LEFT = new Date("2026-11-01T00:00:00Z");
    h.link = { id: "link-1", studentId: "u-child" };

    // The parent has left the household.
    h.user = { id: "u-parent", accountType: "student" };
    h.members = [
      { familyId: "fam-1", userId: "u-parent", role: "Parent", leftAt: LEFT },
      { familyId: "fam-1", userId: "u-child", role: "student", leftAt: null },
    ];
    expect((await open(id)).status).toBe(404);

    // The child has left it.
    h.members = [
      { familyId: "fam-1", userId: "u-parent", role: "Parent", leftAt: null },
      { familyId: "fam-1", userId: "u-child", role: "student", leftAt: LEFT },
    ];
    expect((await open(id)).status).toBe(404);

    // A grandparent and a sibling in the same household are not parents.
    for (const [userId, role] of [
      ["u-gran", "grandparent"],
      ["u-sib", "Student"],
    ] as const) {
      h.user = { id: userId, accountType: "student" };
      h.members = [
        { familyId: "fam-1", userId, role, leftAt: null },
        { familyId: "fam-1", userId: "u-child", role: "student", leftAt: null },
      ];
      expect((await open(id)).status).toBe(404);
    }

    // A parent in another household.
    h.user = { id: "u-other", accountType: "student" };
    h.members = [
      { familyId: "fam-2", userId: "u-other", role: "Parent", leftAt: null },
      { familyId: "fam-1", userId: "u-child", role: "student", leftAt: null },
    ];
    expect((await open(id)).status).toBe(404);
  });
});
