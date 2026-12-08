import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The verification desk's decision path.
 *
 * These are the properties that cannot be seen from the screen and that a
 * careless refactor would quietly undo:
 *
 *   1. A status is an allow-list, not a pass-through. The decision arrives from
 *      a browser form; `status: decision` with an unvalidated string writes
 *      anything at all into the column the public site reads.
 *   2. A decided row is never re-decided. Two reviewers on the same queue would
 *      otherwise overwrite each other with no trace of the first decision.
 *   3. `Tutor.verified` is derived, both ways. It rises exactly once, when all
 *      nine requirements are complete — never because one document was
 *      approved — and rejecting the last approved document lowers it, so a
 *      public "verified" badge cannot outlive the evidence for it.
 *   4. The row, the flag and the audit row commit together. A verified tutor
 *      with no record of who verified them is the failure this whole phase is
 *      about.
 *   5. Pending work sorts to the top of the queue.
 */

/* -------------------------------------------------------------------------- */
/* In-memory database                                                         */
/* -------------------------------------------------------------------------- */

type Row = Record<string, unknown> & { id: string };

const db = {
  tutors: [] as Row[],
  verifications: [] as Row[],
  documentViews: [] as Row[],
  auditLogs: [] as Row[],
  /** Tutor ids with a TutorBankAccount row. */
  banks: [] as string[],
};

/** Transaction nesting at the moment a write happened. */
let txDepth = 0;
const writes: Array<{ table: string; op: string; depth: number }> = [];
/** `SELECT … FOR NO KEY UPDATE` row locks, with the nesting they were taken at. */
const locks: Array<{ depth: number }> = [];

/** A tutor row as the facts select returns it: counts, owner, newest documents first. */
function hydrateTutor(tutor: Row): Row {
  return {
    ...tutor,
    owner: tutor.ownerEmail ? { email: tutor.ownerEmail } : null,
    profile: tutor.profile ?? null,
    _count: { subjects: Number(tutor.subjectCount ?? 0), availability: Number(tutor.availabilityCount ?? 0) },
    verifications: db.verifications
      .filter((row) => row.tutorId === tutor.id && ["id-front", "id-back", "degree"].includes(String(row.kind)))
      .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime())
      .map((row) => ({ kind: row.kind, status: row.status, decisionNote: row.decisionNote, createdAt: row.createdAt })),
  };
}

/** The two tutor filters the module uses: by id list, and the sweep's candidate query. */
function tutorMatches(where: Record<string, unknown>, tutor: Row): boolean {
  if (typeof where.id === "string") return tutor.id === where.id && tutorMatches({ ...where, id: undefined }, tutor);
  const id = where.id as { in?: string[]; gt?: string } | undefined;
  if (id?.in && !id.in.includes(tutor.id)) return false;
  if (id?.gt && !(tutor.id > id.gt)) return false;
  if ("verified" in where && tutor.verified !== where.verified) return false;
  if ("deletedAt" in where && (tutor.deletedAt ?? null) !== null) return false;
  if ("status" in where && typeof where.status === "string" && tutor.status !== where.status) return false;
  if (Array.isArray(where.AND)) {
    return (where.AND as Array<{ verifications: { some: { kind: string; status: string } } }>).every(({ verifications }) =>
      db.verifications.some(
        (row) => row.tutorId === tutor.id && row.kind === verifications.some.kind && row.status === verifications.some.status,
      ),
    );
  }
  return true;
}
/** Set to make the Phase 3 tables read as unmigrated. */
let verificationTableMissing = false;
let sequence = 0;

function missingTable(): Error {
  const error = new Error('The table "ibgram_app.TutorVerification" does not exist') as Error & { code: string };
  error.code = "P2021";
  return error;
}

function matchValue(expected: unknown, actual: unknown): boolean {
  if (expected === null) return actual === null || actual === undefined;
  if (expected instanceof Date) return actual instanceof Date && actual.getTime() === expected.getTime();
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    return Object.entries(expected as Record<string, unknown>).every(([op, operand]) => {
      if (op === "in") return Array.isArray(operand) && operand.includes(actual);
      if (op === "not") return !matchValue(operand, actual);
      throw new Error(`stub: unsupported operator "${op}"`);
    });
  }
  return actual === expected;
}

function matches(where: Record<string, unknown> | undefined, row: Row): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, value]) => {
    // `tutor: { deletedAt: null }` — the relation filter the queue leans on to
    // keep a deleted tutor's documents out of the work list.
    if (key === "tutor") {
      const tutor = db.tutors.find((candidate) => candidate.id === row.tutorId);
      return tutor ? matches(value as Record<string, unknown>, tutor) : false;
    }
    return matchValue(value, row[key]);
  });
}

/** Rows as the module sees them: the tutor relation and the view count attached. */
function hydrate(row: Row): Row {
  const tutor = db.tutors.find((candidate) => candidate.id === row.tutorId);
  return {
    ...row,
    tutor: tutor ? { ...tutor, owner: tutor.ownerEmail ? { email: tutor.ownerEmail } : null } : null,
    _count: { views: db.documentViews.filter((view) => view.verificationId === row.id).length },
  };
}

