import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Recoverable deletion, and the erase that is not recoverable.
 *
 * These are the properties that cannot be seen from the console and that a
 * careless refactor would turn back into the hard delete this replaced:
 *
 *   1. One transaction. `Tutor.deletedAt`, `User.deletedAt`, the revoked
 *      credentials and the audit row all commit together — a committed delete
 *      without its snapshot is the exact failure that cost this team a tutor.
 *   2. The snapshot is complete. The audit row's `before` carries every one of
 *      the nine related tables, so a later cascade cannot make the record
 *      unrebuildable.
 *   3. The window is a hard edge, and the refusal names the date it lapsed.
 *   4. A reused slug refuses out loud instead of restoring under a new URL.
 *   5. Erase redacts rows rather than deleting them: payment and audit rows
 *      survive and still point at the account, and the erase's own audit row
 *      does not carry the data it just removed.
 *   6. Force sign-out revokes refresh tokens as well as sessions. Sessions
 *      alone would leave the account able to mint a new one.
 */

/* -------------------------------------------------------------------------- */
/* In-memory database                                                         */
/* -------------------------------------------------------------------------- */

type Row = Record<string, unknown> & { id: string };

const db = {
  users: [] as Row[],
  staffMembers: [] as Row[],
  userRoles: [] as Row[],
  tutors: [] as Row[],
  tutorProfiles: [] as Row[],
  tutorSubjects: [] as Row[],
  tutorCurriculums: [] as Row[],
  tutorLocations: [] as Row[],
  tutorAvailability: [] as Row[],
  tutorAssets: [] as Row[],
  tutorReviews: [] as Row[],
  tutorReachPages: [] as Row[],
  demoRequests: [] as Row[],
  tutorVerifications: [] as Row[],
  tutorQuality: [] as Row[],
  sessions: [] as Row[],
  refreshTokens: [] as Row[],
  studentProfiles: [] as Row[],
  messages: [] as Row[],
  consentRecords: [] as Row[],
  payments: [] as Row[],
  auditLogs: [] as Row[],
};

/** Transaction nesting at the moment a write happened. */
let txDepth = 0;
const writes: Array<{ table: string; op: string; depth: number }> = [];
/** Set to make the Phase 3 tables read as unmigrated. */
let verificationTableMissing = false;
let sequence = 0;
const nextId = (prefix: string) => `${prefix}-${(sequence += 1)}`;

function matchValue(expected: unknown, actual: unknown): boolean {
  if (expected === null) return actual === null || actual === undefined;
  if (expected instanceof Date) {
    return actual instanceof Date && actual.getTime() === expected.getTime();
  }
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    return Object.entries(expected as Record<string, unknown>).every(([op, operand]) => {
      switch (op) {
        case "not":
          return !matchValue(operand, actual);
        case "in":
          return Array.isArray(operand) && operand.includes(actual);
        case "gte":
          return actual instanceof Date && operand instanceof Date && actual.getTime() >= operand.getTime();
        case "gt":
          return actual instanceof Date && operand instanceof Date && actual.getTime() > operand.getTime();
        default:
          throw new Error(`stub: unsupported operator "${op}"`);
      }
    });
  }
  return actual === expected;
}

function matches(where: Record<string, unknown> | undefined, row: Row): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return (value as Array<Record<string, unknown>>).some((clause) => matches(clause, row));
    if (key === "AND") return (value as Array<Record<string, unknown>>).every((clause) => matches(clause, row));
    return matchValue(value, row[key]);
  });
}

type Args = {
  where?: Record<string, unknown>;
  data?: Record<string, unknown>;
  orderBy?: Record<string, "asc" | "desc">;
};

/**
 * `orderBy` is honoured because `pagesToRepublish` asks for the *latest*
 * soft-delete record. A stub that ignored it would return the oldest and the
 * spec for a delete/restore/delete sequence would pass for the wrong reason.
 */
function ordered(rows: Row[], orderBy: Args["orderBy"]): Row[] {
  const entries = Object.entries(orderBy ?? {});
  if (entries.length === 0) return rows;
  const [key, direction] = entries[0]!;
  return [...rows].sort((a, b) => {
    const left = a[key];
    const right = b[key];
    const score =
      left instanceof Date && right instanceof Date
        ? left.getTime() - right.getTime()
        : String(left ?? "").localeCompare(String(right ?? ""));
    return direction === "desc" ? -score : score;
  });
}

/**
 * `Prisma.DbNull` is how a Json column is set to SQL NULL, and Postgres stores
 * it as NULL. The stub does the same, so a spec can assert `toBeNull()` on a
 * redacted Json column instead of asserting on a Prisma sentinel.
 */
function normalise(data: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!data) return {};
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      value === Prisma.DbNull || value === Prisma.JsonNull ? null : value,
    ]),
  );
}

/** One Prisma delegate over one array. `select`/`include` are ignored. */
function table(name: string, rows: Row[], decorate: (row: Row) => Row = (row) => ({ ...row })) {
  const find = (where?: Record<string, unknown>, orderBy?: Args["orderBy"]) =>
    ordered(rows, orderBy).find((row) => matches(where, row));
  return {
    findFirst: async ({ where, orderBy }: Args = {}) => {
      const row = find(where, orderBy);
      return row ? decorate(row) : null;
    },
    findUnique: async ({ where }: Args = {}) => {
      const row = find(where);
      return row ? decorate(row) : null;
    },
    findMany: async ({ where, orderBy }: Args = {}) =>
      ordered(rows, orderBy)
        .filter((row) => matches(where, row))
        .map(decorate),
    count: async ({ where }: Args = {}) => rows.filter((row) => matches(where, row)).length,
    update: async ({ where, data }: Args) => {
      const row = find(where);
      if (!row) throw Object.assign(new Error(`No ${name} found`), { code: "P2025" });
      Object.assign(row, normalise(data));
      writes.push({ table: name, op: "update", depth: txDepth });
      return decorate(row);
    },
    updateMany: async ({ where, data }: Args) => {
      const hits = rows.filter((row) => matches(where, row));
      const patch = normalise(data);
      hits.forEach((row) => Object.assign(row, patch));
      writes.push({ table: name, op: "updateMany", depth: txDepth });
      return { count: hits.length };
    },
    create: async ({ data }: Args) => {
      const row = { id: nextId(name), ...(data ?? {}) } as Row;
      rows.push(row);
      writes.push({ table: name, op: "create", depth: txDepth });
      return row;
    },
    delete: async ({ where }: Args) => {
      const index = rows.findIndex((row) => matches(where, row));
      if (index < 0) throw Object.assign(new Error(`No ${name} found`), { code: "P2025" });
      const [row] = rows.splice(index, 1);
      writes.push({ table: name, op: "delete", depth: txDepth });
      return row!;
    },
  };
}

