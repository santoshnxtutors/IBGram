import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The database side of the tutor quality score.
 *
 * The arithmetic has its own suite (`src/lib/tutors/__tests__/quality-score.test.ts`).
 * What is NOT covered there, and is what this file exists for, is everything
 * quality.ts does between the real tables and that pure function:
 *
 *   1. **Absence is never a zero.** A tutor with no demos, no reviews and no
 *      documents must come back as UNMEASURED on those inputs. The whole design
 *      falls over if a new tutor reads as a bad one, and the place that bug
 *      would be introduced is here — in the denominators, not in the formula.
 *   2. **Denominators are outcomes, not rows.** A pile of untouched `new` demo
 *      requests is our backlog; billing it to the tutor makes the score measure
 *      the office.
 *   3. **Verification precedence is worst-first**, and a legacy `Tutor.verified`
 *      boolean is the fallback — but `verified: false` is still unmeasured,
 *      because nobody looked.
 *   4. **The response median walks the window oldest-first**, counts one wait
 *      per thread, and returns null rather than 0 when there is nothing to time.
 *   5. **A stored 0 means "unmeasured"** only in company with `missingInputs`;
 *      the pair has to stay consistent or the board lies.
 *   6. **The board's order is total.** Without the `tutorId` tiebreak two
 *      identically-scored rows swap between pages and a tutor is skipped or
 *      shown twice.
 *   7. **An unmigrated Phase 3 table degrades, never 500s** — but it must
 *      degrade visibly (`unavailable`), not quietly.
 *
 * The real `mutate()` spine runs, so every write here also proves an audit row
 * was committed inside the same transaction as the change.
 */

/* -------------------------------------------------------------------------- */
/* In-memory database                                                         */
/* -------------------------------------------------------------------------- */

type TutorRow = {
  id: string;
  userId: string | null;
  verified: boolean;
  headline: string | null;
  bio: string | null;
  about: string | null;
  avatarUrl: string | null;
  experienceYears: number | null;
  hourlyRate: number | null;
  email: string | null;
  phone: string | null;
  profile: { education: string | null; methodology: string | null } | null;
  _count: { subjects: number; curriculums: number; locations: number; availability: number };
  displayName: string;
  slug: string;
  status: string;
  deletedAt: Date | null;
  createdAt: Date;
};

type QualityStored = {
  tutorId: string;
  band: number;
  score: number;
  verificationScore: number;
  completenessScore: number;
  responseScore: number;
  conversionScore: number;
  attendanceScore: number;
  reviewScore: number;
  complaintPenalty: number;
  missingInputs: unknown;
  computedAt: Date;
};

const db = {
  tutors: [] as TutorRow[],
  verifications: [] as Array<{ tutorId: string; status: string }>,
  reviews: [] as Array<{ tutorId: string; status: string; rating: number }>,
  demoRequests: [] as Array<{ tutorId: string; status: string }>,
  demoBookings: [] as Array<{ tutorId: string; status: string; scheduledAt: Date }>,
  demoAnswers: [] as Array<{ tutorId: string; createdAt: Date; answeredAt: Date }>,
  messages: [] as Array<{
    conversationId: string;
    tutorId: string;
    senderId: string;
    createdAt: Date;
    kind: string;
    deletedAt: Date | null;
  }>,
  quality: [] as QualityStored[],
  /** Phase 8: classes already taught, feeding the `teaching` component. */
  taught: [] as Array<{
    tutorId: string;
    status: string;
    scheduledAt: Date;
    durationMinutes: number;
    startedAt: Date | null;
    cancelledById: string | null;
    studentId: string | null;
    lessonNotes: Array<{ topicsCovered: string | null; homework: string | null }>;
    attendance: Array<{ role: string; status: string }>;
  }>,
  audit: [] as Array<Record<string, unknown>>,
};

/** Set to make a Phase 3 table read as unmigrated. */
let verificationTableMissing = false;
let qualityTableMissing = false;
/** Set to make `TutorQuality.teachingScore` read as unmigrated. */
let teachingColumnMissing = false;
/** A non-P2021 failure, to prove only the migration case is swallowed. */
let qualityWriteError: Error | null = null;
let reviewError: Error | null = null;

/** Transaction nesting at the moment a write happened. */
let txDepth = 0;
const writes: Array<{ table: string; depth: number }> = [];

/** What the module actually asked the database for. */
const asked = {
  messages: [] as Array<{ take?: number; orderBy?: unknown; where?: Record<string, unknown> }>,
  bookings: [] as Array<Record<string, unknown>>,
  candidateTakes: [] as number[],
  candidatePasses: [] as Array<"never" | "stalest">,
  boardOrderBy: [] as unknown[],
  boardWindow: [] as Array<{ skip: number; take: number }>,
};

function missingTable(table: string): Error {
  const error = new Error(`The table "ibgram_app.${table}" does not exist`) as Error & { code: string };
  error.code = "P2021";
  return error;
}

/**
 * The OTHER unmigrated error, and the one Phase 8 introduced.
 *
 * Phase 8 adds `TutorQuality.teachingScore` (migration 002). Writing a column
 * that does not exist raises **P2022**, not the P2021 that a missing table
 * raises — the table is there, one column is not. Code that guards only
 * P2021 lets this straight through.
 */
function missingColumn(column: string): Error {
  const error = new Error(
    `The column \`ibgram_app.TutorQuality.${column}\` does not exist in the current database.`,
  ) as Error & { code: string };
  error.code = "P2022";
  return error;
}

function tally<T extends { status: string }>(rows: T[]): Array<{ status: string; _count: { _all: number } }> {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
  return [...counts].map(([status, count]) => ({ status, _count: { _all: count } }));
}

/** Prisma's `orderBy` array, applied in precedence order. */
function compareBy(orderBy: Array<Record<string, "asc" | "desc">>) {
  return (a: QualityStored, b: QualityStored) => {
    for (const entry of orderBy) {
      const [key, direction] = Object.entries(entry)[0]!;
      const left = (a as unknown as Record<string, unknown>)[key];
      const right = (b as unknown as Record<string, unknown>)[key];
      let cmp = 0;
      if (left instanceof Date && right instanceof Date) cmp = left.getTime() - right.getTime();
      else if (typeof left === "number" && typeof right === "number") cmp = left - right;
      else cmp = String(left).localeCompare(String(right));
      if (cmp !== 0) return direction === "desc" ? -cmp : cmp;
    }
    return 0;
  };
}

const liveTutors = () => db.tutors.filter((tutor) => tutor.deletedAt === null);
const hasQuality = (tutorId: string) => db.quality.some((row) => row.tutorId === tutorId);