vi.mock("@/lib/db", () => {
  const guard = <T>(work: () => T): T => {
    if (verificationTableMissing) throw missingTable();
    return work();
  };

  const verification = {
    findMany: async (args?: { where?: Record<string, unknown>; orderBy?: Record<string, string> }) =>
      guard(() => {
        const rows = db.verifications.filter((row) => matches(args?.where, row));
        // Only `createdAt: desc` is ever asked for; honoured so the module's own
        // pending-first sort is genuinely doing the reordering under test.
        if (args?.orderBy?.createdAt === "desc") {
          rows.sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime());
        }
        return rows.map(hydrate);
      }),
    findUnique: async (args: { where: Record<string, unknown> }) =>
      guard(() => {
        const row = db.verifications.find((candidate) => matches(args.where, candidate));
        return row ? hydrate(row) : null;
      }),
    count: async (args?: { where?: Record<string, unknown> }) =>
      guard(() => db.verifications.filter((row) => matches(args?.where, row)).length),
    groupBy: async (args: { where?: Record<string, unknown> }) =>
      guard(() => {
        const tally = new Map<string, number>();
        for (const row of db.verifications.filter((candidate) => matches(args?.where, candidate))) {
          tally.set(String(row.status), (tally.get(String(row.status)) ?? 0) + 1);
        }
        return [...tally].map(([status, count]) => ({ status, _count: { _all: count } }));
      }),
    update: async (args: { where: { id: string }; data: Record<string, unknown> }) =>
      guard(() => {
        writes.push({ table: "TutorVerification", op: "update", depth: txDepth });
        const row = db.verifications.find((candidate) => candidate.id === args.where.id);
        if (!row) throw new Error("stub: no such verification");
        Object.assign(row, args.data);
        return { ...row };
      }),
  };

  const delegates = {
    user: {
      findFirst: async () => ({
        id: "user-1",
        username: "asha",
        email: "asha@ibgram.com",
        staffMember: { id: "staff-1", level: "owner", status: "active", grants: [], scopes: [] },
      }),
    },
    tutor: {
      update: async (args: { where: { id: string }; data: Record<string, unknown> }) => {
        writes.push({ table: "Tutor", op: "update", depth: txDepth });
        const row = db.tutors.find((candidate) => candidate.id === args.where.id);
        if (!row) throw new Error("stub: no such tutor");
        Object.assign(row, args.data);
        return { ...row };
      },
      updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        writes.push({ table: "Tutor", op: "updateMany", depth: txDepth });
        const targets = db.tutors.filter((tutor) => tutorMatches(args.where, tutor));
        for (const tutor of targets) Object.assign(tutor, args.data);
        return { count: targets.length };
      },
      findMany: async (args: { where: Record<string, unknown> }) =>
        db.tutors
          .filter((tutor) => tutorMatches(args.where, tutor))
          .sort((a, b) => a.id.localeCompare(b.id))
          .map(hydrateTutor),
    },
    tutorBankAccount: {
      findMany: async (args: { where: { tutorId: { in: string[] } } }) =>
        db.banks.filter((tutorId) => args.where.tutorId.in.includes(tutorId)).map((tutorId) => ({ tutorId })),
    },
    // Two callers: `tableReady` reads `ok` from the first row, the row lock reads nothing.
    $queryRaw: async () => {
      if (txDepth > 0) locks.push({ depth: txDepth });
      return [{ ok: true }];
    },
    tutorVerification: verification,
    auditLog: {
      create: async (args: { data: Record<string, unknown> }) => {
        writes.push({ table: "AuditLog", op: "create", depth: txDepth });
        sequence += 1;
        const row = { id: `audit-${sequence}`, createdAt: new Date(2026, 0, 1, 0, 0, sequence), ...args.data };
        db.auditLogs.push(row as Row);
        return { ...row };
      },
      findFirst: async (args: { where: Record<string, unknown> }) =>
        db.auditLogs.find((row) => matches(args.where, row)) ?? null,
      findMany: async (args?: { where?: Record<string, unknown> }) => {
        const rows = db.auditLogs.filter((row) => matches(args?.where, row));
        // `orderBy: { createdAt: "desc" }` — the module takes the first row per
        // entity as the latest decision, so the direction is load-bearing.
        return [...rows]
          .reverse()
          .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime())
          .map((row) => ({ ...row }));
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

const NOT_FOUND_DIGEST = "NEXT_HTTP_ERROR_FALLBACK;404";
vi.mock("next/navigation", () => ({
  notFound: () => {
    const error = new Error(NOT_FOUND_DIGEST) as Error & { digest: string };
    error.digest = NOT_FOUND_DIGEST;
    throw error;
  },
}));

// Cache purging is not what these specs are about, and the real helper walks
// the whole city/area dataset to build its path list.
vi.mock("@/lib/cache/affected-paths", () => ({
  getAffectedPathsForTutor: () => ({ paths: [], tags: [] }),
}));
const applied = vi.fn((targets: unknown) => targets);
vi.mock("@/lib/cache/revalidation", () => ({
  applyRevalidationTargets: (targets: unknown) => applied(targets),
}));

const notify = vi.hoisted(() => ({ notifyUsers: vi.fn(async () => ({ created: 1, duplicates: 0, error: null })) }));
vi.mock("@/lib/notify/user", () => notify);

const mail = vi.hoisted(() => ({
  sendGuardedEmail: vi.fn<(input: { eventType: string; to: string; subject: string; text: string }) => Promise<unknown>>(
    async () => ({ ok: true, messageId: "out-1", status: "sent" }),
  ),
}));
vi.mock("@/lib/notifications/send", () => mail);
vi.mock("@/lib/mail", () => ({ emailLayout: (heading: string, body: string) => `<h1>${heading}</h1>${body}` }));

const quality = vi.hoisted(() => ({ recomputeQuality: vi.fn<(tutorId: string) => Promise<null>>(async () => null) }));
vi.mock("../quality", () => quality);

/** The completeness threshold every publish path shares; complete unless a test says otherwise. */
const READY = { canPublish: true, summary: "Your profile is 100% complete and ready for families to see." };
const gate = vi.hoisted(() => ({
  storedProfileVerdict: vi.fn<(db: unknown, tutorId: string) => Promise<{ canPublish: boolean; summary: string } | null>>(),
}));
vi.mock("@/lib/tutor/publish-gate", () => gate);

import { AccessDeniedError } from "../access";
import {
  DECISIONS,
  MIN_DECISION_REASON,
  QUEUE_LIMIT,
  STRENGTH_TAGS,
  VerificationError,
  compareQueueRows,
  decide,
  documentHref,
  isDecision,
  isVerificationStatus,
  kindLabel,
  loadDossier,
  loadQueue,
  parseDegreeCheck,
  parseStatusFilter,
  parseStrengthTags,
  previewKind,
  statusLabel,
  sweepVerificationFlips,
} from "../verification";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const REASON = "ID matches the profile name and the photo is legible.";

function seedTutor(overrides: Partial<Row> = {}): Row {
  const tutor: Row = {
    id: "tutor-1",
    slug: "priya-shah",
    displayName: "Priya Shah",
    status: "draft",
    approved: false,
    verified: false,
    deletedAt: null,
    email: null,
    ...overrides,
  };
  db.tutors.push(tutor);
  return tutor;
}

/**
 * A tutor who has done everything a tutor can do: photo, a real introduction,
 * qualification details, subjects, availability and bank details. What is
 * left is the reviewer's part.
 */
function seedReadyTutor(overrides: Partial<Row> = {}): Row {
  db.banks.push(String(overrides.id ?? "tutor-1"));
  return seedTutor({
    userId: "tutor-user-1",
    ownerEmail: "priya@example.com",
    avatarUrl: "/avatars/priya.png",
    bio: "I have taught IB Physics HL for nine years, and most of my students now come to me through word of mouth from earlier ones.",
    profile: { metadata: { qualifications: [{ title: "MSc Physics, University of Delhi" }] } },
    subjectCount: 2,
    availabilityCount: 4,
    ...overrides,
  });
}

/** ID front and back approved, the degree waiting: the next approval completes the documents. */
function seedDocumentsAllButDegree(tutorId = "tutor-1"): Row {
  seedVerification({ tutorId, kind: "id-front", status: "approved" });
  seedVerification({ tutorId, kind: "id-back", status: "approved" });
  return seedVerification({ tutorId, kind: "degree" });
}

const notified = (kind: string) =>
  notify.notifyUsers.mock.calls.filter((call) => (call as unknown as [{ kind: string }])[0].kind === kind);

function seedVerification(overrides: Partial<Row> = {}): Row {
  sequence += 1;
  const row: Row = {
    id: `ver-${sequence}`,
    tutorId: "tutor-1",
    kind: "id-front",
    storageKey: `tutor-verifications/tutor-1/id-front-${sequence}.png`,
    filename: "aadhaar-front.png",
    mimeType: "image/png",
    sizeBytes: 182_144,
    status: "pending",
    decisionNote: null,
    decidedById: null,
    decidedAt: null,
    createdAt: new Date(2026, 9, sequence),
    updatedAt: new Date(2026, 9, sequence),
    ...overrides,
  };
  db.verifications.push(row);
  return row;
}

beforeEach(() => {
  db.tutors.length = 0;
  db.verifications.length = 0;
  db.documentViews.length = 0;
  db.auditLogs.length = 0;
  db.banks.length = 0;
  writes.length = 0;
  locks.length = 0;
  verificationTableMissing = false;
  sequence = 0;
  applied.mockClear();
  notify.notifyUsers.mockClear();
  mail.sendGuardedEmail.mockClear();
  quality.recomputeQuality.mockClear();
  gate.storedProfileVerdict.mockReset();
  gate.storedProfileVerdict.mockResolvedValue(READY);
});

/* -------------------------------------------------------------------------- */
/* Allow-lists                                                               */
/* -------------------------------------------------------------------------- */

describe("a status is an allow-list, never a pass-through", () => {
  it("accepts only the three decisions", () => {
    expect(DECISIONS).toEqual(["approved", "rejected", "more-needed"]);
    for (const decision of DECISIONS) expect(isDecision(decision)).toBe(true);
    // "pending" is where a row starts. Moving a row back to it would erase a
    // decision without recording that it had been made.
    expect(isDecision("pending")).toBe(false);
    expect(isDecision("verified!!")).toBe(false);
    expect(isDecision("")).toBe(false);
    expect(isDecision(null)).toBe(false);
    expect(isDecision("__proto__")).toBe(false);
    expect(isDecision("toString")).toBe(false);
  });

  it("refuses a decision the allow-list does not name, before touching the row", async () => {
    seedTutor();
    const row = seedVerification();

    await expect(
      decide({ verificationId: row.id, decision: "approved-ish", reason: REASON }),
    ).rejects.toBeInstanceOf(VerificationError);

    // This is the whole point: an unvalidated string reached
    // `status: decision` and would have been written to the column the public
    // site reads.
    expect(db.verifications[0]!.status).toBe("pending");
    expect(writes).toEqual([]);
  });

  it("refuses a decision whose name is an Object.prototype member", async () => {
    seedTutor();
    const row = seedVerification();
    for (const poison of ["__proto__", "constructor", "hasOwnProperty"]) {
      await expect(
        decide({ verificationId: row.id, decision: poison, reason: REASON }),
      ).rejects.toBeInstanceOf(VerificationError);
    }
    expect(db.verifications[0]!.status).toBe("pending");
  });

  it("recognises only the four stored statuses", () => {
    for (const status of ["pending", "approved", "rejected", "more-needed"]) {
      expect(isVerificationStatus(status)).toBe(true);
    }
    expect(isVerificationStatus("archived")).toBe(false);
    expect(parseStatusFilter("pending")).toBe("pending");
    // `?status=` arrives from the URL; anything unknown means "the whole queue",
    // never an empty one.
    expect(parseStatusFilter("passwordHash")).toBeNull();
    expect(parseStatusFilter(["pending"])).toBeNull();
    expect(parseStatusFilter(undefined)).toBeNull();
    // The desk uses `?status=all` as the explicit "no filter" marker, so it has
    // to stay OUTSIDE the stored-status allow-list. Adding "all" to
    // VERIFICATION_STATUSES would make the history view filter on a status no
    // row ever has, and silently show an empty table.
    expect(parseStatusFilter("all")).toBeNull();
    expect(isVerificationStatus("all")).toBe(false);
  });

  it("labels an unknown status as itself rather than as Object.prototype", () => {
    expect(statusLabel("pending")).toBe("Waiting");
    expect(kindLabel("id-front")).toBe("ID — front");
    // A plain `LABELS[key]` read hands back a function for these.
    expect(statusLabel("__proto__")).toBe("__proto__");
    expect(kindLabel("constructor")).toBe("constructor");
  });
});

describe("strength tags and the degree check", () => {
  it("keeps only known tags, deduplicated and in vocabulary order", () => {
    expect(parseStrengthTags(["photo-legible", "name-matches", "photo-legible"])).toEqual([
      "name-matches",
      "photo-legible",
    ]);
    // A tag posted by an older build of the desk is dropped, not refused: the
    // reviewer has already made the decision and must not lose it.
    expect(parseStrengthTags(["looks-fine", 7, null, "unexpired"])).toEqual(["unexpired"]);
    expect(parseStrengthTags([])).toEqual([]);
  });

  it("treats an unrecognised degree check as not recorded", () => {
    expect(parseDegreeCheck("register-verified")).toBe("register-verified");
    expect(parseDegreeCheck("probably-fine")).toBeNull();
    expect(parseDegreeCheck("__proto__")).toBeNull();
    expect(parseDegreeCheck(undefined)).toBeNull();
  });

  it("offers a closed vocabulary, not free text", () => {
    expect(STRENGTH_TAGS.length).toBeGreaterThan(4);
    for (const tag of STRENGTH_TAGS) {
      expect(tag.value).toMatch(/^[a-z-]+$/);
      expect(tag.label.length).toBeGreaterThan(3);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* The decision                                                               */
/* -------------------------------------------------------------------------- */

describe("approve", () => {
  // Changed on purpose (T1 / audit item 114): this used to assert that ONE
  // approved document flips `verified`. That was the bug — one approved degree
  // opened the request feed and the public badge with no ID ever checked.
  it("records the decision, and one approved document does NOT verify the tutor", async () => {
    seedTutor();
    const row = seedVerification();

    const outcome = await decide(
      {
        verificationId: row.id,
        decision: "approved",
        reason: REASON,
        strengthTags: ["name-matches", "photo-legible"],
        degreeCheck: "not-applicable",
      },
      new Date(2026, 10, 10, 9, 30),
    );

    const stored = db.verifications[0]!;
    expect(stored.status).toBe("approved");
    expect(stored.decidedAt).toEqual(new Date(2026, 10, 10, 9, 30));
    expect(stored.decidedById).toBe("staff-1");
    // The note is what the tutor is shown, so it must be the written reason and
    // not a canned string.
    expect(stored.decisionNote).toBe(REASON);

    expect(db.tutors[0]!.verified).toBe(false);
    expect(db.tutors[0]!.approved).toBe(false);
    expect(outcome).toMatchObject({
      verificationId: row.id,
      tutorId: "tutor-1",
      status: "approved",
      tutorVerified: false,
      published: false,
    });
    // The reviewer is told what is still missing instead of guessing.
    expect(outcome.outstanding).toContain("Photo ID, back");
    expect(outcome.outstanding).toContain("Degree certificate");
  });

  it("verifies on the approval that completes all nine, publishes the draft, and says so", async () => {
    seedReadyTutor();
    const degree = seedDocumentsAllButDegree();

    const outcome = await decide({ verificationId: degree.id, decision: "approved", reason: REASON });

    expect(outcome).toMatchObject({ tutorVerified: true, published: true, outstanding: [] });
    expect(db.tutors[0]).toMatchObject({ verified: true, approved: true, status: "active" });
    expect(notified("tutor.verified")).toHaveLength(1);
    expect(mail.sendGuardedEmail).toHaveBeenCalledTimes(1);
    const email = mail.sendGuardedEmail.mock.calls[0]![0];
    expect(email).toMatchObject({ eventType: "document.verified", to: "priya@example.com", subject: "Degree certificate approved" });
    expect(email.text).toContain("now live on IB Gram");
    expect(email.text).toContain("completes your verification");
  });

  it("writes the row, the publish, the flag and the audit row in one transaction, under the tutor's row lock", async () => {
    seedReadyTutor();
    const degree = seedDocumentsAllButDegree();

    await decide({ verificationId: degree.id, decision: "approved", reason: REASON });

    expect(writes.map((write) => write.table)).toEqual(["TutorVerification", "Tutor", "Tutor", "AuditLog"]);
    // Depth 1 on every one of them: a committed approval with no record of who
    // approved it is the exact failure this phase exists to remove.
    expect(writes.every((write) => write.depth === 1)).toBe(true);
    // Taken inside the transaction, so two reviewers finishing the set at the
    // same moment cannot both read the other's row as still pending.
    expect(locks).toEqual([{ depth: 1 }]);
  });

  it("flips exactly once: a later approval for a verified tutor writes no flag and sends no second welcome", async () => {
    seedReadyTutor();
    const degree = seedDocumentsAllButDegree();
    await decide({ verificationId: degree.id, decision: "approved", reason: REASON });
    writes.length = 0;

    const second = seedVerification({ kind: "degree" });
    const outcome = await decide({ verificationId: second.id, decision: "approved", reason: REASON });

    expect(outcome.tutorVerified).toBe(true);
    expect(writes.map((write) => write.table)).toEqual(["TutorVerification", "AuditLog"]);
    expect(notified("tutor.verified")).toHaveLength(1);
  });

  it("publishes but does not verify while the tutor's own part is unfinished", async () => {
    seedReadyTutor();
    db.banks.length = 0;
    const degree = seedDocumentsAllButDegree();

    const outcome = await decide({ verificationId: degree.id, decision: "approved", reason: REASON });

    expect(outcome).toMatchObject({ published: true, tutorVerified: false, outstanding: ["Bank details"] });
    expect(db.tutors[0]).toMatchObject({ approved: true, status: "active", verified: false });
    expect(notified("tutor.verified")).toHaveLength(0);
    expect(mail.sendGuardedEmail.mock.calls[0]![0].text).toContain("Still to do before you are verified: Bank details.");
  });

  it("approves a paused tutor's profile but leaves it paused, and never touches an archived one", async () => {
    seedReadyTutor({ status: "paused" });
    const degree = seedDocumentsAllButDegree();
    const paused = await decide({ verificationId: degree.id, decision: "approved", reason: REASON });
    expect(paused.published).toBe(false);
    expect(db.tutors[0]).toMatchObject({ status: "paused", approved: true });

    db.tutors.length = 0;
    db.verifications.length = 0;
    seedReadyTutor({ status: "archived" });
    const archivedDegree = seedDocumentsAllButDegree();
    const archived = await decide({ verificationId: archivedDegree.id, decision: "approved", reason: REASON });
    expect(archived.published).toBe(false);
    expect(db.tutors[0]).toMatchObject({ status: "archived", approved: false, verified: false });
  });

  it("leaves an approved profile that was moved to draft where it is", async () => {
    seedReadyTutor({ status: "draft", approved: true });
    const degree = seedDocumentsAllButDegree();

    const outcome = await decide({ verificationId: degree.id, decision: "approved", reason: REASON });

    expect(outcome).toMatchObject({ published: false, heldInDraft: true });
    expect(db.tutors[0]).toMatchObject({ status: "draft", approved: true });
  });

  it("does not republish a tutor the team unpublished, though the row looks never published", async () => {
    seedReadyTutor({ status: "draft", approved: false });
    db.auditLogs.push({ id: "unpublish", entityType: "Tutor", entityId: "tutor-1", action: "tutor.status", createdAt: new Date(2026, 0, 1) });
    const degree = seedDocumentsAllButDegree();

    const outcome = await decide({ verificationId: degree.id, decision: "approved", reason: REASON });

    expect(outcome).toMatchObject({ published: false, heldInDraft: true });
    expect(db.tutors[0]).toMatchObject({ status: "draft", approved: false });
  });

  it("does not publish a profile with no subjects to list", async () => {
    seedReadyTutor({ subjectCount: 0 });
    const degree = seedDocumentsAllButDegree();

    const outcome = await decide({ verificationId: degree.id, decision: "approved", reason: REASON });

    expect(outcome.published).toBe(false);
    expect(db.tutors[0]).toMatchObject({ status: "draft", approved: false });
  });

  it("does not publish a profile below the completeness threshold, and says why", async () => {
    seedReadyTutor();
    const degree = seedDocumentsAllButDegree();
    const short = "62% complete. You cannot publish until you add your rate.";
    gate.storedProfileVerdict.mockResolvedValue({ canPublish: false, summary: short });

    const outcome = await decide({ verificationId: degree.id, decision: "approved", reason: REASON });

    // The same threshold the console's Publish and the tutor's "Go live again" enforce.
    expect(gate.storedProfileVerdict).toHaveBeenCalledWith(expect.anything(), "tutor-1");
    expect(outcome).toMatchObject({ published: false, notPublished: short, tutorVerified: false });
    expect(db.tutors[0]).toMatchObject({ status: "draft", approved: false, verified: false });
    expect(db.verifications.find((row) => row.id === degree.id)!.status).toBe("approved");
  });

  it("refreshes the quality band after the commit, and a failure there does not undo the decision", async () => {
    seedTutor();
    const row = seedVerification();
    quality.recomputeQuality.mockRejectedValueOnce(new Error("quality inputs unavailable"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(decide({ verificationId: row.id, decision: "approved", reason: REASON })).resolves.toMatchObject({
      status: "approved",
    });
    expect(quality.recomputeQuality).toHaveBeenCalledWith("tutor-1");
    expect(db.verifications[0]!.status).toBe("approved");
    logged.mockRestore();
  });

  it("puts the reason, the tags and the degree check on the audit row", async () => {
    seedTutor();
    const row = seedVerification({ kind: "degree" });

    await decide({
      verificationId: row.id,
      decision: "approved",
      reason: "Verified against the Delhi University public register today.",
      strengthTags: ["institution-named", "award-date-visible"],
      degreeCheck: "register-verified",
    });

    const entry = db.auditLogs[0]!;
    expect(entry.action).toBe("tutor.verification.approved");
    expect(entry.entityType).toBe("TutorVerification");
    expect(entry.entityId).toBe(row.id);
    const metadata = entry.metadata as Record<string, unknown>;
    expect(metadata.reason).toBe("Verified against the Delhi University public register today.");
    expect(metadata.strengthTags).toEqual(["institution-named", "award-date-visible"]);
    expect(metadata.degreeCheck).toBe("register-verified");
    expect(metadata.actorUsername).toBe("asha");
    // The diff is what a reviewer reads six months later. One degree on its
    // own moves only the document (changed on purpose, item 114): the badge
    // is not in the diff because it did not move.
    expect(entry.beforeJson).toMatchObject({ status: "pending" });
    expect(entry.afterJson).toMatchObject({ status: "approved" });
    expect(entry.afterJson).not.toHaveProperty("tutorVerified");
  });

  it("records the badge, the approval and the status on the audit row when the decision moves them", async () => {
    seedReadyTutor();
    const degree = seedDocumentsAllButDegree();

    await decide({ verificationId: degree.id, decision: "approved", reason: REASON });

    const entry = db.auditLogs[0]!;
    expect(entry.beforeJson).toMatchObject({ tutorVerified: false, tutorApproved: false, tutorStatus: "draft" });
    expect(entry.afterJson).toMatchObject({ tutorVerified: true, tutorApproved: true, tutorStatus: "active" });
  });

  it("leaves the verified flag alone when another document already carried it", async () => {
    seedTutor({ verified: true });
    seedVerification({ status: "approved" });
    const second = seedVerification({ kind: "degree" });

    await decide({ verificationId: second.id, decision: "approved", reason: REASON });

    expect(db.tutors[0]!.verified).toBe(true);
    // No pointless Tutor write, and so no pointless cache purge of every page
    // the tutor appears on.
    expect(writes.map((write) => write.table)).toEqual(["TutorVerification", "AuditLog"]);
    expect(applied).not.toHaveBeenCalled();
  });

  it("purges the public pages only when the badge or the listing actually moved", async () => {
    seedTutor({ id: "tutor-2", slug: "lone-degree" });
    const lone = seedVerification({ tutorId: "tutor-2", kind: "degree" });
    await decide({ verificationId: lone.id, decision: "approved", reason: REASON });
    expect(applied).not.toHaveBeenCalled();

    seedReadyTutor();
    const degree = seedDocumentsAllButDegree();
    await decide({ verificationId: degree.id, decision: "approved", reason: REASON });
    expect(applied).toHaveBeenCalledTimes(1);
  });
});

describe("reject and request-more need a written reason", () => {
  it("refuses a reject with no reason at all", async () => {
    seedTutor();
    const row = seedVerification();

    await expect(
      decide({ verificationId: row.id, decision: "rejected", reason: "" }),
    ).rejects.toBeInstanceOf(AccessDeniedError);

    expect(db.verifications[0]!.status).toBe("pending");
    expect(db.auditLogs).toHaveLength(0);
    expect(writes).toEqual([]);
  });

  it("refuses a reason that is a word rather than a sentence", async () => {
    seedTutor();
    const row = seedVerification();

    expect(MIN_DECISION_REASON).toBe(8);
    for (const reason of ["blurry", "   ", "bad     "]) {
      await expect(
        decide({ verificationId: row.id, decision: "rejected", reason }),
      ).rejects.toBeInstanceOf(AccessDeniedError);
    }
    expect(db.verifications[0]!.status).toBe("pending");
  });

  it("refuses an approve with no reason too, because it sets a public badge", async () => {
    seedTutor();
    const row = seedVerification();

    await expect(
      decide({ verificationId: row.id, decision: "approved", reason: "ok" }),
    ).rejects.toBeInstanceOf(AccessDeniedError);

    expect(db.tutors[0]!.verified).toBe(false);
  });

  it("stores the reason as the note the tutor is shown", async () => {
    seedTutor();
    const row = seedVerification();
    const note = "The back of the card is cut off — re-upload with all four corners visible.";

    await decide({ verificationId: row.id, decision: "more-needed", reason: note });

    expect(db.verifications[0]!.status).toBe("more-needed");
    expect(db.verifications[0]!.decisionNote).toBe(note);
    expect(db.verifications[0]!.decidedById).toBe("staff-1");
    expect(db.verifications[0]!.decidedAt).toBeInstanceOf(Date);
  });
});

describe("the tutor is told", () => {
  it("sends the reviewer's reason to the tutor's account on a rejection", async () => {
    seedTutor({ userId: "tutor-user-1" });
    const row = seedVerification();
    const note = "The back of the card is cut off — re-upload with all four corners visible.";
    // A notify failure is reported in the result, never thrown: the decision stands.
    notify.notifyUsers.mockResolvedValueOnce({ created: 0, duplicates: 0, error: "down" });

    await decide({ verificationId: row.id, decision: "rejected", reason: note });

    expect(db.verifications[0]!.status).toBe("rejected");
    expect(notify.notifyUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "document.rejected", body: note, subjectId: row.id }),
      ["tutor-user-1"],
    );
  });

  it("emails the reviewer's note to the login's address, falling back to the profile's", async () => {
    seedTutor({ userId: "tutor-user-1", ownerEmail: "login@example.com", email: "profile@example.com" });
    const row = seedVerification({ kind: "id-back" });
    const note = "The back of the card is cut off — re-upload with all four corners visible.";

    await decide({ verificationId: row.id, decision: "more-needed", reason: note });

    const sent = mail.sendGuardedEmail.mock.calls[0]![0];
    expect(sent).toMatchObject({
      eventType: "document.rejected",
      to: "login@example.com",
      subject: "Photo ID, back: more information needed",
    });
    expect(sent.text).toContain(`Their note: ${note}`);

    db.tutors[0]!.ownerEmail = undefined;
    const again = seedVerification({ kind: "id-back" });
    await decide({ verificationId: again.id, decision: "rejected", reason: note });
    expect(mail.sendGuardedEmail.mock.calls[1]![0]).toMatchObject({ to: "profile@example.com", subject: "Photo ID, back was not accepted" });
  });

  it("sends no email when the tutor has no address at all, and the decision still stands", async () => {
    seedTutor();
    const row = seedVerification();

    await decide({ verificationId: row.id, decision: "rejected", reason: "The photo on the card is not legible." });

    expect(mail.sendGuardedEmail).not.toHaveBeenCalled();
    expect(db.verifications[0]!.status).toBe("rejected");
  });
});

describe("the verification sweep: completions that happen outside a decision", () => {
  /** Documents all approved earlier; the tutor finished their own part since. */
  function seedApprovedDocuments(tutorId = "tutor-1") {
    for (const kind of ["id-front", "id-back", "degree"]) seedVerification({ tutorId, kind, status: "approved" });
  }

  it("flips a tutor who finished their checklist after the documents were approved, exactly once", async () => {
    seedReadyTutor({ approved: true, status: "active" });
    seedApprovedDocuments();

    const first = await sweepVerificationFlips(new Date(2026, 11, 8));
    expect(first).toMatchObject({ checked: 1, verified: ["tutor-1"], failed: [] });
    expect(db.tutors[0]!.verified).toBe(true);

    const entry = db.auditLogs[0]!;
    // Not "tutor.verified", which /api/tutor/visibility counts as a staff status change.
    expect(entry).toMatchObject({ action: "tutor.verification.completed", entityType: "Tutor", entityId: "tutor-1", actorId: null });
    expect(entry.metadata).toMatchObject({ actorUsername: "verification-sweep", source: "verification-sweep" });
    expect(notified("tutor.verified")).toHaveLength(1);
    expect(mail.sendGuardedEmail.mock.calls[0]![0]).toMatchObject({ subject: "You are verified on IB Gram", to: "priya@example.com" });
    expect(applied).toHaveBeenCalledTimes(1);

    const second = await sweepVerificationFlips(new Date(2026, 11, 8, 0, 5));
    expect(second).toEqual({ checked: 0, verified: [], failed: [] });
    expect(db.auditLogs).toHaveLength(1);
    expect(mail.sendGuardedEmail).toHaveBeenCalledTimes(1);
  });

  it("leaves an unfinished tutor alone and writes no audit row for nothing", async () => {
    seedReadyTutor({ approved: true, status: "active", availabilityCount: 0 });
    seedApprovedDocuments();

    const result = await sweepVerificationFlips(new Date(2026, 11, 8));

    expect(result).toEqual({ checked: 1, verified: [], failed: [] });
    expect(db.tutors[0]!.verified).toBe(false);
    expect(db.auditLogs).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("never publishes: an unpublished tutor stays unpublished and so stays unverified", async () => {
    // Qualification details count once the profile is approved, so a tutor
    // somebody unpublished is not complete, and the sweep does not change that.
    seedReadyTutor({ approved: false, status: "draft" });
    seedApprovedDocuments();

    const result = await sweepVerificationFlips(new Date(2026, 11, 8));

    expect(result.verified).toEqual([]);
    expect(db.tutors[0]).toMatchObject({ status: "draft", approved: false, verified: false });
  });

  it("does not look at a tutor whose newest document is waiting on a reviewer", async () => {
    seedReadyTutor({ approved: true, status: "active" });
    seedApprovedDocuments();
    seedVerification({ kind: "degree" });

    const result = await sweepVerificationFlips(new Date(2026, 11, 8));

    expect(result.verified).toEqual([]);
    expect(db.tutors[0]!.verified).toBe(false);
  });

  it("reports an unmigrated verification table as nothing to do", async () => {
    // The candidate query names the verification relation, so an unmigrated
    // table fails it with P2021.
    const { prisma } = await import("@/lib/db");
    const spy = vi.spyOn(prisma.tutor, "findMany").mockRejectedValueOnce(missingTable());

    await expect(sweepVerificationFlips(new Date(2026, 11, 8))).resolves.toEqual({ checked: 0, verified: [], failed: [] });
    spy.mockRestore();
  });
});

describe("a decided row is never re-decided", () => {
  it.each(["approved", "rejected", "more-needed"])("refuses a second decision on a %s row", async (status) => {
    seedTutor();
    const row = seedVerification({
      status,
      decisionNote: "already handled",
      decidedById: "staff-9",
      decidedAt: new Date(2026, 9, 20),
    });

    await expect(
      decide({ verificationId: row.id, decision: "approved", reason: REASON }),
    ).rejects.toThrow(/already marked/i);

    const stored = db.verifications[0]!;
    expect(stored.status).toBe(status);
    expect(stored.decidedById).toBe("staff-9");
    expect(stored.decisionNote).toBe("already handled");
    expect(writes).toEqual([]);
  });

  it("names the date the first decision was made", async () => {
    seedTutor();
    const row = seedVerification({ status: "rejected", decidedAt: new Date(Date.UTC(2026, 9, 20)) });

    await expect(
      decide({ verificationId: row.id, decision: "approved", reason: REASON }),
    ).rejects.toThrow(/2026-10-20/);
  });

  it("refuses a decision on a document that is no longer on file", async () => {
    seedTutor();
    await expect(
      decide({ verificationId: "ver-does-not-exist", decision: "approved", reason: REASON }),
    ).rejects.toThrow(/no longer on file/i);
  });

  it("refuses a decision on a deleted tutor's document", async () => {
    seedTutor({ deletedAt: new Date(2026, 9, 1) });
    const row = seedVerification();

    await expect(
      decide({ verificationId: row.id, decision: "approved", reason: REASON }),
    ).rejects.toThrow(/is deleted/i);

    expect(db.tutors[0]!.verified).toBe(false);
    expect(writes).toEqual([]);
  });
});

describe("Tutor.verified is derived, so it falls back down", () => {
  it("clears the badge when the last approved document is rejected", async () => {
    seedTutor({ verified: true });
    const only = seedVerification({ status: "approved" });
    // The row has to be pending to be decidable, which is how a real
    // re-review arrives: the tutor uploads again after a challenge.
    only.status = "pending";
    db.tutors[0]!.verified = true;

    const outcome = await decide({
      verificationId: only.id,
      decision: "rejected",
      reason: "The number on the card does not match the one the tutor gave us.",
    });

    expect(outcome.tutorVerified).toBe(false);
    expect(db.tutors[0]!.verified).toBe(false);
    expect(writes.map((write) => write.table)).toEqual(["TutorVerification", "Tutor", "AuditLog"]);
  });

  it("keeps the badge when a second document is rejected but one is still approved", async () => {
    seedTutor({ verified: true });
    seedVerification({ status: "approved" });
    const second = seedVerification({ kind: "address" });

    const outcome = await decide({
      verificationId: second.id,
      decision: "rejected",
      reason: "The utility bill is more than three months old.",
    });

    expect(outcome.tutorVerified).toBe(true);
    expect(db.tutors[0]!.verified).toBe(true);
  });
});

describe("an unmigrated database", () => {
  it("refuses a decision in plain words instead of 500ing", async () => {
    seedTutor();
    const row = seedVerification();
    verificationTableMissing = true;

    await expect(
      decide({ verificationId: row.id, decision: "approved", reason: REASON }),
    ).rejects.toThrow(/not been migrated/i);
  });

  it("reports an empty, unmigrated queue rather than an empty one", async () => {
    verificationTableMissing = true;
    const queue = await loadQueue();
    expect(queue.migrated).toBe(false);
    expect(queue.rows).toEqual([]);
    expect(queue.total).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* The queue                                                                  */
/* -------------------------------------------------------------------------- */

describe("the queue puts pending work first", () => {
  it("orders by status band, then newest first inside a band", () => {
    const rows = [
      { status: "approved", createdAt: "2026-10-09T00:00:00.000Z" },
      { status: "pending", createdAt: "2026-10-01T00:00:00.000Z" },
      { status: "rejected", createdAt: "2026-10-08T00:00:00.000Z" },
      { status: "pending", createdAt: "2026-10-07T00:00:00.000Z" },
      { status: "more-needed", createdAt: "2026-10-02T00:00:00.000Z" },
    ];
    expect([...rows].sort(compareQueueRows).map((row) => `${row.status}:${row.createdAt.slice(5, 10)}`)).toEqual([
      "pending:10-07",
      "pending:10-01",
      "more-needed:10-02",
      "rejected:10-08",
      "approved:10-09",
    ]);
  });

  it("sorts an unrecognised status to the bottom instead of the top", () => {
    const rows = [
      { status: "from-an-older-build", createdAt: "2026-10-09T00:00:00.000Z" },
      { status: "approved", createdAt: "2026-10-01T00:00:00.000Z" },
      { status: "pending", createdAt: "2026-10-02T00:00:00.000Z" },
    ];
    expect([...rows].sort(compareQueueRows).map((row) => row.status)).toEqual([
      "pending",
      "approved",
      "from-an-older-build",
    ]);
  });

  it("loads pending first even though the database returned newest first", async () => {
    seedTutor();
    seedVerification({ status: "approved", createdAt: new Date(2026, 9, 28) });
    seedVerification({ status: "pending", createdAt: new Date(2026, 9, 2), kind: "degree" });
    seedVerification({ status: "rejected", createdAt: new Date(2026, 9, 20), kind: "address" });

    const queue = await loadQueue();

    expect(queue.migrated).toBe(true);
    expect(queue.rows.map((row) => row.status)).toEqual(["pending", "rejected", "approved"]);
    expect(queue.counts).toEqual({ pending: 1, approved: 1, rejected: 1, "more-needed": 0 });
    expect(queue.total).toBe(3);
    expect(queue.truncated).toBe(false);
    // ISO strings, because these rows cross into a client component.
    expect(typeof queue.rows[0]!.createdAt).toBe("string");
  });

  it("narrows to one status and still counts the whole table", async () => {
    seedTutor();
    seedVerification({ status: "approved" });
    seedVerification({ status: "pending", kind: "degree" });

    const queue = await loadQueue({ status: "pending" });

    expect(queue.rows).toHaveLength(1);
    expect(queue.rows[0]!.status).toBe("pending");
    expect(queue.total).toBe(2);
    expect(queue.counts.approved).toBe(1);
  });

  it("keeps a deleted tutor's documents out of the work list", async () => {
    seedTutor({ deletedAt: new Date(2026, 9, 1) });
    seedVerification();

    const queue = await loadQueue();

    expect(queue.rows).toEqual([]);
    expect(queue.total).toBe(0);
  });

  it("carries the view count through, so a first look is distinguishable", async () => {
    seedTutor();
    const row = seedVerification();
    db.documentViews.push({ id: "view-1", verificationId: row.id });
    db.documentViews.push({ id: "view-2", verificationId: row.id });

    const queue = await loadQueue();
    expect(queue.rows[0]!.viewCount).toBe(2);
  });

  it("caps the queue rather than loading an unbounded table", () => {
    expect(QUEUE_LIMIT).toBeGreaterThan(0);
    expect(QUEUE_LIMIT).toBeLessThanOrEqual(500);
  });
});

/* -------------------------------------------------------------------------- */
/* The dossier                                                                */
/* -------------------------------------------------------------------------- */

describe("the side-by-side dossier", () => {
  it("orders ID front, ID back, then degree", async () => {
    seedTutor();
    seedVerification({ kind: "other" });
    seedVerification({ kind: "degree" });
    seedVerification({ kind: "id-back" });
    seedVerification({ kind: "id-front" });

    const dossier = await loadDossier("tutor-1");

    expect(dossier?.documents.map((card) => card.kind)).toEqual([
      "id-front",
      "id-back",
      "degree",
      "other",
    ]);
    expect(dossier?.tutorName).toBe("Priya Shah");
  });

  it("reads back what the last reviewer recorded, from the audit row", async () => {
    seedTutor();
    const row = seedVerification({ kind: "degree" });

    await decide({
      verificationId: row.id,
      decision: "approved",
      reason: "Confirmed with the registrar by email on 9 November.",
      strengthTags: ["institution-named", "award-date-visible"],
      degreeCheck: "institution-contacted",
    });

    const dossier = await loadDossier("tutor-1");
    const card = dossier!.documents[0]!;

    // The structured half of a decision has no column of its own —
    // `decisionNote` is the tutor-facing text — so it lives on the audit row
    // `mutate()` wrote inside the same transaction.
    expect(card.detail).toEqual({
      strengthTags: ["institution-named", "award-date-visible"],
      degreeCheck: "institution-contacted",
      decidedBy: "asha",
    });
  });

  it("returns null for a tutor with nothing on file", async () => {
    seedTutor();
    expect(await loadDossier("tutor-1")).toBeNull();
    expect(await loadDossier("")).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Document URLs                                                              */
/* -------------------------------------------------------------------------- */

describe("documents are only ever addressed through the authenticated route", () => {
  it("builds an /admin/api/documents URL, never a public /uploads one", () => {
    const href = documentHref("tutor-verifications/tutor-1/id-front.png");
    expect(href).toBe("/admin/api/documents/tutor-verifications/tutor-1/id-front.png");
    expect(href).not.toContain("/uploads/");
  });

  it("encodes each segment separately, because the route is a catch-all", () => {
    // Encoding the whole key would turn the slashes into %2F and the route
    // would receive one segment that matches no file.
    expect(documentHref("a b/c d.png")).toBe("/admin/api/documents/a%20b/c%20d.png");
    expect(documentHref("x/#y.png")).toBe("/admin/api/documents/x/%23y.png");
    expect(documentHref("x//y.png")).toBe("/admin/api/documents/x/y.png");
  });

  it("carries the reason that is written onto the view log", () => {
    expect(documentHref("a/b.png", "Opened in the verification desk")).toBe(
      "/admin/api/documents/a/b.png?reason=Opened%20in%20the%20verification%20desk",
    );
  });

  it("picks the preview from the extension, never from the stored mimeType", () => {
    // The stored mimeType came from the applicant's own browser, and the
    // document route sets Content-Type from its own extension allow-list. A
    // claimed "application/pdf" on an .html file must not reach an iframe.
    expect(previewKind("scan.html")).toBe("download");
    expect(previewKind("scan.PNG")).toBe("image");
    expect(previewKind("degree.pdf")).toBe("pdf");
    expect(previewKind("cv.docx")).toBe("download");
    // No extension at all, and a key whose directory has a dot in it.
    expect(previewKind("resume")).toBe("download");
    expect(previewKind("scans.v2/aadhaar")).toBe("download");
    expect(previewKind("scans.v2/aadhaar.jpg")).toBe("image");
  });
});