const MISSING_TABLE = () => Object.assign(new Error('relation "TutorVerification" does not exist'), { code: "P2021" });

vi.mock("@/lib/db", () => {
  /**
   * Prisma returns fresh plain objects, so a snapshot taken before a write is
   * unaffected by it. The first version of this stub handed out the live row
   * objects instead, and the snapshot spec "passed" against values the
   * transaction had already changed underneath it.
   */
  const copies = (rows: Row[]): Row[] => rows.map((row) => ({ ...row }));

  const withUserRelations = (row: Row): Row => ({
    ...row,
    staffMember: db.staffMembers.find((staff) => staff.userId === row.id) ?? null,
    roles: db.userRoles
      .filter((link) => link.userId === row.id)
      .map((link) => ({ role: { name: link.roleName } })),
    tutorProfile: (() => {
      const tutor = db.tutors.find((candidate) => candidate.userId === row.id);
      return tutor ? { ...tutor } : null;
    })(),
  });

  const withTutorRelations = (row: Row): Row => ({
    ...row,
    owner: row.userId
      ? (() => {
          const owner = db.users.find((user) => user.id === row.userId);
          return owner ? withUserRelations(owner) : null;
        })()
      : null,
    profile: (() => {
      const profile = db.tutorProfiles.find((candidate) => candidate.tutorId === row.id);
      return profile ? { ...profile } : null;
    })(),
    subjects: copies(db.tutorSubjects.filter((child) => child.tutorId === row.id)),
    curriculums: copies(db.tutorCurriculums.filter((child) => child.tutorId === row.id)),
    locations: copies(db.tutorLocations.filter((child) => child.tutorId === row.id)),
    availability: copies(db.tutorAvailability.filter((child) => child.tutorId === row.id)),
    assets: copies(db.tutorAssets.filter((child) => child.tutorId === row.id)),
    reviews: copies(db.tutorReviews.filter((child) => child.tutorId === row.id)),
    reachPages: copies(db.tutorReachPages.filter((child) => child.tutorId === row.id)),
    demoRequests: copies(db.demoRequests.filter((child) => child.tutorId === row.id)),
  });

  const verification = table("TutorVerification", db.tutorVerifications);
  const quality = table("TutorQuality", db.tutorQuality);

  const delegates = {
    user: table("User", db.users, withUserRelations),
    tutor: table("Tutor", db.tutors, withTutorRelations),
    tutorProfile: table("TutorProfile", db.tutorProfiles),
    tutorLocation: table("TutorLocation", db.tutorLocations),
    tutorReachPage: table("TutorReachPage", db.tutorReachPages),
    session: table("Session", db.sessions),
    refreshToken: table("RefreshToken", db.refreshTokens),
    studentProfile: table("StudentProfile", db.studentProfiles),
    message: table("Message", db.messages),
    consentRecord: table("ConsentRecord", db.consentRecords),
    payment: table("Payment", db.payments),
    auditLog: table("AuditLog", db.auditLogs),
    // forceSignOut's hierarchy check (staff.ts assertMayManage) reads the tree.
    // Reads only: presence writes keep failing quietly, as before.
    staffMember: { findMany: table("StaffMember", db.staffMembers).findMany },
    teamMember: { findMany: async () => [] },
    // Guarded by `isMissingTableError` in the module under test, so the stub
    // has to be able to behave like an unmigrated database.
    tutorVerification: {
      ...verification,
      findMany: async (args?: Args) => {
        if (verificationTableMissing) throw MISSING_TABLE();
        return verification.findMany(args);
      },
      count: async (args?: Args) => {
        if (verificationTableMissing) throw MISSING_TABLE();
        return verification.count(args);
      },
    },
    tutorQuality: {
      ...quality,
      findUnique: async (args?: Args) => {
        if (verificationTableMissing) throw MISSING_TABLE();
        return quality.findUnique(args);
      },
    },
  };

  return {
    prisma: {
      ...delegates,
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
        txDepth += 1;
        try {
          return await fn(delegates);
        } finally {
          txDepth -= 1;
        }
      },
    },
  };
});

vi.mock("../admin-auth", () => ({
  getAdminSession: vi.fn(async () => ({
    username: "asha",
    email: "asha@ibgram.com",
    role: "owner",
    permissions: [],
    issuedAt: 1,
    expiresAt: 9_999_999_999_999,
  })),
}));

vi.mock("next/headers", () => ({
  headers: async () => ({ get: () => null }),
  cookies: async () => ({ get: () => undefined, set: () => undefined }),
}));

// The real shape Next 16 throws: the digest, not a "NEXT_NOT_FOUND" message.
// `account-actions.ts` matches on the digest prefix, so the stub has to carry it.
const NOT_FOUND_DIGEST = "NEXT_HTTP_ERROR_FALLBACK;404";
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  notFound: () => {
    const error = new Error(NOT_FOUND_DIGEST) as Error & { digest: string };
    error.digest = NOT_FOUND_DIGEST;
    throw error;
  },
  useRouter: () => ({ refresh }),
}));

// Cache purging is not what these specs are about, and the real helpers walk
// the whole city/area dataset to build their path list.
const publishGate = vi.hoisted(() => ({ canPublish: true }));
vi.mock("@/lib/tutor/publish-gate", () => ({
  storedProfileVerdict: async () => ({ canPublish: publishGate.canPublish, summary: "Add a subject." }),
}));

vi.mock("@/lib/cache/affected-paths", () => ({
  getAffectedPathsForTutor: () => ({ paths: [], tags: [] }),
}));
vi.mock("@/lib/cache/revalidation", () => ({
  applyRevalidationTargets: (targets: unknown) => targets,
}));

const {
  RECOVERY_WINDOW_DAYS,
  SOFT_DELETE_ACTION,
  daysRemaining,
  eraseAccount,
  forceSignOut,
  listRecoverable,
  pauseAccount,
  restorableSlug,
  restoreTutor,
  resumeAccount,
  softDeleteTutor,
} = await import("../account-control");

const { restoreTutorAction, softDeleteTutorAction, pauseAccountAction } = await import(
  "../account-actions"
);

const { createElement } = await import("react");
const { render, screen, cleanup, fireEvent, waitFor, within } = await import("@testing-library/react");
const { AccountControls } = await import("../../_ui/AccountControls");
type ControlProps = Parameters<typeof AccountControls>[0];

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const DAY_MS = 86_400_000;
const NOW = new Date("2026-11-10T09:00:00.000Z");
const REASON = "Tutor asked us to close the profile — ticket 4412.";