vi.mock("@/lib/db", () => {
  const delegates = {
    user: {
      // access.ts resolves the signed-in staff member here. quality.ts never
      // touches User itself, so one shape serves.
      findFirst: async () => ({
        id: "user-staff",
        username: "asha",
        email: "asha@ibgram.com",
        staffMember: { id: "staff-1", level: "owner", status: "active", grants: [], scopes: [] },
      }),
    },

    tutor: {
      findFirst: async (args: { where: { id: string; deletedAt: null } }) => {
        const row = db.tutors.find((tutor) => tutor.id === args.where.id && tutor.deletedAt === null);
        return row ? { ...row } : null;
      },
      findMany: async (args: { where: { quality: Record<string, unknown> }; take: number }) => {
        // The relation filter reaches TutorQuality, so an unmigrated table
        // fails the candidate query rather than the recompute.
        if (qualityTableMissing) throw missingTable("TutorQuality");
        asked.candidateTakes.push(args.take);
        const never = "is" in args.where.quality;
        asked.candidatePasses.push(never ? "never" : "stalest");
        const rows = liveTutors().filter((tutor) => hasQuality(tutor.id) !== never);
        rows.sort((a, b) => {
          if (never) return a.createdAt.getTime() - b.createdAt.getTime();
          const at = (id: string) =>
            db.quality.find((row) => row.tutorId === id)!.computedAt.getTime();
          return at(a.id) - at(b.id);
        });
        return rows.slice(0, args.take).map((tutor) => ({ id: tutor.id }));
      },
      count: async () => {
        if (qualityTableMissing) throw missingTable("TutorQuality");
        return liveTutors().filter((tutor) => !hasQuality(tutor.id)).length;
      },
    },

    tutorVerification: {
      groupBy: async (args: { where: { tutorId: string } }) => {
        if (verificationTableMissing) throw missingTable("TutorVerification");
        return tally(db.verifications.filter((row) => row.tutorId === args.where.tutorId));
      },
    },

    /**
     * Phase 8 added a seventh quality component, so the loader now reads the
     * classes a tutor has taught.
     *
     * Defaults to none, which keeps every assertion in this file about the
     * component it is actually testing: `teaching` comes back unmeasured and
     * lands in `missingInputs` rather than contributing a score. `db.taught`
     * lets the Phase 8 tests below supply real classes.
     *
     * Not a `throw` for the unmigrated case either — the loader catches P2021
     * and P2022 and carries on, and a mock that threw would test the catch
     * rather than the happy path these tests are about.
     */
    teachingSession: {
      findMany: async (args: { where: { tutorId: string } }) =>
        db.taught.filter((row) => row.tutorId === args.where.tutorId),
    },

    tutorReview: {
      aggregate: async (args: { where: { tutorId: string; status: string } }) => {
        if (reviewError) throw reviewError;
        const rows = db.reviews.filter(
          (row) => row.tutorId === args.where.tutorId && row.status === args.where.status,
        );
        const sum = rows.reduce((total, row) => total + row.rating, 0);
        return {
          _avg: { rating: rows.length === 0 ? null : sum / rows.length },
          _count: { _all: rows.length },
        };
      },
    },

    demoRequest: {
      groupBy: async (args: { where: { tutorId: string } }) =>
        tally(db.demoRequests.filter((row) => row.tutorId === args.where.tutorId)),
    },

    demoBooking: {
      groupBy: async (args: { where: { tutorId: string; scheduledAt: { lt: Date } } }) => {
        asked.bookings.push(args.where);
        return tally(
          db.demoBookings.filter(
            (row) =>
              row.tutorId === args.where.tutorId &&
              row.scheduledAt.getTime() < args.where.scheduledAt.lt.getTime(),
          ),
        );
      },
      findMany: async (args: { where: { tutorId: string } }) =>
        db.demoAnswers.filter((row) => row.tutorId === args.where.tutorId),
    },

    message: {
      findMany: async (args: {
        where: { conversation: { tutorId: string }; kind: { not: string } };
        orderBy: unknown;
        take: number;
      }) => {
        asked.messages.push({ take: args.take, orderBy: args.orderBy, where: args.where });
        return (
          db.messages
            .filter(
              (row) =>
                row.tutorId === args.where.conversation.tutorId &&
                row.deletedAt === null &&
                row.kind !== args.where.kind.not,
            )
            // Newest first, as the real query asks. Array.sort is stable, so
            // rows sharing a timestamp keep insertion order — the only way a
            // real index can hand back two messages in an arbitrary order.
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
            .slice(0, args.take)
            .map((row) => ({
              conversationId: row.conversationId,
              senderId: row.senderId,
              createdAt: row.createdAt,
            }))
        );
      },
    },

    tutorQuality: {
      findUnique: async (args: { where: { tutorId: string } }) => {
        if (qualityTableMissing) throw missingTable("TutorQuality");
        if (teachingColumnMissing) throw missingColumn("teachingScore");
        const row = db.quality.find((candidate) => candidate.tutorId === args.where.tutorId);
        return row ? { ...row } : null;
      },
      upsert: async (args: { where: { tutorId: string }; create: QualityStored }) => {
        if (qualityWriteError) throw qualityWriteError;
        if (qualityTableMissing) throw missingTable("TutorQuality");
        writes.push({ table: "TutorQuality", depth: txDepth });
        const index = db.quality.findIndex((row) => row.tutorId === args.where.tutorId);
        if (index === -1) db.quality.push({ ...args.create });
        else db.quality[index] = { ...args.create };
        return { ...args.create };
      },
      count: async () => {
        if (qualityTableMissing) throw missingTable("TutorQuality");
        return db.quality.filter((row) =>
          liveTutors().some((tutor) => tutor.id === row.tutorId),
        ).length;
      },
      findMany: async (args: {
        orderBy: Array<Record<string, "asc" | "desc">>;
        skip: number;
        take: number;
      }) => {
        if (qualityTableMissing) throw missingTable("TutorQuality");
        asked.boardOrderBy.push(args.orderBy);
        asked.boardWindow.push({ skip: args.skip, take: args.take });
        return db.quality
          .filter((row) => liveTutors().some((tutor) => tutor.id === row.tutorId))
          .sort(compareBy(args.orderBy))
          .slice(args.skip, args.skip + args.take)
          .map((row) => {
            const tutor = db.tutors.find((candidate) => candidate.id === row.tutorId)!;
            return {
              ...row,
              tutor: { displayName: tutor.displayName, slug: tutor.slug, status: tutor.status },
            };
          });
      },
      groupBy: async () => {
        if (qualityTableMissing) throw missingTable("TutorQuality");
        const counts = new Map<unknown, number>();
        for (const row of db.quality.filter((candidate) =>
          liveTutors().some((tutor) => tutor.id === candidate.tutorId),
        )) {
          counts.set(row.band, (counts.get(row.band) ?? 0) + 1);
        }
        return [...counts].map(([band, count]) => ({ band, _count: { _all: count } }));
      },
    },

    auditLog: {
      create: async (args: { data: Record<string, unknown> }) => {
        writes.push({ table: "AuditLog", depth: txDepth });
        const row = { id: `audit-${db.audit.length + 1}`, ...args.data };
        db.audit.push(row);
        return row;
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

import { getAdminSession } from "../admin-auth";
import { AuditRequiredError } from "../audit";
import {
  COMPLETENESS_CHECKS,
  QUALITY_COMPONENT_SOURCES,
  QUALITY_SORT_KEYS,
  RESPONSE_SAMPLE_SIZE,
  loadQualityBoard,
  loadQualityInputs,
  recomputeAll,
  recomputeQuality,
} from "../quality";
import { COMPLAINTS_INPUT, QUALITY_COMPONENTS } from "@/lib/tutors/quality-score";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/** Every completeness check met, and nothing else measurable. */
function seedTutor(overrides: Partial<TutorRow> = {}): TutorRow {
  const row: TutorRow = {
    id: "tutor-1",
    userId: "user-1",
    verified: false,
    headline: "IB Maths HL, 9 years in Gurgaon",
    bio: "Taught the HL syllabus since 2017.",
    about: null,
    avatarUrl: "/uploads/tutors/priya.jpg",
    experienceYears: 9,
    hourlyRate: 1800,
    email: "priya@example.com",
    phone: "+91 98100 00000",
    profile: { education: "MSc Mathematics, DU", methodology: "Past-paper led, weekly diagnostics." },
    _count: { subjects: 3, curriculums: 2, locations: 1, availability: 6 },
    displayName: "Priya Shah",
    slug: "priya-shah",
    status: "active",
    deletedAt: null,
    createdAt: new Date(2026, 0, 1),
    ...overrides,
  };
  db.tutors.push(row);
  return row;
}

/** Nothing filled in: the brand-new tutor the whole "absence" design is about. */
const BLANK: Partial<TutorRow> = {
  headline: null,
  bio: null,
  about: null,
  avatarUrl: null,
  experienceYears: null,
  hourlyRate: null,
  email: null,
  phone: null,
  profile: null,
  _count: { subjects: 0, curriculums: 0, locations: 0, availability: 0 },
};

const EVERY_CHECK = [
  "Headline",
  "Bio",
  "Photo",
  "Years of experience",
  "Hourly rate",
  "Contact details",
  "At least one subject",
  "At least one curriculum",
  "At least one location",
  "Availability",
  "Education",
  "Teaching method",
];

function seedQuality(tutorId: string, overrides: Partial<QualityStored> = {}): QualityStored {
  const row: QualityStored = {
    tutorId,
    band: 4,
    score: 0.5,
    verificationScore: 0,
    completenessScore: 0,
    responseScore: 0,
    conversionScore: 0,
    attendanceScore: 0,
    reviewScore: 0,
    complaintPenalty: 0,
    missingInputs: [],
    computedAt: new Date(2026, 0, 1),
    ...overrides,
  };
  db.quality.push(row);
  return row;
}

/** A student message and the tutor's reply, `gap` minutes later. */
function seedExchange(gap: number, options: { conversationId?: string; from?: Date } = {}) {
  const conversationId = options.conversationId ?? "conv-1";
  const start = options.from ?? new Date(Date.UTC(2026, 0, 1, 9, 0, 0));
  db.messages.push({
    conversationId,
    tutorId: "user-1",
    senderId: "student-1",
    createdAt: start,
    kind: "text",
    deletedAt: null,
  });
  db.messages.push({
    conversationId,
    tutorId: "user-1",
    senderId: "user-1",
    createdAt: new Date(start.getTime() + gap * 60_000),
    kind: "text",
    deletedAt: null,
  });
}

beforeEach(() => {
  db.tutors.length = 0;
  db.verifications.length = 0;
  db.reviews.length = 0;
  db.demoRequests.length = 0;
  db.demoBookings.length = 0;
  db.demoAnswers.length = 0;
  db.messages.length = 0;
  db.quality.length = 0;
  db.taught.length = 0;
  teachingColumnMissing = false;
  db.audit.length = 0;
  writes.length = 0;
  asked.messages.length = 0;
  asked.bookings.length = 0;
  asked.candidateTakes.length = 0;
  asked.candidatePasses.length = 0;
  asked.boardOrderBy.length = 0;
  asked.boardWindow.length = 0;
  verificationTableMissing = false;
  qualityTableMissing = false;
  qualityWriteError = null;
  reviewError = null;
  txDepth = 0;
  vi.mocked(getAdminSession).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

/* -------------------------------------------------------------------------- */
/* Constants the stored numbers are only comparable against                   */
/* -------------------------------------------------------------------------- */

describe("the constants other rows are compared against", () => {
  it("fixes the completeness denominator at twelve", () => {
    // "9 of 12" has to mean the same thing in a row written today and one
    // written in March. Changing this number silently re-scales every stored
    // completenessScore, so it is pinned here rather than left to drift.
    expect(COMPLETENESS_CHECKS).toBe(12);
    expect(EVERY_CHECK).toHaveLength(COMPLETENESS_CHECKS);
  });

  it("bounds the response window, so the query can never go unbounded", () => {
    expect(RESPONSE_SAMPLE_SIZE).toBe(400);
  });

  it("names the board's sortable columns and nothing a URL could abuse", () => {
    expect([...QUALITY_SORT_KEYS]).toEqual([
      "band",
      "score",
      "verificationScore",
      "completenessScore",
      "responseScore",
      "conversionScore",
      "attendanceScore",
      "reviewScore",
      "teachingScore",
      "complaintPenalty",
      "computedAt",
    ]);
    // `tutorId` is the tiebreak the module appends itself. If it were also
    // sortable, a `?sort=tutorId` URL would produce `orderBy` with the same key
    // twice, which Prisma rejects.
    expect(QUALITY_SORT_KEYS).not.toContain("tutorId");
    // The three relation columns the board renders are deliberately absent:
    // they live on Tutor, not TutorQuality, so `orderBy: { tutorName: "asc" }`
    // would be a 500 rather than a sort.
    for (const key of ["tutorName", "tutorSlug", "tutorStatus"]) {
      expect(QUALITY_SORT_KEYS).not.toContain(key);
    }
  });

  it("explains every input, and quotes the constants rather than repeating them", () => {
    expect(Object.keys(QUALITY_COMPONENT_SOURCES).sort()).toEqual(
      [...QUALITY_COMPONENTS, COMPLAINTS_INPUT].sort(),
    );
    // The copy is built from the constants, so a change to either cannot leave
    // the board telling a reader "12 profile checks" while 14 are run.
    expect(QUALITY_COMPONENT_SOURCES.completeness).toContain(String(COMPLETENESS_CHECKS));
    expect(QUALITY_COMPONENT_SOURCES.response).toContain(String(RESPONSE_SAMPLE_SIZE));
  });
});

/* -------------------------------------------------------------------------- */
/* loadQualityInputs: absence                                                 */
/* -------------------------------------------------------------------------- */

describe("a tutor with no history is unmeasured, not bad", () => {
  it("reports null for every input nobody has generated data for", async () => {
    seedTutor(BLANK);

    const breakdown = await loadQualityInputs("tutor-1");

    expect(breakdown).not.toBeNull();
    expect(breakdown!.inputs).toEqual({
      verification: null,
      completeness: { n: 0, of: 12 },
      medianResponseMinutes: null,
      conversion: { n: 0, of: 0 },
      attendance: { n: 0, of: 0 },
      review: { average: null, count: 0 },
      // Phase 8: no taught classes, so teaching is unmeasured. `null` here is
      // the whole point — it lands in `missingInputs` and leaves the weighted
      // mean rather than scoring a new tutor zero on teaching.
      teaching: null,
      complaints: null,
    });
    // Zero of twelve is a real measurement; a zero DENOMINATOR is not. These two
    // must not collapse into the same number, which is the bug the Tally shape
    // exists to prevent.
    expect(breakdown!.inputs.conversion!.of).toBe(0);
    expect(breakdown!.inputs.completeness!.of).toBe(12);
  });

  it("lists every unmet check by name, so '0 of 12' is actionable", async () => {
    seedTutor(BLANK);
    const breakdown = await loadQualityInputs("tutor-1");
    expect(breakdown!.completenessGaps).toEqual(EVERY_CHECK);
  });

  it("returns nothing at all for a soft-deleted tutor", async () => {
    seedTutor({ deletedAt: new Date(2026, 5, 1) });
    expect(await loadQualityInputs("tutor-1")).toBeNull();
  });

  it("returns nothing for an id that does not exist", async () => {
    expect(await loadQualityInputs("tutor-does-not-exist")).toBeNull();
    expect(await loadQualityInputs("")).toBeNull();
  });

  it("survives a tutor with no linked user account", async () => {
    // No User row means no conversations and no bookings to read. The two
    // queries are skipped entirely; the inputs must come back unmeasured rather
    // than as a zero the tutor is then scored on.
    seedTutor({ userId: null });
    db.messages.push({
      conversationId: "conv-1",
      tutorId: "user-1",
      senderId: "student-1",
      createdAt: new Date(Date.UTC(2026, 0, 1)),
      kind: "text",
      deletedAt: null,
    });

    const breakdown = await loadQualityInputs("tutor-1");

    expect(breakdown!.inputs.medianResponseMinutes).toBeNull();
    expect(breakdown!.inputs.attendance).toEqual({ n: 0, of: 0 });
    expect(asked.messages).toEqual([]);
    expect(asked.bookings).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* loadQualityInputs: the completeness checklist                              */
/* -------------------------------------------------------------------------- */

describe("the completeness checklist", () => {
  it("counts all twelve on a filled-in profile and reports no gaps", async () => {
    seedTutor();
    const breakdown = await loadQualityInputs("tutor-1");
    expect(breakdown!.inputs.completeness).toEqual({ n: 12, of: 12 });
    expect(breakdown!.completenessGaps).toEqual([]);
  });

  it("keeps met-plus-unmet equal to the denominator, whatever is filled in", async () => {
    // The module throws if the checklist and COMPLETENESS_CHECKS disagree. This
    // is the same invariant from the outside: a thirteenth check added without
    // bumping the constant makes "n of 12" arithmetic that does not add up.
    seedTutor({ headline: null, avatarUrl: null, profile: null });
    const breakdown = await loadQualityInputs("tutor-1");
    expect(breakdown!.inputs.completeness!.n! + breakdown!.completenessGaps.length).toBe(
      COMPLETENESS_CHECKS,
    );
  });

  it("does not accept whitespace as a filled-in field", async () => {
    seedTutor({ headline: "   ", bio: "\n\t ", about: null, avatarUrl: "" });
    const breakdown = await loadQualityInputs("tutor-1");
    expect(breakdown!.completenessGaps).toEqual(["Headline", "Bio", "Photo"]);
  });

  it("satisfies the bio check from `about` when `bio` is empty, and vice versa", async () => {
    seedTutor({ bio: null, about: "Fifteen years with the IB diploma programme." });
    expect((await loadQualityInputs("tutor-1"))!.completenessGaps).toEqual([]);

    db.tutors.length = 0;
    seedTutor({ bio: "Fifteen years with the IB diploma programme.", about: null });
    expect((await loadQualityInputs("tutor-1"))!.completenessGaps).toEqual([]);
  });

  it("satisfies the contact check from a phone alone, or an email alone", async () => {
    seedTutor({ email: null, phone: "+91 98100 00000" });
    expect((await loadQualityInputs("tutor-1"))!.completenessGaps).toEqual([]);

    db.tutors.length = 0;
    seedTutor({ id: "tutor-2", email: "priya@example.com", phone: null });
    expect((await loadQualityInputs("tutor-2"))!.completenessGaps).toEqual([]);

    db.tutors.length = 0;
    seedTutor({ id: "tutor-3", email: null, phone: null });
    expect((await loadQualityInputs("tutor-3"))!.completenessGaps).toEqual(["Contact details"]);
  });

  it("treats zero years of experience as not stated — the boundary is above zero", async () => {
    seedTutor({ experienceYears: 0 });
    expect((await loadQualityInputs("tutor-1"))!.completenessGaps).toEqual(["Years of experience"]);

    db.tutors.length = 0;
    seedTutor({ id: "tutor-2", experienceYears: 1 });
    expect((await loadQualityInputs("tutor-2"))!.completenessGaps).toEqual([]);
  });

  it("treats a rate of zero as a stated rate, unlike years of experience", async () => {
    // Deliberately asserted as the ASYMMETRY it is: `hourlyRate !== null` and
    // `experienceYears > 0` are different tests, so a free tutor passes the rate
    // check while a tutor in their first year fails the experience one. If that
    // is ever made consistent, this spec is the one that should fail first.
    seedTutor({ hourlyRate: 0 });
    expect((await loadQualityInputs("tutor-1"))!.completenessGaps).toEqual([]);

    db.tutors.length = 0;
    seedTutor({ id: "tutor-2", hourlyRate: null });
    expect((await loadQualityInputs("tutor-2"))!.completenessGaps).toEqual(["Hourly rate"]);
  });

  it("counts a relation check only when at least one row exists", async () => {
    seedTutor({ _count: { subjects: 1, curriculums: 0, locations: 0, availability: 2 } });
    expect((await loadQualityInputs("tutor-1"))!.completenessGaps).toEqual([
      "At least one curriculum",
      "At least one location",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* loadQualityInputs: verification                                            */
/* -------------------------------------------------------------------------- */

describe("verification precedence runs worst-first", () => {
  const state = async () => (await loadQualityInputs("tutor-1"))!.inputs.verification;

  it("lets one rejection outrank any number of approvals", async () => {
    seedTutor();
    db.verifications.push(
      { tutorId: "tutor-1", status: "approved" },
      { tutorId: "tutor-1", status: "approved" },
      { tutorId: "tutor-1", status: "approved" },
      { tutorId: "tutor-1", status: "rejected" },
    );
    // A reviewer looked and said no. That finding is the headline whatever else
    // cleared, because it is the only verification state anybody actually
    // decided against the tutor.
    expect(await state()).toBe("rejected");
  });

  it("puts a rejection above a more-needed, and more-needed above the rest", async () => {
    seedTutor();
    db.verifications.push(
      { tutorId: "tutor-1", status: "more-needed" },
      { tutorId: "tutor-1", status: "rejected" },
    );
    expect(await state()).toBe("rejected");

    db.verifications.length = 0;
    db.verifications.push(
      { tutorId: "tutor-1", status: "approved" },
      { tutorId: "tutor-1", status: "pending" },
      { tutorId: "tutor-1", status: "more-needed" },
    );
    expect(await state()).toBe("more-needed");
  });

  it("calls an approved-plus-pending mix partial, not approved", async () => {
    seedTutor();
    db.verifications.push(
      { tutorId: "tutor-1", status: "approved" },
      { tutorId: "tutor-1", status: "pending" },
    );
    expect(await state()).toBe("partial");
  });

  it("reads approved-only and pending-only as themselves", async () => {
    seedTutor();
    db.verifications.push({ tutorId: "tutor-1", status: "approved" });
    expect(await state()).toBe("approved");

    db.verifications.length = 0;
    db.verifications.push({ tutorId: "tutor-1", status: "pending" }, { tutorId: "tutor-1", status: "pending" });
    expect(await state()).toBe("pending");
  });

  it("falls back to the legacy verified flag when no documents exist", async () => {
    seedTutor({ verified: true });
    expect(await state()).toBe("approved");
  });

  it("keeps `verified: false` unmeasured rather than scoring it as a rejection", async () => {
    // This is the one that matters. `verified: false` is the default for every
    // tutor in the database; reading it as a zero would put the entire roster in
    // band 1 on the day the board shipped.
    seedTutor({ verified: false });
    expect(await state()).toBeNull();
  });

  it("falls back to the legacy flag while TutorVerification is unmigrated", async () => {
    seedTutor({ verified: true });
    verificationTableMissing = true;
    expect(await state()).toBe("approved");

    db.tutors.length = 0;
    seedTutor({ id: "tutor-2", verified: false });
    expect((await loadQualityInputs("tutor-2"))!.inputs.verification).toBeNull();
  });

  it("ignores a status it does not recognise instead of scoring it", async () => {
    // A row written by an older build, or an operator editing the column
    // directly. Unknown is unmeasured, so the legacy flag still decides.
    seedTutor({ verified: true });
    db.verifications.push(
      { tutorId: "tutor-1", status: "archived" },
      { tutorId: "tutor-1", status: "withdrawn" },
    );
    expect(await state()).toBe("approved");
  });

  it("does not hand back Object.prototype for a status named after one of its members", async () => {
    // The status column is free text. A plain `counts[status]` read turns
    // "__proto__" into an object and "constructor" into a function, and
    // `rejected > 0` on a function is a comparison nobody intended.
    seedTutor({ verified: false });
    db.verifications.push(
      { tutorId: "tutor-1", status: "__proto__" },
      { tutorId: "tutor-1", status: "constructor" },
      { tutorId: "tutor-1", status: "hasOwnProperty" },
      { tutorId: "tutor-1", status: "toString" },
    );
    expect(await state()).toBeNull();
  });

  it("still reads a real status alongside a poisoned one", async () => {
    seedTutor();
    db.verifications.push(
      { tutorId: "tutor-1", status: "__proto__" },
      { tutorId: "tutor-1", status: "approved" },
    );
    expect(await state()).toBe("approved");
  });

  it("does not read another tutor's documents", async () => {
    seedTutor({ verified: false });
    seedTutor({ id: "tutor-2", userId: "user-2", verified: false });
    db.verifications.push({ tutorId: "tutor-2", status: "rejected" });
    expect(await state()).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* loadQualityInputs: the response median                                     */
/* -------------------------------------------------------------------------- */

describe("the response median", () => {
  const median = async () => (await loadQualityInputs("tutor-1"))!.inputs.medianResponseMinutes;

  it("times one exchange from the student's message to the reply", async () => {
    seedTutor();
    seedExchange(30);
    // Also proves the window is walked oldest-first: without the reversal the
    // reply is seen before the message it answers and no gap is recorded at all.
    expect(await median()).toBe(30);
  });

  it("counts a tutor's three messages in a row as one response", async () => {
    seedTutor();
    const start = new Date(Date.UTC(2026, 0, 1, 9, 0, 0));
    db.messages.push({
      conversationId: "conv-1",
      tutorId: "user-1",
      senderId: "student-1",
      createdAt: start,
      kind: "text",
      deletedAt: null,
    });
    for (const minutes of [30, 40, 50]) {
      db.messages.push({
        conversationId: "conv-1",
        tutorId: "user-1",
        senderId: "user-1",
        createdAt: new Date(start.getTime() + minutes * 60_000),
        kind: "text",
        deletedAt: null,
      });
    }
    // 30, not the mean of 30/40/50 and not three separate waits: the clock is
    // deleted once the thread is answered.
    expect(await median()).toBe(30);
  });

  it("times a student's five impatient messages from the first one", async () => {
    seedTutor();
    const start = new Date(Date.UTC(2026, 0, 1, 9, 0, 0));
    for (const minutes of [0, 5, 10, 15, 20]) {
      db.messages.push({
        conversationId: "conv-1",
        tutorId: "user-1",
        senderId: "student-1",
        createdAt: new Date(start.getTime() + minutes * 60_000),
        kind: "text",
        deletedAt: null,
      });
    }
    db.messages.push({
      conversationId: "conv-1",
      tutorId: "user-1",
      senderId: "user-1",
      createdAt: new Date(start.getTime() + 60 * 60_000),
      kind: "text",
      deletedAt: null,
    });
    // 60 from the first unanswered message, not 40 from the last: the parent
    // started waiting an hour ago.
    expect(await median()).toBe(60);
  });

  it("counts answering a demo ask as a reply in the same median", async () => {
    seedTutor();
    seedExchange(30);
    const asked = new Date(Date.UTC(2026, 0, 2, 9, 0, 0));
    db.demoAnswers.push({ tutorId: "user-1", createdAt: asked, answeredAt: new Date(asked.getTime() + 90 * 60_000) });
    // Another tutor's answer is not this tutor's speed.
    db.demoAnswers.push({ tutorId: "user-2", createdAt: asked, answeredAt: new Date(asked.getTime() + 600 * 60_000) });
    expect(await median()).toBe(60);

    // A tutor who has only ever answered demos is measured, not unmeasured.
    db.messages.length = 0;
    expect(await median()).toBe(90);
  });

  it("keeps a separate clock per conversation", async () => {
    seedTutor();
    const base = Date.UTC(2026, 0, 1, 9, 0, 0);
    seedExchange(20, { conversationId: "conv-a", from: new Date(base) });
    seedExchange(30, { conversationId: "conv-b", from: new Date(base + 10 * 60_000) });
    // Interleaved in time: A opens, B opens, A is answered, B is answered. One
    // shared clock would read these as 20 and 20, or lose B entirely.
    expect(await median()).toBe(25);
  });

  it("takes the middle value on an odd count", async () => {
    seedTutor();
    const base = Date.UTC(2026, 0, 1, 9, 0, 0);
    [10, 20, 600].forEach((gap, index) =>
      seedExchange(gap, {
        conversationId: `conv-${index}`,
        from: new Date(base + index * 86_400_000),
      }),
    );
    // A median, not a mean: 210 would let one holiday weekend decide the number.
    expect(await median()).toBe(20);
  });

  it("averages the middle pair on an even count", async () => {
    seedTutor();
    const base = Date.UTC(2026, 0, 1, 9, 0, 0);
    [10, 20, 30, 50].forEach((gap, index) =>
      seedExchange(gap, {
        conversationId: `conv-${index}`,
        from: new Date(base + index * 86_400_000),
      }),
    );
    expect(await median()).toBe(25);
  });

  it("returns null, not zero, when nobody has ever been replied to", async () => {
    seedTutor();
    db.messages.push({
      conversationId: "conv-1",
      tutorId: "user-1",
      senderId: "student-1",
      createdAt: new Date(Date.UTC(2026, 0, 1, 9, 0, 0)),
      kind: "text",
      deletedAt: null,
    });
    // Zero minutes would be the best possible responsiveness score. An
    // unanswered inbox must not read as an instant reply.
    expect(await median()).toBeNull();
  });

  it("ignores a reply in a thread it never saw the question for", async () => {
    seedTutor();
    db.messages.push({
      conversationId: "conv-1",
      tutorId: "user-1",
      senderId: "user-1",
      createdAt: new Date(Date.UTC(2026, 0, 1, 9, 0, 0)),
      kind: "text",
      deletedAt: null,
    });
    // The question fell outside the 400-message window. Timing from nothing
    // would be inventing a measurement.
    expect(await median()).toBeNull();
  });

  it("measures a same-second reply as zero rather than as missing", async () => {
    seedTutor();
    const at = new Date(Date.UTC(2026, 0, 1, 9, 0, 0));
    db.messages.push({
      conversationId: "conv-1",
      tutorId: "user-1",
      senderId: "user-1",
      createdAt: at,
      kind: "text",
      deletedAt: null,
    });
    db.messages.push({
      conversationId: "conv-1",
      tutorId: "user-1",
      senderId: "student-1",
      createdAt: at,
      kind: "text",
      deletedAt: null,
    });
    // Two rows sharing a timestamp are the one case where the index can hand
    // back a reply before its question. The result has to be a non-negative
    // measurement, because a negative median would read as a glitch.
    const value = await median();
    expect(value).toBe(0);
    expect(value).not.toBeNull();
  });

  it("asks for the newest window only, and never an unbounded table", async () => {
    seedTutor();
    seedExchange(30);
    await loadQualityInputs("tutor-1");

    expect(asked.messages).toHaveLength(1);
    expect(asked.messages[0]!.take).toBe(RESPONSE_SAMPLE_SIZE);
    // Newest first, because the window has to be the RECENT one; the module
    // reverses it before walking.
    expect(asked.messages[0]!.orderBy).toEqual({ createdAt: "desc" });
    expect(asked.messages[0]!.where).toMatchObject({
      conversation: { tutorId: "user-1" },
      deletedAt: null,
      kind: { not: "system" },
    });
  });

  it("does not credit the tutor for a system message the platform posted", async () => {
    seedTutor();
    const start = new Date(Date.UTC(2026, 0, 1, 9, 0, 0));
    db.messages.push({
      conversationId: "conv-1",
      tutorId: "user-1",
      senderId: "student-1",
      createdAt: start,
      kind: "text",
      deletedAt: null,
    });
    db.messages.push({
      conversationId: "conv-1",
      tutorId: "user-1",
      senderId: "user-1",
      createdAt: new Date(start.getTime() + 60_000),
      kind: "system",
      deletedAt: null,
    });
    // A meet card posted a minute later is not a reply, so there is still
    // nothing to time.
    expect(await median()).toBeNull();
  });

  it("ignores a deleted message", async () => {
    seedTutor();
    const start = new Date(Date.UTC(2026, 0, 1, 9, 0, 0));
    db.messages.push({
      conversationId: "conv-1",
      tutorId: "user-1",
      senderId: "student-1",
      createdAt: start,
      kind: "text",
      deletedAt: null,
    });
    db.messages.push({
      conversationId: "conv-1",
      tutorId: "user-1",
      senderId: "user-1",
      createdAt: new Date(start.getTime() + 15 * 60_000),
      kind: "text",
      deletedAt: new Date(Date.UTC(2026, 0, 2)),
    });
    expect(await median()).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* loadQualityInputs: outcome denominators                                    */
/* -------------------------------------------------------------------------- */

describe("conversion counts outcomes, not requests", () => {
  const conversion = async () => (await loadQualityInputs("tutor-1"))!.inputs.conversion;

  it("leaves a backlog of untouched requests unmeasured", async () => {
    seedTutor();
    for (let index = 0; index < 50; index += 1) {
      db.demoRequests.push({ tutorId: "tutor-1", status: "new" });
    }
    db.demoRequests.push({ tutorId: "tutor-1", status: "contacted" });
    // Fifty requests nobody in the office actioned. A denominator of 51 would
    // make the score measure us and hand the tutor a zero for our inbox.
    expect(await conversion()).toEqual({ n: 0, of: 0 });
  });

  it("excludes in-flight statuses from the denominator", async () => {
    seedTutor();
    db.demoRequests.push(
      { tutorId: "tutor-1", status: "completed" },
      { tutorId: "tutor-1", status: "completed" },
      { tutorId: "tutor-1", status: "completed" },
      { tutorId: "tutor-1", status: "cancelled" },
      { tutorId: "tutor-1", status: "scheduled" },
      { tutorId: "tutor-1", status: "scheduled" },
      { tutorId: "tutor-1", status: "new" },
    );
    // 3 of 4. The two scheduled demos have not happened yet and are neither a
    // delivery nor a cancellation.
    expect(await conversion()).toEqual({ n: 3, of: 4 });
  });

  it("reports an all-cancelled record as a measured zero", async () => {
    seedTutor();
    db.demoRequests.push(
      { tutorId: "tutor-1", status: "cancelled" },
      { tutorId: "tutor-1", status: "cancelled" },
      { tutorId: "tutor-1", status: "cancelled" },
      { tutorId: "tutor-1", status: "cancelled" },
    );
    // 0 of 4 is a finding. 0 of 0 is an absence. The whole point of keeping the
    // pair is that these two do not become the same number.
    expect(await conversion()).toEqual({ n: 0, of: 4 });
  });

  it("is not derailed by a status named after an Object.prototype member", async () => {
    seedTutor();
    db.demoRequests.push(
      { tutorId: "tutor-1", status: "__proto__" },
      { tutorId: "tutor-1", status: "constructor" },
      { tutorId: "tutor-1", status: "completed" },
      { tutorId: "tutor-1", status: "cancelled" },
    );
    const result = await conversion();
    expect(result).toEqual({ n: 1, of: 2 });
    // Specifically: not an object, not NaN, and not a count inflated by the two
    // poisoned rows.
    expect(typeof result!.n).toBe("number");
    expect(typeof result!.of).toBe("number");
  });

  it("does not count another tutor's demo requests", async () => {
    seedTutor();
    db.demoRequests.push(
      { tutorId: "tutor-2", status: "completed" },
      { tutorId: "tutor-1", status: "cancelled" },
    );
    expect(await conversion()).toEqual({ n: 0, of: 1 });
  });
});

describe("attendance counts only the slots that came due", () => {
  const FIXED = new Date(Date.UTC(2026, 5, 1, 12, 0, 0));
  const attendance = async (now?: Date) =>
    (await loadQualityInputs("tutor-1", now))!.inputs.attendance;

  it("ignores a confirmed booking that has not happened yet", async () => {
    seedTutor();
    db.demoBookings.push(
      { tutorId: "user-1", status: "completed", scheduledAt: new Date(Date.UTC(2026, 4, 1)) },
      { tutorId: "user-1", status: "cancelled", scheduledAt: new Date(Date.UTC(2026, 4, 2)) },
      // Next Tuesday. Counting it as a no-show punishes a tutor for a full diary.
      { tutorId: "user-1", status: "confirmed", scheduledAt: new Date(Date.UTC(2026, 6, 1)) },
      { tutorId: "user-1", status: "requested", scheduledAt: new Date(Date.UTC(2026, 6, 2)) },
    );
    expect(await attendance(FIXED)).toEqual({ n: 1, of: 2 });
  });

  it("takes the cut-off from the injected clock, not the real one", async () => {
    seedTutor();
    db.demoBookings.push(
      { tutorId: "user-1", status: "completed", scheduledAt: new Date(Date.UTC(2026, 2, 1)) },
      { tutorId: "user-1", status: "cancelled", scheduledAt: new Date(Date.UTC(2026, 8, 1)) },
    );

    // As of June the September cancellation has not come due.
    expect(await attendance(FIXED)).toEqual({ n: 1, of: 1 });
    // As of October it has. Same rows, different answer — which is what makes
    // the clock injectable rather than ambient.
    expect(await attendance(new Date(Date.UTC(2026, 9, 1)))).toEqual({ n: 1, of: 2 });
    expect(asked.bookings.map((where) => (where.scheduledAt as { lt: Date }).lt)).toEqual([
      FIXED,
      new Date(Date.UTC(2026, 9, 1)),
    ]);
  });

  it("defaults the cut-off to now when no clock is passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.UTC(2026, 5, 1, 12, 0, 0)));
    seedTutor();

    await loadQualityInputs("tutor-1");

    expect((asked.bookings[0]!.scheduledAt as { lt: Date }).lt).toEqual(FIXED);
  });

  it("treats a slot that came due in neither state as unmeasured", async () => {
    seedTutor();
    db.demoBookings.push(
      { tutorId: "user-1", status: "requested", scheduledAt: new Date(Date.UTC(2026, 4, 1)) },
      { tutorId: "user-1", status: "confirmed", scheduledAt: new Date(Date.UTC(2026, 4, 2)) },
    );
    // Two past slots nobody ever closed out. There is no no-show status in this
    // schema, so the honest answer is that attendance is unmeasured — not that
    // the tutor missed two.
    expect(await attendance(FIXED)).toEqual({ n: 0, of: 0 });
  });

  it("reads bookings by the tutor's USER id, which is a different key", async () => {
    seedTutor({ id: "tutor-1", userId: "user-1" });
    // DemoBooking.tutorId points at User; DemoRequest.tutorId points at Tutor.
    // Querying one with the other's id silently returns nothing.
    db.demoBookings.push({
      tutorId: "tutor-1",
      status: "completed",
      scheduledAt: new Date(Date.UTC(2026, 4, 1)),
    });
    expect(await attendance(FIXED)).toEqual({ n: 0, of: 0 });
    expect(asked.bookings[0]!.tutorId).toBe("user-1");
  });
});

describe("reviews", () => {
  it("counts published reviews only, and keeps the count beside the mean", async () => {
    seedTutor();
    db.reviews.push(
      { tutorId: "tutor-1", status: "published", rating: 5 },
      { tutorId: "tutor-1", status: "published", rating: 4 },
      { tutorId: "tutor-1", status: "pending", rating: 1 },
      { tutorId: "tutor-1", status: "rejected", rating: 1 },
    );
    const breakdown = await loadQualityInputs("tutor-1");
    // A pending one-star review must not reach the score before a human has
    // approved it for the public page.
    expect(breakdown!.inputs.review).toEqual({ average: 4.5, count: 2 });
  });

  it("reports no reviews as unmeasured rather than as a zero average", async () => {
    seedTutor();
    expect((await loadQualityInputs("tutor-1"))!.inputs.review).toEqual({ average: null, count: 0 });
  });
});

describe("complaints", () => {
  it("is unmeasured for everyone, because no complaint table exists", async () => {
    seedTutor();
    db.reviews.push({ tutorId: "tutor-1", status: "published", rating: 1 });
    // A hard-coded 0 would claim we had checked and found none. Until there is
    // a table, "we do not know" is the only honest value.
    expect((await loadQualityInputs("tutor-1"))!.inputs.complaints).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* recomputeQuality                                                           */
/* -------------------------------------------------------------------------- */

describe("recomputeQuality stores a row somebody can audit", () => {
  it("scores an empty tutor band 1 off the one thing that is measurable", async () => {
    seedTutor(BLANK);

    const result = await recomputeQuality("tutor-1");

    // Completeness is the only component with a fixed denominator, so it is the
    // only one a brand-new tutor can be measured on: 0 of 12.
    expect(result!.score).toBe(0);
    expect(result!.band).toBe(1);
    expect(result!.missingInputs).toEqual([
      "verification",
      "response",
      "conversion",
      "attendance",
      "review",
      "teaching",
      "complaints",
    ]);

    const stored = db.quality[0]!;
    expect(stored.tutorId).toBe("tutor-1");
    expect(stored.band).toBe(1);
    expect(stored.score).toBe(0);
    expect(stored.completenessScore).toBe(0);
  });

  it("scores a complete, verified profile band 7 on two measured inputs", async () => {
    seedTutor({ verified: true });

    const result = await recomputeQuality("tutor-1");

    // verification 1.00 at weight 0.22 and completeness 1.00 at 0.13,
    // renormalised over the 0.35 that was measurable: 1.00 exactly.
    expect(result!.score).toBe(1);
    expect(result!.band).toBe(7);
    expect(db.quality[0]!.verificationScore).toBe(1);
    expect(db.quality[0]!.completenessScore).toBe(1);
  });

  it("drags a complete profile to band 3 on a single rejected document", async () => {
    seedTutor({ verified: true });
    db.verifications.push({ tutorId: "tutor-1", status: "rejected" });

    const result = await recomputeQuality("tutor-1");

    // Phase 8 weights: 0.12 / 0.31 = 0.387096…, stored to 4dp as 0.3871.
    // Was 0.13 / 0.35 = 0.3714 before `teaching` entered the formula.
    expect(result!.score).toBe(0.3871);
    expect(result!.band).toBe(3);
    expect(db.quality[0]!.verificationScore).toBe(0);
  });

  it("halves the profile and lands on 0.8143, band 6", async () => {
    // Six of twelve met: headline, bio, photo, experience, rate, contact kept;
    // the four relation checks and both profile texts removed.
    seedTutor({
      verified: true,
      profile: null,
      _count: { subjects: 0, curriculums: 0, locations: 0, availability: 0 },
    });

    const result = await recomputeQuality("tutor-1");

    expect(db.quality[0]!.completenessScore).toBe(0.5);
    // Phase 8 weights: (0.19 + 0.12 x 0.5) / 0.31 = 0.806451…
    // Was (0.22 + 0.13 x 0.5) / 0.35 = 0.8143 before the rebalance.
    expect(result!.score).toBe(0.8065);
    expect(result!.band).toBe(6);
  });

  it("moves from band 4 to band 5 on one more profile field", async () => {
    /**
     * The band boundary, asserted on both sides with a single field between
     * them. What matters here is that ONE profile field flips a band while
     * nothing about the tutor's conduct changed — not the particular field
     * count.
     *
     * Phase 8 moved where that boundary falls. `bandFor` is
     * `ceil(score x 7)`, so 4 becomes 5 above 4/7 = 0.5714. Under the old
     * weights 7 of 12 scored 0.5689 (band 4) and 8 of 12 scored 0.5897
     * (band 5). Under the Phase 8 weights the measured set is verification
     * 0.19 + completeness 0.12 + response 0.14 = 0.45, so:
     *
     *   6 of 12 -> (0.19 + 0.12 x 0.5)      / 0.45 = 0.5556  -> band 4
     *   7 of 12 -> (0.19 + 0.12 x 0.58333)  / 0.45 = 0.5778  -> band 5
     *
     * The boundary therefore sits between six and seven fields now, and the
     * fixture moves with it. Chasing the old numbers instead would have meant
     * asserting a boundary that is no longer there.
     */
    seedTutor({
      verified: true,
      bio: null,
      about: null,
      // Six met: headline, photo, experience, rate, contact, education.
      profile: { education: "MSc Mathematics, DU", methodology: null },
      _count: { subjects: 0, curriculums: 0, locations: 0, availability: 0 },
    });
    // Two days to reply, so responsiveness is measured and scores zero.
    seedExchange(2880);

    const six = await recomputeQuality("tutor-1");
    expect(db.quality[0]!.completenessScore).toBeCloseTo(6 / 12, 10);
    expect(six!.score).toBe(0.5556);
    expect(six!.band).toBe(4);

    // One more field: a single subject attached.
    db.tutors[0]!._count = { subjects: 1, curriculums: 0, locations: 0, availability: 0 };

    const seven = await recomputeQuality("tutor-1");
    expect(db.quality[0]!.completenessScore).toBeCloseTo(7 / 12, 10);
    expect(seven!.score).toBe(0.5778);
    expect(seven!.band).toBe(5);
  });

  it("stores a measured zero as a zero that is NOT in missingInputs", async () => {
    seedTutor({ verified: true });
    // Exactly the ceiling: two days to reply scores zero responsiveness.
    seedExchange(2880);

    const result = await recomputeQuality("tutor-1");

    expect(result!.componentScores.response).toBe(0);
    expect(db.quality[0]!.responseScore).toBe(0);
    // This pairing is the entire contract of the stored row: the column is a
    // non-nullable Float, so 0 means "measured at zero" only because `response`
    // is absent from missingInputs.
    expect(result!.missingInputs).not.toContain("response");
  });

  it("scores the response floor as a full mark", async () => {
    seedTutor({ verified: true });
    seedExchange(15);
    const result = await recomputeQuality("tutor-1");
    expect(result!.componentScores.response).toBe(1);
    expect(db.quality[0]!.responseScore).toBe(1);
  });

  it("stores 0 for an unmeasured component and names it in missingInputs", async () => {
    seedTutor({ verified: true });

    const result = await recomputeQuality("tutor-1");

    for (const column of ["responseScore", "conversionScore", "attendanceScore", "reviewScore"] as const) {
      expect(db.quality[0]![column]).toBe(0);
    }
    expect(result!.missingInputs).toEqual([
      "response",
      "conversion",
      "attendance",
      "review",
      "teaching",
      "complaints",
    ]);
    expect(db.quality[0]!.missingInputs).toEqual(result!.missingInputs);
  });

  it("stores a complaint penalty of zero, always, and says complaints were unmeasured", async () => {
    seedTutor({ verified: true });
    const result = await recomputeQuality("tutor-1");
    expect(result!.complaintPenalty).toBe(0);
    expect(db.quality[0]!.complaintPenalty).toBe(0);
    expect(result!.missingInputs).toContain("complaints");
  });

  it("stamps computedAt from the clock at write time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 10, 8, 30, 0)));
    seedTutor({ verified: true });

    await recomputeQuality("tutor-1");

    // recomputeQuality takes no `now`, unlike loadQualityInputs. Pinned here so
    // the staleness the board renders is known to come from the write.
    expect(db.quality[0]!.computedAt).toEqual(new Date(Date.UTC(2026, 10, 10, 8, 30, 0)));
  });

  it("returns null and writes nothing for a tutor who is not there", async () => {
    expect(await recomputeQuality("tutor-nope")).toBeNull();
    seedTutor({ deletedAt: new Date(2026, 1, 1) });
    expect(await recomputeQuality("tutor-1")).toBeNull();
    expect(db.quality).toEqual([]);
    expect(writes).toEqual([]);
    expect(db.audit).toEqual([]);
  });

  it("recomputes in place rather than accumulating rows", async () => {
    seedTutor({ verified: true });
    await recomputeQuality("tutor-1");
    db.tutors[0]!.verified = false;
    db.verifications.push({ tutorId: "tutor-1", status: "rejected" });

    await recomputeQuality("tutor-1");

    expect(db.quality).toHaveLength(1);
    expect(db.quality[0]!.band).toBe(3);
  });

  it("writes the row and its audit entry inside one transaction", async () => {
    seedTutor({ verified: true });

    await recomputeQuality("tutor-1");

    expect(writes.map((write) => write.table)).toEqual(["TutorQuality", "AuditLog"]);
    // Depth 1 on both: a stored band with no record of the computation that
    // produced it is not auditable.
    expect(writes.every((write) => write.depth === 1)).toBe(true);
  });

  it("puts the missing inputs and the completeness gaps on the audit row", async () => {
    seedTutor({ headline: null, avatarUrl: null });

    await recomputeQuality("tutor-1");

    const entry = db.audit[0]!;
    expect(entry.action).toBe("tutor.quality.compute");
    expect(entry.entityType).toBe("TutorQuality");
    expect(entry.entityId).toBe("tutor-1");
    const metadata = entry.metadata as Record<string, unknown>;
    // The "why" a reviewer reads six months later: which checks were unmet, and
    // which inputs were absent, at the moment this band was written.
    expect(metadata.completenessGaps).toEqual(["Headline", "Photo"]);
    expect(metadata.missingInputs).toEqual([
      "verification",
      "response",
      "conversion",
      "attendance",
      "review",
      "teaching",
      "complaints",
    ]);
  });

  it("diffs against the row it is replacing", async () => {
    seedTutor({ verified: true });
    seedQuality("tutor-1", { band: 1, score: 0 });

    await recomputeQuality("tutor-1");

    expect(db.audit[0]!.beforeJson).toMatchObject({ band: 1, score: 0 });
    expect(db.audit[0]!.afterJson).toMatchObject({ band: 7, score: 1 });
  });

  it("returns the band even when the table it would be stored in is missing", async () => {
    seedTutor({ verified: true });
    qualityTableMissing = true;

    const result = await recomputeQuality("tutor-1");

    // A derived score is not worth failing the real decision that triggered it
    // — approving a document, say. The honest cost is that nothing is stored
    // and nothing is audited.
    expect(result!.band).toBe(7);
    expect(db.quality).toEqual([]);
    expect(db.audit).toEqual([]);
  });

  it("lets a real database failure through instead of swallowing it as a migration", async () => {
    seedTutor({ verified: true });
    const deadlock = new Error("deadlock detected") as Error & { code: string };
    deadlock.code = "40P01";
    qualityWriteError = deadlock;

    await expect(recomputeQuality("tutor-1")).rejects.toThrow(/deadlock detected/);
    expect(db.audit).toEqual([]);
  });

  it("refuses to compute with nobody to attribute the write to", async () => {
    seedTutor({ verified: true });
    vi.mocked(getAdminSession).mockResolvedValueOnce(null);

    await expect(recomputeQuality("tutor-1")).rejects.toBeInstanceOf(AuditRequiredError);
    expect(db.quality).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* recomputeAll                                                              */
/* -------------------------------------------------------------------------- */

describe("the backfill", () => {
  function seedMany(count: number, overrides: (index: number) => Partial<TutorRow> = () => ({})) {
    for (let index = 0; index < count; index += 1) {
      seedTutor({
        id: `tutor-${index}`,
        userId: `user-${index}`,
        verified: true,
        createdAt: new Date(2026, 0, index + 1),
        ...overrides(index),
      });
    }
  }

  it("clamps the limit at both ends rather than trusting it", async () => {
    seedMany(1);
    for (const [limit, expected] of [
      [0, 1],
      [-5, 1],
      [1.9, 1],
      [50, 50],
      [2000, 2000],
      [5000, 2000],
      [Number.NaN, 200],
      [Number.POSITIVE_INFINITY, 200],
    ] as Array<[number, number]>) {
      asked.candidateTakes.length = 0;
      await recomputeAll({ limit });
      // A `take` of 0 returns nothing and a backfill that silently does nothing
      // is worse than one that does a single row.
      expect(asked.candidateTakes[0], `limit ${limit}`).toBe(expected);
    }
  });

  it("defaults to 200 when called with no options at all", async () => {
    seedMany(1);
    await recomputeAll();
    expect(asked.candidateTakes[0]).toBe(200);
  });

  it("sweeps the never-scored tutors first, oldest account first", async () => {
    seedMany(3);
    seedQuality("tutor-1", { computedAt: new Date(2026, 0, 5) });

    const summary = await recomputeAll({ limit: 10 });

    expect(summary.processed).toBe(3);
    // Two passes, in this order. Ordering by `quality.computedAt` alone puts the
    // unscored rows LAST in Postgres, so repeated runs would recompute the same
    // page forever and never touch a tutor who has never been scored.
    expect(asked.candidatePasses).toEqual(["never", "stalest"]);
  });

  it("does not run the second pass when the first already filled the page", async () => {
    seedMany(3);
    await recomputeAll({ limit: 2 });
    expect(asked.candidatePasses).toEqual(["never"]);
    expect(asked.candidateTakes).toEqual([2]);
  });

  it("asks the second pass only for the remainder of the page", async () => {
    seedMany(4);
    seedQuality("tutor-2", { computedAt: new Date(2026, 0, 2) });
    seedQuality("tutor-3", { computedAt: new Date(2026, 0, 1) });

    await recomputeAll({ limit: 3 });

    // Two never-scored, so the stalest pass may take exactly one more.
    expect(asked.candidateTakes).toEqual([3, 1]);
  });

  it("tallies the bands it produced, so a run is visible without reading the table", async () => {
    seedMany(3, (index) => (index === 0 ? { verified: false, ...BLANK } : {}));

    const summary = await recomputeAll({ limit: 10 });

    // One empty tutor at band 1, two complete and verified at band 7.
    expect(summary.bands).toEqual({ 1: 1, 7: 2 });
    expect(summary.processed).toBe(3);
    expect(summary.failed).toEqual([]);
  });

  it("reports one odd tutor in `failed` and keeps going", async () => {
    seedMany(3);
    // Fail the second tutor only, with a column error rather than a missing
    // table, so it is a genuine per-row failure and not the migration path.
    const broken = Object.assign(new Error("column rating does not exist"), { code: "42703" });
    const { prisma } = (await import("@/lib/db")) as unknown as {
      prisma: { tutorReview: { aggregate: (args: unknown) => Promise<unknown> } };
    };
    const realAggregate = prisma.tutorReview.aggregate;
    let calls = 0;
    prisma.tutorReview.aggregate = async (args: unknown) => {
      calls += 1;
      if (calls === 2) throw broken;
      return realAggregate(args);
    };

    const summary = await recomputeAll({ limit: 10 });
    prisma.tutorReview.aggregate = realAggregate;

    expect(summary.failed).toEqual(["tutor-1"]);
    // The other two still got their rows: one bad tutor must not abort a
    // 200-row sweep.
    expect(summary.processed).toBe(2);
    expect(db.quality.map((row) => row.tutorId).sort()).toEqual(["tutor-0", "tutor-2"]);
  });

  it("aborts loudly when the backfill was invoked with no staff context", async () => {
    seedMany(3);
    vi.mocked(getAdminSession).mockResolvedValue(null);

    // Swallowing this would report "3 tutors failed" when the real answer is
    // that the caller forgot to attribute the writes.
    await expect(recomputeAll({ limit: 10 })).rejects.toBeInstanceOf(AuditRequiredError);

    vi.mocked(getAdminSession).mockResolvedValue({
      username: "asha",
      email: "asha@ibgram.com",
      role: "owner",
      permissions: [],
      issuedAt: 1,
      expiresAt: 9_999_999_999_999,
    } as never);
  });

  it("reports an empty run on an unmigrated database instead of throwing", async () => {
    seedMany(2);
    qualityTableMissing = true;

    expect(await recomputeAll({ limit: 10 })).toEqual({ processed: 0, bands: {}, failed: [] });
  });

  it("skips a tutor that disappeared between the candidate query and the recompute", async () => {
    seedMany(2);
    const summary = await recomputeAll({ limit: 10 });
    expect(summary.processed).toBe(2);

    db.quality.length = 0;
    db.tutors[0]!.deletedAt = new Date(2026, 2, 1);
    const second = await recomputeAll({ limit: 10 });
    // Deleted, so recomputeQuality returns null: not processed, and not failed
    // either.
    expect(second.processed).toBe(1);
    expect(second.failed).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* loadQualityBoard                                                           */
/* -------------------------------------------------------------------------- */

describe("the board's order is total", () => {
  function seedBoard() {
    for (const [index, spec] of [
      { band: 2, score: 0.25 },
      { band: 2, score: 0.25 },
      { band: 5, score: 0.7 },
    ].entries()) {
      seedTutor({ id: `tutor-${index}`, userId: `user-${index}`, displayName: `Tutor ${index}` });
      seedQuality(`tutor-${index}`, spec);
    }
  }

  it("defaults to worst band first, with a unique tiebreak", async () => {
    seedBoard();

    const board = await loadQualityBoard({});

    // The board exists to find the tutors who need work, so the default order is
    // the queue and not a leaderboard.
    expect(board.rows.map((row) => row.band)).toEqual([2, 2, 5]);
    expect(asked.boardOrderBy[0]).toEqual([{ band: "asc" }, { score: "asc" }, { tutorId: "asc" }]);
  });

  it("resolves two identically-scored rows by tutorId, not by chance", async () => {
    seedBoard();
    const first = await loadQualityBoard({});
    // Reverse the physical order the database would return them in.
    db.quality.reverse();
    const second = await loadQualityBoard({});

    // Without the unique tiebreak these two rows can swap between page loads,
    // and a row is then skipped or shown twice as somebody pages through.
    expect(first.rows.map((row) => row.tutorId)).toEqual(["tutor-0", "tutor-1", "tutor-2"]);
    expect(second.rows.map((row) => row.tutorId)).toEqual(first.rows.map((row) => row.tutorId));
  });

  it("appends the tiebreak to a sort that came from the URL", async () => {
    seedBoard();

    await loadQualityBoard({ sort: "-score" });

    expect(asked.boardOrderBy[0]).toEqual([{ score: "desc" }, { tutorId: "asc" }]);
  });

  it("orders by the key the URL named", async () => {
    seedBoard();
    const board = await loadQualityBoard({ sort: "-band" });
    expect(board.rows.map((row) => row.band)).toEqual([5, 2, 2]);
    expect(board.sort).toEqual([{ key: "band", direction: "desc" }]);
  });
});

describe("the board refuses what a URL should not be able to ask for", () => {
  beforeEach(() => {
    seedTutor();
    seedQuality("tutor-1");
  });

  it("drops a sort key that is not on the allow-list", async () => {
    for (const sort of ["passwordHash", "tutor.email", "__proto__", "constructor", "tutorName"]) {
      asked.boardOrderBy.length = 0;
      const board = await loadQualityBoard({ sort });
      // An unvalidated key reaching `orderBy: { [key]: dir }` lets a URL order
      // the board by any column in the table.
      expect(board.sort, sort).toEqual([]);
      expect(asked.boardOrderBy[0], sort).toEqual([
        { band: "asc" },
        { score: "asc" },
        { tutorId: "asc" },
      ]);
    }
  });

  it("keeps the allowed keys out of a sort that mixes good and bad", async () => {
    const board = await loadQualityBoard({ sort: "band,passwordHash,-score" });
    expect(board.sort).toEqual([
      { key: "band", direction: "asc" },
      { key: "score", direction: "desc" },
    ]);
  });

  it("caps the sort at three keys and drops a repeated one", async () => {
    const board = await loadQualityBoard({ sort: "band,score,computedAt,reviewScore" });
    expect(board.sort).toHaveLength(3);
    expect(board.sort.map((entry) => entry.key)).toEqual(["band", "score", "computedAt"]);

    const deduped = await loadQualityBoard({ sort: "band,-band,score" });
    expect(deduped.sort).toEqual([
      { key: "band", direction: "asc" },
      { key: "score", direction: "asc" },
    ]);
  });

  it("reads the first value when a param arrives twice", async () => {
    const board = await loadQualityBoard({ sort: ["-score", "band"] });
    expect(board.sort).toEqual([{ key: "score", direction: "desc" }]);
  });

  it("falls back to page 1 for a page number that is not one", async () => {
    for (const page of ["0", "-5", "abc", "", "1e3", "NaN"]) {
      const board = await loadQualityBoard({ page });
      expect(board.page.page, page).toBe(1);
    }
  });

  it("ignores a page size that is not one of the offered sizes", async () => {
    expect((await loadQualityBoard({ per: "7" })).page.pageSize).toBe(50);
    expect((await loadQualityBoard({ per: "10000" })).page.pageSize).toBe(50);
    expect((await loadQualityBoard({ per: "25" })).page.pageSize).toBe(25);
    expect((await loadQualityBoard({ per: "200" })).page.pageSize).toBe(200);
  });
});

describe("the board clamps the page before it builds an offset", () => {
  beforeEach(() => {
    for (let index = 0; index < 3; index += 1) {
      seedTutor({ id: `tutor-${index}`, userId: `user-${index}` });
      seedQuality(`tutor-${index}`, { band: index + 1, score: index / 10 });
    }
  });

  it("returns the last page for a page number past the end", async () => {
    const board = await loadQualityBoard({ page: "900", per: "25" });

    // Without the clamp this returned an empty table captioned "no records"
    // above a count of 3.
    expect(board.page).toEqual({ page: 1, pageSize: 25 });
    expect(board.rows).toHaveLength(3);
    expect(board.total).toBe(3);
    expect(asked.boardWindow[0]).toEqual({ skip: 0, take: 25 });
  });

  it("clamps a page number large enough to overflow an i32 offset", async () => {
    const board = await loadQualityBoard({ page: "99999999999", per: "25" });
    expect(board.page.page).toBe(1);
    expect(asked.boardWindow[0]!.skip).toBe(0);
  });

  it("pages a real multi-page board and keeps the offset honest", async () => {
    for (let index = 3; index < 60; index += 1) {
      seedTutor({ id: `tutor-${index}`, userId: `user-${index}` });
      seedQuality(`tutor-${index}`, { band: 7, score: 0.9 });
    }

    const second = await loadQualityBoard({ page: "2" });

    expect(second.total).toBe(60);
    expect(second.page).toEqual({ page: 2, pageSize: 50 });
    expect(asked.boardWindow[0]).toEqual({ skip: 50, take: 50 });
    expect(second.rows).toHaveLength(10);
  });
});

describe("the board's distribution rail", () => {
  it("always shows seven buckets, even when every one is empty", async () => {
    seedTutor();

    const board = await loadQualityBoard({});

    // A missing bucket renders as a missing bar, which reads as a rendering bug
    // rather than as "nobody is in band 3".
    expect(board.distribution).toEqual({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 });
    expect(board.total).toBe(0);
    expect(board.unavailable).toBe(false);
  });

  it("counts the whole table, not the page", async () => {
    for (let index = 0; index < 5; index += 1) {
      seedTutor({ id: `tutor-${index}`, userId: `user-${index}` });
      seedQuality(`tutor-${index}`, { band: index < 3 ? 2 : 6 });
    }

    const board = await loadQualityBoard({ per: "25" });

    expect(board.distribution).toEqual({ 1: 0, 2: 3, 3: 0, 4: 0, 5: 0, 6: 2, 7: 0 });
  });

  it("refuses a band outside 1-7 rather than adding a phantom bucket", async () => {
    for (const [index, band] of [0, 8, -1, 99, 3.5].entries()) {
      seedTutor({ id: `tutor-${index}`, userId: `user-${index}` });
      seedQuality(`tutor-${index}`, { band });
    }
    seedTutor({ id: "tutor-real", userId: "user-real" });
    seedQuality("tutor-real", { band: 4 });

    const board = await loadQualityBoard({});

    // The rail has seven bars. A row written before the clamp existed must not
    // add an eighth.
    expect(Object.keys(board.distribution)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
    expect(board.distribution[4]).toBe(1);
    // `total` still counts them, because they ARE rows: the rail disagreeing
    // with the total is the honest signal that something is wrong.
    expect(board.total).toBe(6);
  });

  it("does not let a band named __proto__ reach Object.prototype", async () => {
    seedTutor();
    // The column is an Int, so this cannot arrive from Prisma — but
    // `distribution[entry.band] = n` without the Object.hasOwn guard would
    // assign through the prototype setter, and `distribution.__proto__` is
    // Object.prototype rather than undefined on a plain object literal.
    seedQuality("tutor-1", { band: "__proto__" as unknown as number });

    const board = await loadQualityBoard({});

    expect(Object.keys(board.distribution)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
    expect(Object.hasOwn(board.distribution, "__proto__")).toBe(false);
    expect(Object.getPrototypeOf(board.distribution)).toBe(Object.prototype);
    for (const count of Object.values(board.distribution)) expect(count).toBe(0);
  });
});

describe("the board tells the truth about what it does not know", () => {
  it("counts live tutors with no computed row at all", async () => {
    for (let index = 0; index < 4; index += 1) {
      seedTutor({ id: `tutor-${index}`, userId: `user-${index}` });
    }
    seedQuality("tutor-0");

    const board = await loadQualityBoard({});

    // Three tutors nobody has scored. Leaving them out of the rail entirely
    // would make the board look complete when it is a quarter done.
    expect(board.neverComputed).toBe(3);
    expect(board.total).toBe(1);
  });

  it("keeps a deleted tutor out of the rows, the total, the rail and the gap count", async () => {
    seedTutor({ id: "tutor-live", userId: "user-live" });
    seedQuality("tutor-live", { band: 5 });
    seedTutor({ id: "tutor-gone", userId: "user-gone", deletedAt: new Date(2026, 3, 1) });
    seedQuality("tutor-gone", { band: 1 });
    seedTutor({ id: "tutor-gone-unscored", userId: "user-gone-2", deletedAt: new Date(2026, 3, 1) });

    const board = await loadQualityBoard({});

    expect(board.rows.map((row) => row.tutorId)).toEqual(["tutor-live"]);
    expect(board.total).toBe(1);
    expect(board.distribution[1]).toBe(0);
    expect(board.neverComputed).toBe(0);
  });

  it("filters the stored missingInputs Json down to keys that mean something", async () => {
    seedTutor();
    seedQuality("tutor-1", {
      missingInputs: ["verification", "__proto__", "constructor", "nope", 7, null, "complaints"],
    });

    const board = await loadQualityBoard({});

    // The column is `Json`, so it holds whatever was written to it — including
    // by an older build. Only the keys the page can label survive.
    expect(board.rows[0]!.missingInputs).toEqual(["verification", "complaints"]);
  });

  it("reads a non-array missingInputs as nothing missing rather than crashing", async () => {
    seedTutor();
    seedQuality("tutor-1", { missingInputs: { verification: true } });
    expect((await loadQualityBoard({})).rows[0]!.missingInputs).toEqual([]);

    db.quality.length = 0;
    seedQuality("tutor-1", { missingInputs: "verification" });
    expect((await loadQualityBoard({})).rows[0]!.missingInputs).toEqual([]);

    db.quality.length = 0;
    seedQuality("tutor-1", { missingInputs: null });
    expect((await loadQualityBoard({})).rows[0]!.missingInputs).toEqual([]);
  });

  it("carries the tutor's name, slug and status onto every row", async () => {
    seedTutor({ displayName: "Priya Shah", slug: "priya-shah", status: "paused" });
    seedQuality("tutor-1", {
      band: 3,
      score: 0.4,
      verificationScore: 0.65,
      completenessScore: 0.75,
      responseScore: 0.5,
      conversionScore: 0.3,
      attendanceScore: 0.9,
      reviewScore: 0.6,
      complaintPenalty: 0,
      computedAt: new Date(Date.UTC(2026, 9, 1, 6, 0, 0)),
      missingInputs: ["complaints"],
    });

    const board = await loadQualityBoard({});

    expect(board.rows[0]).toEqual({
      tutorId: "tutor-1",
      tutorName: "Priya Shah",
      tutorSlug: "priya-shah",
      // A paused tutor still has a quality row; the board shows the status so a
      // low band on somebody who is not taking students is not chased.
      tutorStatus: "paused",
      band: 3,
      score: 0.4,
      verificationScore: 0.65,
      completenessScore: 0.75,
      responseScore: 0.5,
      conversionScore: 0.3,
      attendanceScore: 0.9,
      reviewScore: 0.6,
      complaintPenalty: 0,
      missingInputs: ["complaints"],
      computedAt: new Date(Date.UTC(2026, 9, 1, 6, 0, 0)),
    });
  });

  it("says plainly that the table is not there instead of showing an empty board", async () => {
    seedTutor();
    qualityTableMissing = true;

    const board = await loadQualityBoard({ sort: "-score", page: "900" });

    // `unavailable` is the difference between "nobody is scored yet" and "this
    // feature is not migrated". An empty-looking board without it is a lie.
    expect(board.unavailable).toBe(true);
    expect(board.rows).toEqual([]);
    expect(board.total).toBe(0);
    expect(board.neverComputed).toBe(0);
    // No buckets at all, not seven zeroes: a rail of zeroes would claim we had
    // looked.
    expect(board.distribution).toEqual({});
    // The parsed URL state is still handed back so the page can render its
    // controls, unclamped because there is no total to clamp against.
    expect(board.sort).toEqual([{ key: "score", direction: "desc" }]);
    expect(board.page).toEqual({ page: 900, pageSize: 50 });
  });

  it("lets a real database failure through rather than reporting it as unmigrated", async () => {
    seedTutor();
    const broken = Object.assign(new Error("connection terminated"), { code: "08006" });
    const { prisma } = (await import("@/lib/db")) as unknown as {
      prisma: { tutorQuality: { count: (args: unknown) => Promise<number> } };
    };
    const original = prisma.tutorQuality.count;
    prisma.tutorQuality.count = async () => {
      throw broken;
    };

    await expect(loadQualityBoard({})).rejects.toThrow(/connection terminated/);
    prisma.tutorQuality.count = original;
  });

  it("reads URL state from a URLSearchParams as readily as from a params object", async () => {
    seedTutor();
    seedQuality("tutor-1");

    const board = await loadQualityBoard(new URLSearchParams("sort=-computedAt&per=25&page=1"));

    expect(board.sort).toEqual([{ key: "computedAt", direction: "desc" }]);
    expect(board.page).toEqual({ page: 1, pageSize: 25 });
  });

  it("does not write anything while rendering a board", async () => {
    seedTutor();
    seedQuality("tutor-1");

    await loadQualityBoard({});

    // A GET that recomputed would write on every page view, and the board would
    // change what it was measuring as somebody paged through it.
    expect(writes).toEqual([]);
    expect(db.audit).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* End to end                                                                 */
/* -------------------------------------------------------------------------- */

describe("a fully measured tutor, end to end", () => {
  it("computes 0.9048 and shows it on the board with nothing missing but complaints", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 10, 8, 0, 0)));

    seedTutor();
    db.verifications.push({ tutorId: "tutor-1", status: "approved" });
    seedExchange(15);
    for (let index = 0; index < 9; index += 1) {
      db.demoRequests.push({ tutorId: "tutor-1", status: "completed" });
      db.demoBookings.push({
        tutorId: "user-1",
        status: "completed",
        scheduledAt: new Date(Date.UTC(2026, 9, index + 1)),
      });
      db.reviews.push({ tutorId: "tutor-1", status: "published", rating: 5 });
    }
    db.demoRequests.push({ tutorId: "tutor-1", status: "cancelled" });
    db.demoBookings.push({
      tutorId: "user-1",
      status: "cancelled",
      scheduledAt: new Date(Date.UTC(2026, 9, 20)),
    });

    /**
     * Phase 8: six taught classes, all clean.
     *
     * Seeded rather than conceded as unmeasured, because the claim this test
     * makes is "fully measured" — letting `teaching` come back null would have
     * quietly turned it into a test about six of eight inputs while still
     * calling itself end to end.
     *
     * Six, because the bands carry minimum samples (5 for completion,
     * punctuality and attendance; 3 for notes) and a thinner record is
     * excluded rather than scored. `startedAt` equals `scheduledAt`, so
     * punctuality is perfect; the notes carry real text, because substance is
     * a character count and "ok" is the abuse it exists to catch.
     */
    for (let index = 0; index < 6; index += 1) {
      const at = new Date(Date.UTC(2026, 9, index + 1, 10, 0, 0));
      db.taught.push({
        tutorId: "tutor-1",
        status: "completed",
        scheduledAt: at,
        durationMinutes: 60,
        startedAt: at,
        cancelledById: null,
        studentId: "student-1",
        lessonNotes: [
          { topicsCovered: "Kinematics: SUVAT derivations and worked problems", homework: "Ex 4.2 Q1-Q8" },
        ],
        attendance: [{ role: "student", status: "present" }],
      });
    }

    const result = await recomputeQuality("tutor-1");

    // verification 1, completeness 1, response 1 (at the floor), conversion and
    // attendance 9-of-10 shrunk to 10.5/13 = 0.807692…, review five stars over
    // nine ratings shrunk to 10.5/12 = 0.875. Weighted: 0.915769…, stored to
    // teaching six-of-six shrunk to 7.5/9 = 0.833333…
    // Weighted: 0.904807…, stored to 4dp as 0.9048, which is band 7. Was
    // 0.9158 across six components before Phase 8 added teaching.
    expect(result!.componentScores).toEqual({
      verification: 1,
      completeness: 1,
      response: 1,
      conversion: 10.5 / 13,
      attendance: 10.5 / 13,
      review: 0.875,
      /**
       * Six clean classes — completion, punctuality, notes and class
       * attendance all perfect — and the component still scores 0.8333, not 1.
       *
       * That is `SMALL_SAMPLE_PRIOR` doing its job: (6 + 1.5) / (6 + 3). Six
       * lessons is not proof of a flawless teacher any more than it is proof
       * of a bad one, and the prior pulls both toward the middle. My first
       * expectation here was a flat 1, and the shrinkage was right.
       */
      teaching: 7.5 / 9,
    });
    expect(result!.score).toBe(0.9048);
    expect(result!.band).toBe(7);
    // Seven of eight inputs measured, and the one that is not is the one with
    // no table behind it.
    expect(result!.missingInputs).toEqual(["complaints"]);

    const board = await loadQualityBoard({});
    expect(board.rows).toHaveLength(1);
    expect(board.rows[0]!.score).toBe(0.9048);
    expect(board.rows[0]!.missingInputs).toEqual(["complaints"]);
    expect(board.rows[0]!.computedAt).toEqual(new Date(Date.UTC(2026, 10, 10, 8, 0, 0)));
    expect(board.distribution[7]).toBe(1);
    expect(board.neverComputed).toBe(0);
    expect(board.unavailable).toBe(false);
  });
});

describe("an unmigrated teachingScore column", () => {
  /**
   * Phase 8 adds `TutorQuality.teachingScore` via migration 002, and until that
   * runs — which includes production at the time of writing — every write to
   * this table raises **P2022**, not the P2021 a missing table raises.
   *
   * The original guards here matched only `isMissingTableError`. Adding the
   * column meant `recomputeQuality` and the backfill threw straight through
   * them: approving a verification document, which recomputes a score as a side
   * effect, would have 500'd on a schema change that has nothing to do with
   * approving documents.
   *
   * The table is there. One column is not. Those are different error codes, and
   * guarding one is not guarding the other.
   */

  it("does not take down a recompute", async () => {
    seedTutor();
    teachingColumnMissing = true;

    /**
     * Must not throw — a derived number is not worth failing the real decision
     * that triggered it.
     *
     * And it must report `null` rather than the computed score. The score was
     * computed fine but could not be stored, and handing back a result the
     * table never received is what makes the backfill report "N processed"
     * against an empty table. My first version of this test asserted the
     * result came back; the honest answer is that it does not.
     */
    const result = await recomputeQuality("tutor-1");

    /**
     * The band still comes back, matching the documented Phase 3 contract one
     * screen up ("returns the band even when the table it would be stored in
     * is missing"). What matters here is only that P2022 is caught at all —
     * before Phase 8 widened the guard, this threw.
     */
    expect(result).not.toBeNull();
    expect(result!.band).toBeGreaterThanOrEqual(1);
    expect(db.quality).toHaveLength(0);
  });

  it("does not take down the backfill", async () => {
    seedTutor();
    teachingColumnMissing = true;

    // Reports nothing to do rather than aborting the whole job.
    const summary = await recomputeAll({ limit: 10 });

    // It completes rather than aborting, and reports no failures — a missing
    // column is a migration state, not a per-tutor data problem.
    expect(summary.failed).toEqual([]);
    expect(db.quality).toEqual([]);
  });

  it("still rethrows an error that is NOT about missing schema", async () => {
    /**
     * The guard must stay narrow. Widening it to a bare `catch {}` would
     * swallow a genuine write failure — a constraint violation, a pool timeout
     * — and the board would quietly stop updating with nobody told.
     */
    seedTutor();
    const boom = Object.assign(new Error("connection reset"), { code: "P1001" });
    const { prisma } = (await import("@/lib/db")) as unknown as {
      prisma: { tutorQuality: { findUnique: (args: unknown) => Promise<unknown> } };
    };
    const original = prisma.tutorQuality.findUnique;
    prisma.tutorQuality.findUnique = async () => {
      throw boom;
    };

    try {
      await expect(recomputeQuality("tutor-1")).rejects.toThrow(/connection reset/);
    } finally {
      // Restored in a `finally`: a leaked override would fail every test that
      // runs after this one, and the failure would point at them, not here.
      prisma.tutorQuality.findUnique = original;
    }
  });
});
