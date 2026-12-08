import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The 360 record pages hold the viewer's territory too (audit item 0). The
 * lists, ⌘K search and the inspector are scoped, so a tutor's public slug or a
 * student id typed into the URL was the way round them. Outside the territory
 * the page answers "not found" before loading anything; unscoped staff (owners,
 * global roles) skip the check and its query entirely.
 */

const h = vi.hoisted(() => ({
  scopes: [] as Array<{ kind: string; refId: string }>,
  tutorCount: vi.fn<(args: { where: unknown }) => Promise<number>>(async () => 0),
  profileCount: vi.fn<(args: { where: unknown }) => Promise<number>>(async () => 0),
  loadTutor360: vi.fn(async () => null),
  loadStudent360: vi.fn(async () => null),
}));

vi.mock("@/lib/db", () => ({
  prisma: { tutor: { count: h.tutorCount }, studentProfile: { count: h.profileCount } },
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ scopes: h.scopes })),
  getStaffContext: vi.fn(async () => null),
  can: vi.fn(async () => false),
}));
vi.mock("@/app/admin/_lib/audit", () => ({ recordActivity: vi.fn(async () => {}) }));
vi.mock("@/app/admin/_lib/account-control", () => ({ accountControlState: vi.fn(async () => null) }));
vi.mock("@/app/admin/_lib/tutor-360", () => ({ loadTutor360: h.loadTutor360 }));
vi.mock("@/app/admin/_lib/student-360", () => ({ loadStudent360: h.loadStudent360, isSectionError: () => false }));
vi.mock("@/app/admin/students/[id]/actions", () => ({
  pauseStudentAction: vi.fn(),
  resumeStudentAction: vi.fn(),
  sendStudentPasswordResetAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw Object.assign(new Error("nf"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  },
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/admin",
  useSearchParams: () => new URLSearchParams(),
}));

const TutorRecord = (await import("@/app/admin/tutors/[id]/page")).default;
const StudentRecord = (await import("@/app/admin/students/[id]/page")).default;

const openTutor = (id: string) => TutorRecord({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });
const openStudent = (id: string) => StudentRecord({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  h.scopes = [];
});

describe("record pages and territory", () => {
  it("refuses a Gurgaon operator a tutor outside Gurgaon, by id or public slug, before loading it", async () => {
    h.scopes = [{ kind: "city", refId: "gurgaon" }];
    await expect(openTutor("priya-sharma-mumbai")).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    const where = JSON.stringify(h.tutorCount.mock.calls[0]![0].where);
    expect(where).toContain('{"OR":[{"id":"priya-sharma-mumbai"},{"slug":"priya-sharma-mumbai"}]}');
    expect(where).toContain('"citySlug":{"in":["gurgaon","gurugram"]}');
    expect(h.loadTutor360).not.toHaveBeenCalled();
  });

  it("refuses a Gurgaon operator a student outside Gurgaon, by profile or account id", async () => {
    h.scopes = [{ kind: "city", refId: "gurgaon" }];
    await expect(openStudent("user-mumbai")).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    const where = JSON.stringify(h.profileCount.mock.calls[0]![0].where);
    expect(where).toContain('{"OR":[{"id":"user-mumbai"},{"userId":"user-mumbai"}]}');
    expect(h.loadStudent360).not.toHaveBeenCalled();
  });

  it("lets a scoped operator through to a record inside the territory", async () => {
    h.scopes = [{ kind: "city", refId: "gurgaon" }];
    h.tutorCount.mockResolvedValueOnce(1);
    h.profileCount.mockResolvedValueOnce(1);
    // Past the gate, the (stubbed) loader finds nothing: the ordinary not-found.
    await expect(openTutor("t-gurgaon")).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    await expect(openStudent("u-gurgaon")).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    expect(h.loadTutor360).toHaveBeenCalledWith("t-gurgaon");
    expect(h.loadStudent360).toHaveBeenCalledWith("u-gurgaon");
  });

  it("asks nothing of an unscoped viewer: owners and global staff see every record", async () => {
    await expect(openTutor("t-anywhere")).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    await expect(openStudent("u-anywhere")).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    expect(h.tutorCount).not.toHaveBeenCalled();
    expect(h.profileCount).not.toHaveBeenCalled();
    expect(h.loadTutor360).toHaveBeenCalledWith("t-anywhere");
    expect(h.loadStudent360).toHaveBeenCalledWith("u-anywhere");
  });
});