function seed() {
  for (const rows of Object.values(db)) rows.length = 0;
  writes.length = 0;
  txDepth = 0;
  sequence = 0;
  verificationTableMissing = false;

  // The signed-in owner the access gate resolves.
  db.users.push({ id: "user-staff", username: "asha", email: "asha@ibgram.com", deletedAt: null });
  db.staffMembers.push({
    id: "staff-1",
    userId: "user-staff",
    level: "owner",
    status: "active",
    grants: [],
    scopes: [],
  });

  // The tutor under test, and its login. "viewer" is what a public signup gets.
  db.users.push({
    id: "user-priya",
    username: "priya",
    email: "priya@example.com",
    firstName: "Priya",
    lastName: "Sharma",
    avatarUrl: "/api/media/tutor-photos/priya.jpg",
    headline: "IB Maths HL",
    bio: "Twelve years of DP Maths.",
    subjects: ["Maths"],
    passwordHash: "scrypt:aaaa:bbbb",
    status: "active",
    deletedAt: null,
  });
  db.userRoles.push({ id: "link-1", userId: "user-priya", roleName: "viewer" });

  db.tutors.push({
    id: "tutor-priya",
    slug: "priya-sharma",
    userId: "user-priya",
    displayName: "Priya Sharma",
    email: "priya@example.com",
    phone: "+91 98765 43210",
    headline: "IB Maths HL",
    bio: "Twelve years of DP Maths.",
    about: "Taught at three IB schools.",
    avatarUrl: "/api/media/tutor-photos/priya.jpg",
    status: "active",
    deletedAt: null,
  });

  // The nine related tables, so the snapshot has something to be complete about.
  db.tutorProfiles.push({ id: "prof-1", tutorId: "tutor-priya", education: "MSc, Delhi University", metadata: { note: "x" } });
  db.tutorSubjects.push(
    { id: "subj-1", tutorId: "tutor-priya", subjectName: "Maths AA", subjectSlug: "maths-aa" },
    { id: "subj-2", tutorId: "tutor-priya", subjectName: "Physics", subjectSlug: "physics" },
  );
  db.tutorCurriculums.push({ id: "cur-1", tutorId: "tutor-priya", curriculum: "IB" });
  db.tutorLocations.push({ id: "loc-1", tutorId: "tutor-priya", cityName: "Gurgaon", notes: "Sector 56, Oak Villa" });
  db.tutorAvailability.push({ id: "av-1", tutorId: "tutor-priya", dayOfWeek: 2 });
  db.tutorAssets.push({ id: "ta-1", tutorId: "tutor-priya", assetId: "asset-1" });
  db.tutorReviews.push({ id: "rev-1", tutorId: "tutor-priya", authorName: "Ravi Menon", quote: "Excellent." });
  db.tutorReachPages.push(
    {
      id: "reach-1",
      tutorId: "tutor-priya",
      slug: "ib-maths-tutor-priya",
      title: "IB DP Maths Home Tutor — Priya Sharma",
      body: "1200 words",
      status: "published",
    },
    // Already a draft before the delete: a restore must not publish it.
    {
      id: "reach-2",
      tutorId: "tutor-priya",
      slug: "igcse-physics-tutor-priya",
      title: "IGCSE Physics Tutor — Priya Sharma",
      body: "half written",
      status: "draft",
    },
  );
  db.demoRequests.push({ id: "demo-1", tutorId: "tutor-priya", studentId: "user-student" });
  db.tutorVerifications.push({
    id: "ver-1",
    tutorId: "tutor-priya",
    kind: "id-front",
    storageKey: "verifications/priya-passport.jpg",
    filename: "passport.jpg",
    status: "approved",
  });
  db.tutorQuality.push({ id: "tutor-priya", tutorId: "tutor-priya", band: 5, score: 71 });

  db.sessions.push(
    { id: "sess-1", userId: "user-priya", revokedAt: null, expiresAt: new Date("2026-12-01T00:00:00.000Z") },
    { id: "sess-2", userId: "user-priya", revokedAt: null, expiresAt: new Date("2026-12-01T00:00:00.000Z") },
    { id: "sess-3", userId: "user-priya", revokedAt: new Date("2026-11-01T00:00:00.000Z"), expiresAt: new Date("2026-12-01T00:00:00.000Z") },
    { id: "sess-other", userId: "user-staff", revokedAt: null, expiresAt: new Date("2026-12-01T00:00:00.000Z") },
  );
  db.refreshTokens.push(
    { id: "rt-1", userId: "user-priya", revokedAt: null },
    { id: "rt-2", userId: "user-priya", revokedAt: null },
  );

  db.studentProfiles.push({
    id: "sp-1",
    userId: "user-priya",
    phone: "+91 98765 43210",
    parentName: "Anita Sharma",
    school: "DPS Gurgaon",
    goals: "Raise AA HL from 5 to 7",
    city: "Gurgaon",
    curriculum: "IB",
  });
  db.messages.push(
    { id: "msg-1", senderId: "user-priya", kind: "text", body: "My number is 98765 43210", attachmentUrl: null },
    { id: "msg-2", senderId: "user-priya", kind: "image", body: "", attachmentUrl: "/uploads/chat/x.jpg" },
    { id: "msg-3", senderId: "user-student", kind: "text", body: "Thanks!", attachmentUrl: null },
  );
  db.consentRecords.push({
    id: "consent-1",
    userId: "user-priya",
    kind: "marketing",
    granted: true,
    statement: "I agree to marketing emails.",
    ipAddress: "49.37.1.1",
    userAgent: "Chrome",
  });
  db.payments.push({
    id: "pay-1",
    orderId: "order_ABC123",
    status: "paid",
    amount: 24000,
    customerName: "Priya Sharma",
    customerEmail: "priya@example.com",
    customerPhone: "+91 98765 43210",
    tutorId: "tutor-priya",
  });
}

const tutorRow = () => db.tutors.find((row) => row.id === "tutor-priya")!;
const userRow = () => db.users.find((row) => row.id === "user-priya")!;
const auditFor = (action: string) => db.auditLogs.filter((row) => row.action === action);

beforeEach(seed);

/* -------------------------------------------------------------------------- */
/* Soft delete                                                               */
/* -------------------------------------------------------------------------- */

describe("softDeleteTutor", () => {
  it("sets both deletedAt values, and every write lands in one transaction", async () => {
    const result = await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });

    expect(tutorRow().deletedAt).toBeInstanceOf(Date);
    expect(userRow().deletedAt).toBeInstanceOf(Date);
    expect((tutorRow().deletedAt as Date).getTime()).toBe((userRow().deletedAt as Date).getTime());
    expect(result.userId).toBe("user-priya");

    // Nothing was written outside the transaction, and the audit row is one of
    // the writes inside it — so a committed delete cannot exist unlogged.
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every((write) => write.depth === 1)).toBe(true);
    expect(writes).toEqual(
      expect.arrayContaining([
        { table: "Tutor", op: "updateMany", depth: 1 },
        { table: "User", op: "update", depth: 1 },
        { table: "AuditLog", op: "create", depth: 1 },
      ]),
    );
  });

  it("writes a snapshot of all nine related tables onto the audit row", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });

    const [row] = auditFor(SOFT_DELETE_ACTION);
    expect(row).toBeDefined();
    const before = row!.beforeJson as {
      tutor: Record<string, unknown>;
      owner: Record<string, unknown> | null;
      counts: Record<string, number>;
      verifications: unknown[];
      quality: unknown;
    };

    expect(before.counts).toMatchObject({
      profile: 1,
      subjects: 2,
      curriculums: 1,
      locations: 1,
      availability: 1,
      assets: 1,
      reviews: 1,
      reachPages: 2,
      demoRequests: 1,
      verifications: 1,
      quality: 1,
    });
    // The rows themselves, not just their counts: a count cannot be restored from.
    expect(before.tutor.subjects).toHaveLength(2);
    expect(before.tutor.reachPages).toMatchObject([
      { slug: "ib-maths-tutor-priya", body: "1200 words", status: "published" },
      { slug: "igcse-physics-tutor-priya", status: "draft" },
    ]);
    expect(before.owner?.email).toBe("priya@example.com");
    expect(row!.metadata).toMatchObject({ originalSlug: "priya-sharma", recoveryWindowDays: 30 });
  });

  it("frees the slug and revokes every live credential", async () => {
    const result = await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });

    expect(tutorRow().slug).not.toBe("priya-sharma");
    expect(restorableSlug(String(tutorRow().slug))).toBe("priya-sharma");
    expect(result.revoked).toEqual({ sessions: 2, refreshTokens: 2 });
    // Someone else's session is untouched.
    expect(db.sessions.find((row) => row.id === "sess-other")!.revokedAt).toBeNull();
    // An already-revoked session keeps its original timestamp.
    expect(db.sessions.find((row) => row.id === "sess-3")!.revokedAt).toEqual(
      new Date("2026-11-01T00:00:00.000Z"),
    );
  });

  it("takes the tutor's published landing pages down with it", async () => {
    // These are served on page status alone — src/lib/cms/tutor-reach.ts never
    // checks tutor.deletedAt — so a soft delete that left them alone would
    // keep "IB DP Maths Home Tutor — Priya Sharma" live on a deleted tutor.
    const result = await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });

    expect(result.unpublishedPages).toBe(1);
    expect(db.tutorReachPages.find((row) => row.id === "reach-1")!.status).toBe("draft");
    expect(db.tutorReachPages.find((row) => row.id === "reach-2")!.status).toBe("draft");
    expect(auditFor(SOFT_DELETE_ACTION)[0]!.metadata).toMatchObject({
      unpublishedReachPageIds: ["reach-1"],
    });
  });

  it("refuses a short reason, and writes nothing", async () => {
    await expect(softDeleteTutor({ tutorId: "tutor-priya", reason: "spam" })).rejects.toThrow();
    expect(tutorRow().deletedAt).toBeNull();
    expect(writes).toHaveLength(0);
  });

  it("refuses a second delete, naming the window it is already inside", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    await expect(softDeleteTutor({ tutorId: "tutor-priya", reason: REASON })).rejects.toThrow(
      /already deleted.*restorable until/i,
    );
  });

  it("refuses to close a staff login", async () => {
    db.userRoles.push({ id: "link-2", userId: "user-priya", roleName: "admin" });
    await expect(softDeleteTutor({ tutorId: "tutor-priya", reason: REASON })).rejects.toThrow(
      /staff account/i,
    );
    expect(tutorRow().deletedAt).toBeNull();
  });

  it("still deletes when the Phase 3 tables have not been migrated", async () => {
    verificationTableMissing = true;
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });

    expect(tutorRow().deletedAt).toBeInstanceOf(Date);
    const [row] = auditFor(SOFT_DELETE_ACTION);
    expect((row!.beforeJson as { counts: Record<string, number> }).counts).toMatchObject({
      verifications: 0,
      quality: 0,
      subjects: 2,
    });
  });
});

/* -------------------------------------------------------------------------- */
/* Restore                                                                   */
/* -------------------------------------------------------------------------- */

describe("restoreTutor", () => {
  it("restores inside the window, putting the slug and both rows back", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    const deletedAt = tutorRow().deletedAt as Date;

    const result = await restoreTutor({
      tutorId: "tutor-priya",
      reason: "Tutor changed their mind — ticket 4418.",
      now: new Date(deletedAt.getTime() + 29 * DAY_MS),
    });

    expect(result.slug).toBe("priya-sharma");
    expect(tutorRow()).toMatchObject({ slug: "priya-sharma", deletedAt: null });
    expect(userRow().deletedAt).toBeNull();
    // Visibility is not guessed at: status was never touched by the delete.
    expect(tutorRow().status).toBe("active");
    expect(auditFor("tutor.restore")).toHaveLength(1);
  });

  it("republishes exactly the landing pages the delete took down", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    const deletedAt = tutorRow().deletedAt as Date;

    const result = await restoreTutor({
      tutorId: "tutor-priya",
      reason: "Restoring the profile and its pages — ticket 4425.",
      now: new Date(deletedAt.getTime() + DAY_MS),
    });

    expect(result).toMatchObject({ republishedPages: 1, pagesUnknown: false });
    expect(db.tutorReachPages.find((row) => row.id === "reach-1")!.status).toBe("published");
    // The one an editor had already drafted stays drafted.
    expect(db.tutorReachPages.find((row) => row.id === "reach-2")!.status).toBe("draft");
  });

  it("leaves pages drafted, and says so, when the delete record is gone", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    const deletedAt = tutorRow().deletedAt as Date;
    // Audit rows are pruned eventually; the restore must not guess.
    db.auditLogs.length = 0;

    const result = await restoreTutor({
      tutorId: "tutor-priya",
      reason: "Restoring after the audit prune — ticket 4426.",
      now: new Date(deletedAt.getTime() + DAY_MS),
    });

    expect(result).toMatchObject({ republishedPages: 0, pagesUnknown: true });
    expect(db.tutorReachPages.every((row) => row.status === "draft")).toBe(true);
    expect(tutorRow().deletedAt).toBeNull();
  });

  it("brings a paused profile back paused, not live", async () => {
    await pauseAccount({ tutorId: "tutor-priya" });
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    const deletedAt = tutorRow().deletedAt as Date;

    await restoreTutor({
      tutorId: "tutor-priya",
      reason: "Restoring the paused profile — ticket 4419.",
      now: new Date(deletedAt.getTime() + DAY_MS),
    });

    expect(tutorRow().status).toBe("paused");
  });

  it("is refused on day 31, naming the date the window lapsed", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    const deletedAt = tutorRow().deletedAt as Date;
    const parked = tutorRow().slug;

    await expect(
      restoreTutor({
        tutorId: "tutor-priya",
        reason: "Late restore attempt — ticket 4420.",
        now: new Date(deletedAt.getTime() + 31 * DAY_MS),
      }),
    ).rejects.toThrow(new RegExp(`${RECOVERY_WINDOW_DAYS}-day recovery window.*lapsed on \\d`, "i"));

    // Refused means nothing moved.
    expect(tutorRow().deletedAt).toEqual(deletedAt);
    expect(tutorRow().slug).toBe(parked);
    expect(auditFor("tutor.restore")).toHaveLength(0);
  });

  it("holds the edge: day 30 restores, one millisecond later does not", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    const deletedAt = tutorRow().deletedAt as Date;

    expect(daysRemaining(deletedAt, new Date(deletedAt.getTime() + 30 * DAY_MS))).toBe(0);
    await expect(
      restoreTutor({
        tutorId: "tutor-priya",
        reason: "Exactly on the boundary — ticket 4421.",
        now: new Date(deletedAt.getTime() + 30 * DAY_MS),
      }),
    ).rejects.toThrow(/lapsed/i);

    await expect(
      restoreTutor({
        tutorId: "tutor-priya",
        reason: "One millisecond inside — ticket 4422.",
        now: new Date(deletedAt.getTime() + 30 * DAY_MS - 1),
      }),
    ).resolves.toMatchObject({ slug: "priya-sharma" });
  });

  it("is refused, by name, when the slug has been reused", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    const deletedAt = tutorRow().deletedAt as Date;

    // The freed slug is taken by a re-onboarded tutor.
    db.tutors.push({
      id: "tutor-new",
      slug: "priya-sharma",
      userId: null,
      displayName: "Priya Sharma (new)",
      status: "active",
      deletedAt: null,
    });

    await expect(
      restoreTutor({
        tutorId: "tutor-priya",
        reason: "Restoring after the re-onboard — ticket 4423.",
        now: new Date(deletedAt.getTime() + DAY_MS),
      }),
    ).rejects.toThrow(/slug "priya-sharma" now belongs to Priya Sharma \(new\)/i);

    // Nothing renamed silently, and the deleted row stayed deleted.
    expect(db.tutors.find((row) => row.id === "tutor-new")!.slug).toBe("priya-sharma");
    expect(tutorRow().deletedAt).toEqual(deletedAt);
    expect(auditFor("tutor.restore")).toHaveLength(0);
  });

  it("refuses to restore a record that was never deleted", async () => {
    await expect(
      restoreTutor({ tutorId: "tutor-priya", reason: "Nothing to restore here — ticket 4424." }),
    ).rejects.toThrow(/not deleted/i);
  });

  // An erase restamps deletedAt, so an erased shell sits "inside" a fresh window.
  it("refuses to restore a tutor that was erased, however recent the erase", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    await eraseAccount({ userId: "user-priya", reason: "DPDP erasure request — ticket 4425." });

    await expect(
      restoreTutor({ tutorId: "tutor-priya", reason: "Trying to bring it back — ticket 4426." }),
    ).rejects.toThrow(/erased under DPDP/);
    expect(auditFor("tutor.restore")).toHaveLength(0);
  });
});

/* -------------------------------------------------------------------------- */
/* The recovery bin                                                          */
/* -------------------------------------------------------------------------- */

describe("listRecoverable", () => {
  it("lists what is still inside the window with days remaining, and drops what is not", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    const deletedAt = tutorRow().deletedAt as Date;

    db.tutors.push({
      id: "tutor-old",
      slug: "deleted-1700000000000-old-tutor",
      userId: null,
      displayName: "Old Tutor",
      status: "archived",
      deletedAt: new Date(deletedAt.getTime() - 40 * DAY_MS),
    });

    const rows = await listRecoverable({ now: new Date(deletedAt.getTime() + 2 * DAY_MS) });

    expect(rows.map((row) => row.tutorId)).toEqual(["tutor-priya"]);
    expect(rows[0]).toMatchObject({ slug: "priya-sharma", daysRemaining: 28 });
    expect(rows[0]!.parkedSlug).not.toBe("priya-sharma");
  });

  it("leaves out a tutor that has been erased", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    await eraseAccount({ userId: "user-priya", reason: "DPDP erasure request — ticket 4427." });

    expect(await listRecoverable()).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Pause / resume                                                            */
/* -------------------------------------------------------------------------- */

describe("pause and resume", () => {
  it("moves Tutor.status between paused and active, and audits both", async () => {
    await pauseAccount({ tutorId: "tutor-priya" });
    expect(tutorRow().status).toBe("paused");

    await resumeAccount({ tutorId: "tutor-priya" });
    expect(tutorRow().status).toBe("active");

    expect(auditFor("tutor.pause")).toHaveLength(1);
    expect(auditFor("tutor.resume")).toHaveLength(1);
  });

  it("will not resume a profile that is not complete enough to publish", async () => {
    await pauseAccount({ tutorId: "tutor-priya" });
    publishGate.canPublish = false;
    await expect(resumeAccount({ tutorId: "tutor-priya" })).rejects.toThrow(/Add a subject/);
    publishGate.canPublish = true;
    expect(tutorRow().status).toBe("paused");
    expect(auditFor("tutor.resume")).toHaveLength(0);
  });

  it("refuses to change visibility on a deleted record", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    await expect(pauseAccount({ tutorId: "tutor-priya" })).rejects.toThrow(/deleted/i);
  });

  it("records a pause over the tutor's own hide, so they cannot unhide it", async () => {
    // Self-hidden: paused, with no tutor.pause row for /api/tutor/visibility to find.
    tutorRow().status = "paused";

    await pauseAccount({ tutorId: "tutor-priya" });
    expect(auditFor("tutor.pause")).toHaveLength(1);

    await expect(pauseAccount({ tutorId: "tutor-priya" })).rejects.toThrow(/already paused/);
    expect(auditFor("tutor.pause")).toHaveLength(1);
  });
});

describe("pause after a bulk reactivation", () => {
  it("records a new pause when the tutor has hidden since the team's old one", async () => {
    // A bulk reactivation writes no tutor.resume, so the old pause is still the
    // newest team row; the tutor's later self-hide is what shows it is spent.
    tutorRow().status = "paused";
    db.auditLogs.push(
      { id: "a1", entityType: "Tutor", entityId: "tutor-priya", action: "tutor.pause", createdAt: new Date("2026-12-01") },
      { id: "a2", entityType: "Tutor", entityId: "tutor-priya", action: "tutor.self_hide", createdAt: new Date("2026-12-05") },
    );

    await pauseAccount({ tutorId: "tutor-priya" });

    expect(auditFor("tutor.pause")).toHaveLength(2);
  });
});

/* -------------------------------------------------------------------------- */
/* Force sign-out                                                            */
/* -------------------------------------------------------------------------- */

describe("forceSignOut", () => {
  it("revokes every session and every refresh token for that user alone", async () => {
    const result = await forceSignOut({
      userId: "user-priya",
      reason: "Shared password reported — ticket 4430.",
    });

    expect(result).toMatchObject({ sessions: 2, refreshTokens: 2 });
    const live = db.sessions.filter((row) => row.userId === "user-priya" && row.revokedAt === null);
    expect(live).toHaveLength(0);
    expect(db.refreshTokens.every((row) => row.revokedAt !== null)).toBe(true);
    expect(db.sessions.find((row) => row.id === "sess-other")!.revokedAt).toBeNull();

    const [audit] = auditFor("account.force-signout");
    expect(audit!.metadata).toMatchObject({ reason: "Shared password reported — ticket 4430." });
  });

  it("refuses without a written reason", async () => {
    await expect(forceSignOut({ userId: "user-priya", reason: "" })).rejects.toThrow();
    expect(db.sessions.filter((row) => row.userId === "user-priya" && row.revokedAt === null)).toHaveLength(2);
  });

  it("lets a lead holding access.manage sign out a customer, but not a peer or an owner", async () => {
    // Console sign-ins are Session rows, so without this a lead could keep an
    // owner signed out of the admin.
    Object.assign(db.staffMembers[0]!, {
      level: "lead",
      grants: [{ capability: "access.manage", expiresAt: null }],
    });
    db.users.push(
      { id: "user-lead2", username: "lead2", deletedAt: null },
      { id: "user-super", username: "super", deletedAt: null },
    );
    db.staffMembers.push({ id: "staff-2", userId: "user-lead2", level: "lead", status: "active", grants: [], scopes: [] });
    // A super_admin with no StaffMember row signs in to the console as owner.
    db.userRoles.push({ id: "link-2", userId: "user-super", roleName: "super_admin" });
    db.sessions.push(
      { id: "sess-lead2", userId: "user-lead2", revokedAt: null, expiresAt: new Date("2026-12-01T00:00:00.000Z") },
      { id: "sess-super", userId: "user-super", revokedAt: null, expiresAt: new Date("2026-12-01T00:00:00.000Z") },
    );
    const reason = "Shared password reported — ticket 4431.";

    await expect(forceSignOut({ userId: "user-lead2", reason })).rejects.toThrow(/below your own level/);
    await expect(forceSignOut({ userId: "user-super", reason })).rejects.toThrow(/at or above your own level/);
    await expect(forceSignOut({ userId: "user-staff", reason })).rejects.toThrow(/can't change your own access/);
    expect(db.sessions.filter((row) => row.id !== "sess-3" && row.revokedAt !== null)).toEqual([]);

    await expect(forceSignOut({ userId: "user-priya", reason })).resolves.toMatchObject({ sessions: 2 });
  });

  it("lets a manager holding access.manage sign out their own report, but not an Executive outside their team", async () => {
    Object.assign(db.staffMembers[0]!, {
      level: "manager",
      grants: [{ capability: "access.manage", expiresAt: null }],
    });
    db.users.push(
      { id: "user-mine", username: "mine", deletedAt: null },
      { id: "user-other", username: "other", deletedAt: null },
    );
    db.staffMembers.push(
      { id: "staff-mine", userId: "user-mine", level: "operator", status: "active", reportsToId: "staff-1", grants: [], scopes: [] },
      { id: "staff-other", userId: "user-other", level: "operator", status: "active", reportsToId: null, grants: [], scopes: [] },
    );
    const expiresAt = new Date("2026-12-01T00:00:00.000Z");
    db.sessions.push(
      { id: "sess-mine", userId: "user-mine", revokedAt: null, expiresAt },
      { id: "sess-outside", userId: "user-other", revokedAt: null, expiresAt },
    );
    const reason = "Shared password reported — ticket 4432.";

    await expect(forceSignOut({ userId: "user-other", reason })).rejects.toThrow(/own team/);
    expect(db.sessions.find((row) => row.id === "sess-outside")!.revokedAt).toBeNull();

    await expect(forceSignOut({ userId: "user-mine", reason })).resolves.toMatchObject({ sessions: 1 });
  });

  it("signs out a leaver outside the manager's team: they have no console access left to protect", async () => {
    // A tutor-login reset of a leaver who still teaches calls this; refusing it
    // left their old sessions alive after the password changed.
    Object.assign(db.staffMembers[0]!, {
      level: "manager",
      grants: [{ capability: "access.manage", expiresAt: null }],
    });
    db.users.push({ id: "user-left", username: "left", deletedAt: null });
    db.staffMembers.push(
      { id: "staff-left", userId: "user-left", level: "operator", status: "offboarded", reportsToId: null, grants: [], scopes: [] },
    );
    db.sessions.push({ id: "sess-left", userId: "user-left", revokedAt: null, expiresAt: new Date("2026-12-01T00:00:00.000Z") });

    await expect(
      forceSignOut({ userId: "user-left", reason: "Password reset for a leaver who still teaches — ticket 4433." }),
    ).resolves.toMatchObject({ sessions: 1 });
  });
});

/* -------------------------------------------------------------------------- */
/* DPDP erase                                                                */
/* -------------------------------------------------------------------------- */

describe("eraseAccount", () => {
  const ERASE_REASON = "DPDP erasure request received 10 Nov — ticket 4440.";

  it("redacts in place instead of deleting, and keeps payment and audit rows intact", async () => {
    const auditBefore = db.auditLogs.length;
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    const auditAfterDelete = db.auditLogs.length;

    await eraseAccount({ userId: "user-priya", reason: ERASE_REASON });

    // Nothing was deleted.
    expect(db.users.some((row) => row.id === "user-priya")).toBe(true);
    expect(db.tutors.some((row) => row.id === "tutor-priya")).toBe(true);
    expect(db.studentProfiles).toHaveLength(1);
    expect(db.messages).toHaveLength(3);
    expect(db.consentRecords).toHaveLength(1);
    expect(db.tutorVerifications).toHaveLength(1);

    // The money is untouched, denormalised customer details and all.
    expect(db.payments[0]).toMatchObject({
      orderId: "order_ABC123",
      customerName: "Priya Sharma",
      customerEmail: "priya@example.com",
      amount: 24000,
    });

    // The trail grew and still points at the account.
    expect(db.auditLogs.length).toBeGreaterThan(auditAfterDelete);
    expect(auditAfterDelete).toBeGreaterThan(auditBefore);
    expect(auditFor("account.erase")).toHaveLength(1);
    expect(auditFor("account.erase")[0]!.entityId).toBe("user-priya");
  });

  it("overwrites every identifying field", async () => {
    await eraseAccount({ userId: "user-priya", reason: ERASE_REASON });

    expect(userRow()).toMatchObject({
      email: "erased-user-priya@erased.invalid",
      username: "erased-user-priya",
      passwordHash: "",
      firstName: null,
      lastName: null,
      avatarUrl: null,
      headline: null,
      bio: null,
      status: "deleted",
    });
    expect(userRow().deletedAt).toBeInstanceOf(Date);
    expect(userRow().subjects).toEqual([]);

    expect(tutorRow()).toMatchObject({
      displayName: "Erased account",
      email: null,
      phone: null,
      bio: null,
      about: null,
      avatarUrl: null,
    });
    expect(tutorRow().deletedAt).toBeInstanceOf(Date);
    expect(tutorRow().slug).not.toBe("priya-sharma");

    expect(db.studentProfiles[0]).toMatchObject({
      phone: "[erased]",
      parentName: null,
      school: null,
      goals: null,
      // Not identifying on its own, and the intake reports run on it.
      city: "Gurgaon",
      curriculum: "IB",
    });
    expect(db.tutorProfiles[0]).toMatchObject({ education: null, metadata: null });
    expect(db.tutorLocations[0]).toMatchObject({ notes: null, cityName: "Gurgaon" });

    // A scan of their ID can no longer be resolved by the document route.
    expect(db.tutorVerifications[0]).toMatchObject({ storageKey: "", filename: "[erased]" });

    // Their SEO pages named them in the title and were served on page status.
    expect(db.tutorReachPages.every((row) => row.status === "draft")).toBe(true);

    // Their own messages, but not the other party's. Redacted into the same
    // shape an unsend writes, so the thread renders it as an unsent bubble.
    const theirs = db.messages.filter((row) => row.senderId === "user-priya");
    expect(theirs).toHaveLength(2);
    expect(theirs.every((row) => row.body === "" && row.attachmentUrl === null)).toBe(true);
    expect(theirs.every((row) => row.deletedAt instanceof Date && row.meta === null)).toBe(true);
    expect(db.messages.find((row) => row.id === "msg-3")!.body).toBe("Thanks!");
    expect(db.messages.find((row) => row.id === "msg-3")!.deletedAt).toBeUndefined();

    expect(db.consentRecords[0]).toMatchObject({
      ipAddress: null,
      userAgent: null,
      // Consent you cannot demonstrate is worse than consent you recorded.
      statement: "I agree to marketing emails.",
      granted: true,
    });

    // All credentials dead.
    expect(db.sessions.filter((row) => row.userId === "user-priya" && row.revokedAt === null)).toHaveLength(0);
    expect(db.refreshTokens.every((row) => row.revokedAt !== null)).toBe(true);
  });

  it("leaves no copy of the data on any audit row, including its own snapshot", async () => {
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    expect(auditFor(SOFT_DELETE_ACTION)[0]!.beforeJson).toBeTruthy();

    await eraseAccount({ userId: "user-priya", reason: ERASE_REASON });

    // The recovery snapshot held the whole record; it is the obvious leak.
    expect(auditFor(SOFT_DELETE_ACTION)[0]!.beforeJson).toBeNull();
    expect(auditFor(SOFT_DELETE_ACTION)[0]!.afterJson).toBeNull();
    // The row itself survives: who, when and why are still answerable.
    expect(auditFor(SOFT_DELETE_ACTION)[0]!.metadata).toMatchObject({ reason: REASON });

    // And the erase did not write the data onto its own row.
    const erase = auditFor("account.erase")[0]!;
    expect(JSON.stringify([erase.beforeJson, erase.afterJson])).not.toMatch(/priya@example\.com|98765|Priya Sharma/);
  });

  it("refuses to erase a staff login", async () => {
    db.staffMembers.push({ id: "staff-2", userId: "user-priya", level: "manager", status: "active", grants: [], scopes: [] });
    await expect(eraseAccount({ userId: "user-priya", reason: ERASE_REASON })).rejects.toThrow(/staff account/i);
    expect(userRow().email).toBe("priya@example.com");
  });

  it("refuses without a written reason, changing nothing", async () => {
    await expect(eraseAccount({ userId: "user-priya", reason: "please" })).rejects.toThrow();
    expect(userRow().email).toBe("priya@example.com");
    expect(writes).toHaveLength(0);
  });

  it("erases without the Phase 3 tables, recording that it skipped them", async () => {
    verificationTableMissing = true;
    await eraseAccount({ userId: "user-priya", reason: ERASE_REASON });

    expect(userRow().email).toBe("erased-user-priya@erased.invalid");
    expect(db.tutorVerifications[0]!.storageKey).toBe("verifications/priya-passport.jpg");
    expect(auditFor("account.erase")[0]!.metadata).toMatchObject({
      verificationsSkipped: "table not migrated",
    });
  });
});

/* -------------------------------------------------------------------------- */
/* The action wrappers                                                       */
/* -------------------------------------------------------------------------- */

describe("account actions", () => {
  it("return { ok } with a message the operator can act on", async () => {
    await expect(pauseAccountAction({ tutorId: "tutor-priya" })).resolves.toMatchObject({ ok: true });
    expect(tutorRow().status).toBe("paused");

    const deleted = await softDeleteTutorAction({ tutorId: "tutor-priya", reason: REASON });
    expect(deleted.ok).toBe(true);
    expect(deleted.ok && deleted.message).toMatch(/Restorable until \d+ \w+ \d{4}/);
  });

  it("turn a refusal into { error } instead of throwing", async () => {
    const short = await softDeleteTutorAction({ tutorId: "tutor-priya", reason: "nope" });
    expect(short).toEqual({ ok: false, error: "Write a reason of at least 8 characters before confirming." });
    expect(tutorRow().deletedAt).toBeNull();

    const missing = await softDeleteTutorAction({ tutorId: "", reason: REASON });
    expect(missing.ok).toBe(false);
    expect(!missing.ok && missing.error).toMatch(/Missing tutor/);

    // The lib's own wording reaches the dialog verbatim, window date and all.
    await softDeleteTutor({ tutorId: "tutor-priya", reason: REASON });
    db.tutors.find((row) => row.id === "tutor-priya")!.deletedAt = new Date(Date.now() - 31 * DAY_MS);
    const lapsed = await restoreTutorAction({
      tutorId: "tutor-priya",
      reason: "Trying a late restore — ticket 4450.",
    });
    expect(lapsed.ok).toBe(false);
    expect(!lapsed.ok && lapsed.error).toMatch(/30-day recovery window.*lapsed on/i);
  });
});

/* -------------------------------------------------------------------------- */
/* The control strip                                                         */
/* -------------------------------------------------------------------------- */

describe("AccountControls", () => {
  const live: ControlProps = {
    tutorId: "tutor-priya",
    userId: "user-priya",
    personLabel: "Priya Sharma",
    status: "active",
    deletedAt: null,
    daysRemaining: null,
    lapsedOn: null,
    activeSessions: 2,
    canEdit: true,
    canManageAccess: true,
  };

  it("offers pause, sign-out, delete and erase on a live record", () => {
    render(createElement(AccountControls, live));

    expect(screen.getByRole("button", { name: "Pause profile" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Force sign-out" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Erase/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
    expect(screen.getByText("2 live sessions")).toBeTruthy();
    cleanup();
  });

  it("swaps Delete for Restore inside the window, showing the days left", () => {
    render(
      createElement(AccountControls, {
        ...live,
        status: "archived",
        deletedAt: "2026-11-01T09:00:00.000Z",
        daysRemaining: 21,
        lapsedOn: "1 December 2026",
      }),
    );

    expect(screen.getByRole("button", { name: "Restore (21d left)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Pause profile/ })).toBeNull();
    expect(screen.getByText(/21 days left to restore, until 1 December 2026/)).toBeTruthy();
    cleanup();
  });

  it("withdraws Restore once the window has lapsed, and says when", () => {
    render(
      createElement(AccountControls, {
        ...live,
        status: "archived",
        deletedAt: "2026-09-01T09:00:00.000Z",
        daysRemaining: -8,
        lapsedOn: "1 October 2026",
      }),
    );

    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
    expect(screen.getByText(/recovery window lapsed on 1 October 2026/)).toBeTruthy();
    cleanup();
  });

  it("shows only what the viewer may do", () => {
    render(
      createElement(AccountControls, { ...live, canEdit: false, canManageAccess: false }),
    );

    expect(screen.getByText("You can see this record but not change it.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
  });

  it("renders Resume rather than Pause on a paused profile", () => {
    render(createElement(AccountControls, { ...live, status: "paused", activeSessions: 0 }));

    expect(screen.getByRole("button", { name: "Resume profile" })).toBeTruthy();
    expect(screen.getByText("no live sessions")).toBeTruthy();
    cleanup();
  });

  /**
   * The whole path in one spec: button, dialog, typed confirmation, server
   * action, library, database, audit row. Everything else here tests one layer.
   */
  it("deletes end to end, and will not confirm until the word is typed", async () => {
    refresh.mockClear();
    render(createElement(AccountControls, live));

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("dialog");
    expect(screen.getByText("Delete Priya Sharma")).toBeTruthy();

    // Scoped to the dialog: the strip behind it has a "Delete" button too.
    const confirmButton = within(dialog).getByRole("button", { name: "Delete" }) as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);

    const reason = dialog.querySelector("textarea")!;
    const typed = dialog.querySelector("input")!;

    // A reason alone is not enough for something destructive.
    fireEvent.change(reason, { target: { value: REASON } });
    expect(confirmButton.disabled).toBe(true);

    // Nor is a near miss on the confirmation word.
    fireEvent.change(typed, { target: { value: "delete" } });
    expect(confirmButton.disabled).toBe(true);

    fireEvent.change(typed, { target: { value: "DELETE" } });
    expect(confirmButton.disabled).toBe(false);
    fireEvent.click(confirmButton);

    await waitFor(() => expect(screen.getByText(/Restorable until/)).toBeTruthy());

    // It really went all the way down.
    expect(tutorRow().deletedAt).toBeInstanceOf(Date);
    expect(userRow().deletedAt).toBeInstanceOf(Date);
    expect(db.tutorReachPages.find((row) => row.id === "reach-1")!.status).toBe("draft");
    expect(auditFor(SOFT_DELETE_ACTION)).toHaveLength(1);
    expect(auditFor(SOFT_DELETE_ACTION)[0]!.metadata).toMatchObject({ reason: REASON });
    // And the server-rendered record above the strip is re-fetched.
    expect(refresh).toHaveBeenCalledTimes(1);
    cleanup();
  });
});

/* -------------------------------------------------------------------------- */
/* Pure helpers                                                              */
/* -------------------------------------------------------------------------- */

describe("window arithmetic", () => {
  it("counts whole days down to zero at the boundary", () => {
    const deletedAt = NOW;
    expect(daysRemaining(deletedAt, NOW)).toBe(RECOVERY_WINDOW_DAYS);
    expect(daysRemaining(deletedAt, new Date(NOW.getTime() + 29 * DAY_MS))).toBe(1);
    expect(daysRemaining(deletedAt, new Date(NOW.getTime() + 30 * DAY_MS))).toBe(0);
    expect(daysRemaining(deletedAt, new Date(NOW.getTime() + 31 * DAY_MS))).toBe(-1);
  });

  it("round-trips a parked slug and leaves a live one alone", () => {
    expect(restorableSlug("priya-sharma")).toBe("priya-sharma");
    expect(restorableSlug("deleted-1762761600000-priya-sharma")).toBe("priya-sharma");
    // A slug that merely contains the marker is not parked.
    expect(restorableSlug("undeleted-tutors-delhi")).toBe("undeleted-tutors-delhi");
  });
});
