import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Assembling one tutor out of fifteen tables.
 *
 * The properties worth asserting are the ones that decide whether this page is
 * usable at all:
 *
 *   - **Sections fan out.** Every section's query is issued while the slowest
 *     one is still pending, so the record costs the slowest query and not the
 *     sum of all of them.
 *   - **A broken section is one broken panel.** One query throwing must leave
 *     the other fourteen sections loaded; a 360° record that 500s over one
 *     panel shows nothing at all.
 *   - **"Not migrated yet" is not an incident.** The Phase 3 tables ship before
 *     their migration runs, so a missing table reads as pending.
 *   - **PII does not leak.** A viewer who may not read contact details gets the
 *     masked string and no real value anywhere in the payload.
 *   - **A missing tutor is null**, not a throw — the page turns that into a 404.
 */

/* -------------------------------------------------------------------------- */
/* A Prisma mock that can be told to fail, or to hang                         */
/* -------------------------------------------------------------------------- */

type Plan = Record<string, unknown>;

const calls: string[] = [];
const args: Record<string, unknown[]> = {};
let plan: Plan = {};

const DEFAULTS: Record<string, unknown> = {
  findMany: [],
  findFirst: null,
  findUnique: null,
  groupBy: [],
  count: 0,
  aggregate: { _sum: { amount: null }, _max: { paidAt: null }, _avg: { rating: null } },
};

function method(model: string, name: string) {
  const key = `${model}.${name}`;
  return vi.fn(async (callArgs: unknown) => {
    calls.push(key);
    (args[key] ??= []).push(callArgs);
    // Object.hasOwn so a plan entry explicitly set to null or undefined still
    // wins over the default.
    const planned = Object.hasOwn(plan, key) ? plan[key] : undefined;
    if (planned instanceof Error) throw planned;
    if (typeof planned === "function") return (planned as (a: unknown) => unknown)(callArgs);
    if (planned !== undefined) return planned;
    return DEFAULTS[name];
  });
}

function delegate(model: string) {
  return {
    findMany: method(model, "findMany"),
    findFirst: method(model, "findFirst"),
    findUnique: method(model, "findUnique"),
    groupBy: method(model, "groupBy"),
    count: method(model, "count"),
    aggregate: method(model, "aggregate"),
  };
}

const MODELS = [
  "tutor",
  "tutorProfile",
  "tutorSubject",
  "tutorCurriculum",
  "tutorLocation",
  "tutorAvailability",
  "tutorAsset",
  "tutorReview",
  "tutorReachPage",
  "tutorVerification",
  "tutorQuality",
  "demoRequest",
  "demoBooking",
  "payment",
  "conversation",
  "message",
  "auditLog",
  // Item 31: the class register, payout statements and page views.
  "teachingSession",
  "payout",
  "activityLog",
  // The names behind those page views.
  "user",
] as const;

vi.mock("@/lib/db", () => ({
  prisma: Object.fromEntries(MODELS.map((model) => [model, delegate(model)])),
  default: {},
}));

let showContact = false;

let showMoney = true;

let showRates = true;

vi.mock("../access", async (importOriginal) => ({
  // isMissingTableError is the REAL one: it is the predicate under test when a
  // section reads a table the migration has not created, and a copy of it here
  // would keep passing after the original changed.
  ...(await importOriginal<typeof import("../access")>()),
  canSeeContactDetails: vi.fn(async () => showContact),
  // `money.view` gates the earnings section, which declines to query
  // without it. The real `can` reads cookies and cannot run here.
  can: vi.fn(async (capability: string) =>
    capability === "money.view" ? showMoney : capability === "money.rates" ? showRates : true,
  ),
}));

const { loadTutor360, isSectionError } = await import("../tutor-360");

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const NOW = new Date("2026-11-10T09:00:00.000Z");

const TUTOR = {
  id: "tutor_1",
  slug: "priya-menon",
  userId: "user_1",
  displayName: "Priya Menon",
  email: "priya.menon@gmail.com",
  phone: "+91 98765 43210",
  status: "active",
  headline: "IB DP Maths AA HL",
  bio: "Twelve years of DP Maths.",
  about: null,
  experienceYears: 12,
  rating: 4.8,
  reviewCount: 31,
  hourlyRate: "2500",
  currency: "INR",
  avatarUrl: null,
  verified: true,
  approved: true,
  createdAt: new Date("2024-02-01T00:00:00.000Z"),
  updatedAt: new Date("2026-11-01T00:00:00.000Z"),
  deletedAt: null,
  owner: { username: "priya" },
};

const SECTION_KEYS = [
  "profile",
  "subjects",
  "curriculums",
  "locations",
  "availability",
  "assets",
  "reviews",
  "visibility",
  "verification",
  "quality",
  "students",
  "sessions",
  "classes",
  "earnings",
  "payouts",
  "threads",
  "activity",
  "audit",
] as const;

beforeEach(() => {
  // Reset with the rest of the fixture state: a spec that withholds
  // `money.view` must not leave the next one blind to payments.
  showMoney = true;
  showRates = true;
  calls.length = 0;
  for (const key of Object.keys(args)) delete args[key];
  plan = { "tutor.findFirst": TUTOR };
  showContact = false;
});

/* -------------------------------------------------------------------------- */

describe("loadTutor360 — the record itself", () => {
  it("returns null for a tutor that does not exist, rather than throwing", async () => {
    plan = { "tutor.findFirst": null };
    await expect(loadTutor360("nope", NOW)).resolves.toBeNull();
  });

  it("returns null for a blank id without going near the database", async () => {
    await expect(loadTutor360("   ", NOW)).resolves.toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("resolves by id or by slug, so a slug in the URL still opens the record", async () => {
    await loadTutor360("priya-menon", NOW);
    const where = (args["tutor.findFirst"]![0] as { where: { OR: unknown[] } }).where;
    expect(where.OR).toEqual([{ id: "priya-menon" }, { slug: "priya-menon" }]);
  });

  it("loads a soft-deleted tutor rather than hiding it — the recovery window needs it", async () => {
    plan["tutor.findFirst"] = { ...TUTOR, deletedAt: new Date("2026-11-05T00:00:00.000Z") };
    const record = (await loadTutor360("tutor_1", NOW))!;
    expect(record.publicState).toBe("deleted");
    expect(record.deletedAt).not.toBeNull();
  });

  it("reports the public state the tutor's own dashboard would show", async () => {
    plan["tutor.findFirst"] = { ...TUTOR, approved: false };
    expect((await loadTutor360("tutor_1", NOW))!.publicState).toBe("pending");

    plan["tutor.findFirst"] = { ...TUTOR, status: "paused" };
    expect((await loadTutor360("tutor_1", NOW))!.publicState).toBe("hidden");

    plan["tutor.findFirst"] = TUTOR;
    const live = (await loadTutor360("tutor_1", NOW))!;
    expect(live.publicState).toBe("live");
    expect(live.publicPath).toBe("/tutor/priya-menon");
  });

  it("hands a Decimal over as a plain number, so a client component can hold it", async () => {
    const record = (await loadTutor360("tutor_1", NOW))!;
    expect(record.hourlyRate).toBe(2500);
  });

  it("neither reads nor returns the rate without money.rates", async () => {
    showRates = false;
    showMoney = false;
    // As Prisma answers a select that left the columns out.
    const { hourlyRate: _rate, currency: _currency, ...withoutRate } = TUTOR;
    plan["tutor.findFirst"] = withoutRate;

    const record = (await loadTutor360("tutor_1", NOW))!;

    const select = (args["tutor.findFirst"]![0] as { select: Record<string, unknown> }).select;
    expect(select).toMatchObject({ hourlyRate: false, currency: false });
    expect(record).not.toHaveProperty("hourlyRate");
    expect(record).not.toHaveProperty("currency");
    expect(JSON.stringify(record)).not.toContain("2500");
  });
});

describe("loadTutor360 — sections load independently", () => {
  it("issues every section's query while the slowest one is still pending", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    plan["tutorSubject.findMany"] = async () => {
      await gate;
      return [];
    };

    const pending = loadTutor360("tutor_1", NOW);
    // Flush the microtask queue without resolving the gate: whatever has been
    // called by now was called in parallel with the hanging query.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(calls).toContain("tutorSubject.findMany");
    expect(calls).toContain("auditLog.findMany");
    expect(calls).toContain("payment.aggregate");
    expect(calls).toContain("tutorVerification.findMany");

    release();
    const record = await pending;
    expect(record!.sections.subjects.ok).toBe(true);
  });

  it("keeps the other fourteen sections when one query throws", async () => {
    plan["tutorVerification.findMany"] = new Error("connection reset by peer");

    const record = (await loadTutor360("tutor_1", NOW))!;
    expect(record).not.toBeNull();

    const verification = record.sections.verification;
    expect(isSectionError(verification)).toBe(true);
    if (isSectionError(verification)) {
      expect(verification.pending).toBe(false);
      expect(verification.error).toContain("connection reset");
    }

    for (const key of SECTION_KEYS) {
      if (key === "verification") continue;
      expect(record.sections[key].ok, `${key} should still have loaded`).toBe(true);
    }
  });

  it("survives every single section failing, one at a time", async () => {
    // Each section gets its own turn at failing, because a shared try/catch
    // around the fan-out would pass the test above and fail this one.
    const failures: Record<string, string> = {
      profile: "tutorProfile.findUnique",
      subjects: "tutorSubject.findMany",
      curriculums: "tutorCurriculum.findMany",
      locations: "tutorLocation.findMany",
      availability: "tutorAvailability.findMany",
      assets: "tutorAsset.findMany",
      reviews: "tutorReview.findMany",
      verification: "tutorVerification.findMany",
      quality: "tutorQuality.findUnique",
      students: "demoRequest.findMany",
      sessions: "demoBooking.findMany",
      classes: "teachingSession.findMany",
      earnings: "payment.aggregate",
      payouts: "payout.findMany",
      threads: "conversation.findMany",
      activity: "activityLog.findMany",
      audit: "auditLog.findMany",
    };

    for (const [sectionKey, call] of Object.entries(failures)) {
      plan = { "tutor.findFirst": TUTOR, [call]: new Error(`${call} is down`) };
      const record = await loadTutor360("tutor_1", NOW);
      expect(record, `${sectionKey} failing must not null the record`).not.toBeNull();
      expect(
        record!.sections[sectionKey as (typeof SECTION_KEYS)[number]].ok,
        `${sectionKey} should be an error marker`,
      ).toBe(false);
    }
  });

  it("calls a missing table pending, not broken — the Phase 3 migration has not run", async () => {
    const missing = Object.assign(new Error('relation "TutorQuality" does not exist'), {
      code: "P2021",
    });
    plan["tutorQuality.findUnique"] = missing;

    const record = (await loadTutor360("tutor_1", NOW))!;
    const quality = record.sections.quality;
    expect(isSectionError(quality)).toBe(true);
    if (isSectionError(quality)) {
      expect(quality.pending).toBe(true);
      expect(quality.error).toContain("migration");
    }
  });

  it("does not fail the record when the identity row is fine but everything else is down", async () => {
    plan = { "tutor.findFirst": TUTOR };
    for (const call of [
      "tutorProfile.findUnique",
      "tutorSubject.findMany",
      "tutorCurriculum.findMany",
      "tutorLocation.findMany",
      "tutorAvailability.findMany",
      "tutorAsset.findMany",
      "tutorReview.findMany",
      "tutorReachPage.findMany",
      "tutorVerification.findMany",
      "tutorQuality.findUnique",
      "demoRequest.findMany",
      "demoBooking.findMany",
      "teachingSession.findMany",
      "payment.aggregate",
      "payout.findMany",
      "conversation.findMany",
      "activityLog.findMany",
      "auditLog.findMany",
    ]) {
      plan[call] = new Error("everything is down");
    }

    const record = await loadTutor360("tutor_1", NOW);
    expect(record).not.toBeNull();
    expect(record!.name).toBe("Priya Menon");
    expect(SECTION_KEYS.every((key) => record!.sections[key].ok === false)).toBe(true);
  });

  it("propagates a failure of the identity query, so the page can say the database is down", async () => {
    plan["tutor.findFirst"] = new Error("ECONNREFUSED");
    await expect(loadTutor360("tutor_1", NOW)).rejects.toThrow("ECONNREFUSED");
  });
});

describe("loadTutor360 — PII", () => {
  const STUDENT = {
    studentId: "student_1",
    status: "new",
    createdAt: new Date("2026-10-01T00:00:00.000Z"),
    student: {
      id: "student_1",
      firstName: "Aarav",
      lastName: "Sharma",
      username: "aarav",
      email: "aarav.sharma@gmail.com",
    },
  };

  beforeEach(() => {
    plan["demoRequest.findMany"] = [STUDENT];
    plan["payment.findMany"] = [
      {
        id: "pay_1",
        orderId: "order_ABC123",
        status: "paid",
        amount: "5000",
        currency: "INR",
        customerName: "Meera Iyer",
        paidAt: new Date("2026-11-02T00:00:00.000Z"),
        createdAt: new Date("2026-11-02T00:00:00.000Z"),
      },
    ];
  });

  it("masks the tutor's own contact details and withholds the real value", async () => {
    showContact = false;
    const record = (await loadTutor360("tutor_1", NOW))!;

    expect(record.showContact).toBe(false);
    expect(record.email.value).toBeNull();
    expect(record.phone.value).toBeNull();
    expect(record.email.masked).not.toContain("priya.menon");
    expect(record.email.masked).toContain("@gmail.com");
    expect(record.phone.masked).not.toContain("98765");
    // The whole payload, not just the two fields: a real value smuggled into
    // some other section is the leak this assertion exists to catch.
    expect(JSON.stringify(record)).not.toContain("priya.menon@gmail.com");
    expect(JSON.stringify(record)).not.toContain("9876543210");
  });

  it("masks every student, payer and thread name for the same viewer", async () => {
    showContact = false;
    const record = (await loadTutor360("tutor_1", NOW))!;

    const students = record.sections.students;
    expect(students.ok).toBe(true);
    if (students.ok) {
      expect(students.data.rows[0]!.name.value).toBeNull();
      expect(students.data.rows[0]!.email.value).toBeNull();
      expect(students.data.rows[0]!.email.masked).toContain("@gmail.com");
    }

    const earnings = record.sections.earnings;
    if (earnings.ok) expect(earnings.data.rows[0]!.customer.value).toBeNull();

    expect(JSON.stringify(record)).not.toContain("aarav.sharma@gmail.com");
  });

  it("passes the real values through for an owner or lead", async () => {
    showContact = true;
    const record = (await loadTutor360("tutor_1", NOW))!;

    expect(record.showContact).toBe(true);
    expect(record.email.value).toBe("priya.menon@gmail.com");
    expect(record.phone.value).toBe("+91 98765 43210");
    // Still masked as well, so a caller that renders `masked` is never surprised.
    expect(record.email.masked).not.toBe(record.email.value);

    const students = record.sections.students;
    if (students.ok) {
      expect(students.data.rows[0]!.name.value).toBe("Aarav Sharma");
      expect(students.data.rows[0]!.email.value).toBe("aarav.sharma@gmail.com");
    }
  });
});

describe("loadTutor360 — section contents", () => {
  it("counts a student once however many demos they asked for, newest first", async () => {
    const student = {
      id: "student_1",
      firstName: "Aarav",
      lastName: null,
      username: "aarav",
      email: "a@b.com",
    };
    plan["demoRequest.findMany"] = [
      { studentId: "student_1", status: "contacted", createdAt: new Date("2026-10-09T00:00:00.000Z"), student },
      { studentId: "student_1", status: "new", createdAt: new Date("2026-09-01T00:00:00.000Z"), student },
    ];
    plan["demoRequest.groupBy"] = [
      { status: "contacted", _count: { _all: 1 } },
      { status: "new", _count: { _all: 1 } },
    ];

    const record = (await loadTutor360("tutor_1", NOW))!;
    const students = record.sections.students;
    expect(students.ok).toBe(true);
    if (!students.ok) return;

    expect(students.data.rows).toHaveLength(1);
    expect(students.data.rows[0]!.demoCount).toBe(2);
    expect(students.data.rows[0]!.statuses).toEqual(["contacted", "new"]);
    expect(students.data.rows[0]!.lastDemoAt).toEqual(new Date("2026-10-09T00:00:00.000Z"));
    expect(students.data.demoTotal).toBe(2);
  });

  it("asks for no sessions or threads when the tutor has no login account", async () => {
    plan["tutor.findFirst"] = { ...TUTOR, userId: null };

    const record = (await loadTutor360("tutor_1", NOW))!;
    expect(record.sections.sessions.ok && record.sections.sessions.data.rows).toEqual([]);
    expect(record.sections.threads.ok && record.sections.threads.data.rows).toEqual([]);
    // The real bug this guards: `where: { tutorId: null }` matches every
    // booking on the platform rather than none.
    expect(calls).not.toContain("demoBooking.findMany");
    expect(calls).not.toContain("conversation.findMany");
  });

  it("serves a verification document only through the authenticated route", async () => {
    plan["tutorVerification.findMany"] = [
      {
        id: "ver_1",
        kind: "id-front",
        storageKey: "tutor-docs/2026/11/a b/scan.pdf",
        filename: "scan.pdf",
        mimeType: "application/pdf",
        sizeBytes: 220_000,
        status: "pending",
        decisionNote: null,
        decidedAt: null,
        createdAt: new Date("2026-11-01T00:00:00.000Z"),
        _count: { views: 3 },
      },
    ];

    const record = (await loadTutor360("tutor_1", NOW))!;
    const verification = record.sections.verification;
    expect(verification.ok).toBe(true);
    if (!verification.ok) return;

    const row = verification.data.rows[0]!;
    expect(row.href).toBe("/admin/api/documents/tutor-docs/2026/11/a%20b/scan.pdf");
    expect(row.viewCount).toBe(3);
    expect(verification.data.pending).toBe(1);
    // The storage key must not travel to the browser as a field of its own.
    expect(JSON.stringify(row)).not.toContain('"storageKey"');
  });

  it("windows this month's payments on the `now` it was given, not on the wall clock", async () => {
    plan["payment.aggregate"] = (callArgs: unknown) => {
      const where = (callArgs as { where: { paidAt?: { gte: Date } } }).where;
      return where.paidAt
        ? { _sum: { amount: "1500" }, _max: { paidAt: null } }
        : { _sum: { amount: "9000" }, _max: { paidAt: new Date("2026-11-02T00:00:00.000Z") } };
    };

    const record = (await loadTutor360("tutor_1", NOW))!;
    const earnings = record.sections.earnings;
    expect(earnings.ok).toBe(true);
    if (!earnings.ok) return;

    expect(earnings.data.grossPaid).toBe(9000);
    expect(earnings.data.paidThisMonth).toBe(1500);
    // Item 31: `payoutsTracked: false` claimed nothing recorded money leaving
    // IB Gram; the Payout ledger does, and has its own section now.
    expect(earnings.data).not.toHaveProperty("payoutsTracked");

    const monthCall = (args["payment.aggregate"] ?? []).find(
      (entry) => (entry as { where: { paidAt?: unknown } }).where.paidAt,
    ) as { where: { paidAt: { gte: Date } } };
    expect(monthCall.where.paidAt.gte).toEqual(new Date(2026, 10, 1));
  });

  it("counts only inbound messages as unread by the tutor", async () => {
    plan["conversation.findMany"] = [
      {
        id: "conv_1",
        status: "active",
        permanent: false,
        lastMessageAt: new Date("2026-11-09T00:00:00.000Z"),
        createdAt: new Date("2026-10-01T00:00:00.000Z"),
        student: { id: "student_1", firstName: "Aarav", lastName: null, username: "aarav" },
        _count: { messages: 12 },
      },
    ];
    plan["message.groupBy"] = [{ conversationId: "conv_1", _count: { _all: 4 } }];
    // Counted separately from the page of rows, so the figures stay right past
    // the 50-row cap.
    plan["conversation.count"] = (callArgs: unknown) =>
      (callArgs as { where: { status?: string } }).where.status === "active" ? 9 : 61;

    const record = (await loadTutor360("tutor_1", NOW))!;
    const threads = record.sections.threads;
    expect(threads.ok).toBe(true);
    if (!threads.ok) return;

    expect(threads.data.rows[0]!.messageCount).toBe(12);
    expect(threads.data.rows[0]!.unreadFromStudent).toBe(4);
    expect(threads.data.total).toBe(61);
    expect(threads.data.active).toBe(9);

    const where = (args["message.groupBy"]![0] as { where: { senderId: { not: string } } }).where;
    expect(where.senderId).toEqual({ not: "user_1" });
  });

  it("names the fields an audit row changed, including an own '__proto__' key", async () => {
    // JSON.parse, not a literal: `{ __proto__: x }` in an object literal sets
    // the prototype instead of creating the own property a JSONB column holds.
    const afterJson = JSON.parse('{"status":"active","__proto__":"tampered"}');
    plan["auditLog.findMany"] = [
      {
        id: "audit_1",
        action: "tutor.status",
        metadata: { reason: "Verified the degree certificate" },
        beforeJson: { status: "draft" },
        afterJson,
        createdAt: new Date("2026-11-03T00:00:00.000Z"),
        actor: { username: "santosh" },
      },
    ];
    plan["auditLog.count"] = 7;

    const record = (await loadTutor360("tutor_1", NOW))!;
    const audit = record.sections.audit;
    expect(audit.ok).toBe(true);
    if (!audit.ok) return;

    expect(audit.data.total).toBe(7);
    expect(audit.data.rows[0]!.actor).toBe("santosh");
    expect(audit.data.rows[0]!.reason).toBe("Verified the degree certificate");
    expect(audit.data.rows[0]!.changedFields).toEqual(["status", "__proto__"]);

    const where = (args["auditLog.findMany"]![0] as { where: Record<string, unknown> }).where;
    expect(where).toEqual({ entityType: "Tutor", entityId: "tutor_1" });
  });

  it("does not name a money field an audit row changed without money.view", async () => {
    plan["auditLog.findMany"] = [
      {
        id: "audit_1",
        action: "tutor.update",
        metadata: null,
        beforeJson: { status: "draft", hourlyRate: "2000", payoutUpiId: "a@upi" },
        afterJson: { status: "active", hourlyRate: "2500", payoutUpiId: "b@upi", bankAccount: { ifsc: "X" } },
        createdAt: NOW,
        actor: { username: "santosh" },
      },
    ];

    showMoney = false;
    const hidden = (await loadTutor360("tutor_1", NOW))!.sections.audit;
    expect(hidden.ok && hidden.data.rows[0]!.changedFields).toEqual(["status"]);

    showMoney = true;
    const shown = (await loadTutor360("tutor_1", NOW))!.sections.audit;
    expect(shown.ok && shown.data.rows[0]!.changedFields).toEqual(["status", "hourlyRate", "payoutUpiId", "bankAccount"]);
  });

  it("falls back to the username on the audit row when there is no actor relation", async () => {
    // What the cutover owner's rows look like: `mutateAs` stores actorId as
    // null for an `env:` id but writes actorUsername into the metadata, so
    // reading only the relation would attribute every one of those changes to
    // "system".
    plan["auditLog.findMany"] = [
      {
        id: "audit_1",
        action: "tutor.soft-delete",
        metadata: { actorUsername: "owner", reason: "   " },
        beforeJson: null,
        afterJson: null,
        createdAt: NOW,
        actor: null,
      },
    ];
    const record = (await loadTutor360("tutor_1", NOW))!;
    const audit = record.sections.audit;
    if (!audit.ok) return;
    expect(audit.data.rows[0]!.actor).toBe("owner");
    // A whitespace-only reason is no reason.
    expect(audit.data.rows[0]!.reason).toBeNull();
  });

  it("reads 'system' only when nothing on the row names an actor", async () => {
    plan["auditLog.findMany"] = [
      {
        id: "audit_1",
        action: "tutor.status",
        metadata: null,
        beforeJson: null,
        afterJson: null,
        createdAt: NOW,
        actor: null,
      },
    ];
    const record = (await loadTutor360("tutor_1", NOW))!;
    const audit = record.sections.audit;
    if (!audit.ok) return;
    expect(audit.data.rows[0]!.actor).toBe("system");
  });

  // Item 31: classes from the register, payouts and page views.
  it("reads classes by Tutor id with both attendance marks, even for a tutor with no login", async () => {
    plan["tutor.findFirst"] = { ...TUTOR, userId: null };
    plan["teachingSession.findMany"] = [
      {
        id: "cls_1",
        subject: "Maths AA HL",
        scheduledAt: new Date("2026-11-08T10:00:00.000Z"),
        durationMinutes: 60,
        status: "completed",
        studentId: "user_9",
        student: { firstName: "Arjun", lastName: "Shah", username: "arjun" },
        attendance: [
          { role: "tutor", status: "present" },
          { role: "student", status: "late" },
        ],
      },
    ];
    plan["teachingSession.groupBy"] = [{ status: "completed", _count: { _all: 1 } }];

    const record = (await loadTutor360("tutor_1", NOW))!;
    const classes = record.sections.classes;
    expect(classes.ok).toBe(true);
    if (!classes.ok) return;
    expect(args["teachingSession.findMany"]![0]).toMatchObject({ where: { tutorId: "tutor_1" } });
    expect(classes.data.total).toBe(1);
    expect(classes.data.rows[0]).toMatchObject({
      minutes: 60,
      tutorMark: "present",
      studentMark: "late",
      studentHref: "/admin/students/user_9",
    });
    // Masked for this viewer, like every other student name on the record.
    expect(classes.data.rows[0]!.student.value).toBeNull();
  });

  it("lists payout statements as fixed-scale strings, and does not query them without money.view", async () => {
    plan["payout.findMany"] = [
      {
        id: "po_1",
        periodStart: new Date("2026-10-01T00:00:00.000Z"),
        periodEnd: new Date("2026-10-31T00:00:00.000Z"),
        sessionCount: 8,
        grossAmount: "12000",
        commission: "2400.5",
        netAmount: "9599.5",
        currency: "INR",
        status: "paid",
        method: "bank",
        paidAt: new Date("2026-11-05T00:00:00.000Z"),
      },
    ];
    const record = (await loadTutor360("tutor_1", NOW))!;
    expect(record.sections.payouts.ok && record.sections.payouts.data).toMatchObject({
      visible: true,
      rows: [{ gross: "12000.00", commission: "2400.50", net: "9599.50", status: "paid" }],
    });

    calls.length = 0;
    showMoney = false;
    const blind = (await loadTutor360("tutor_1", NOW))!;
    expect(blind.sections.payouts.ok && blind.sections.payouts.data).toEqual({ visible: false, rows: [] });
    expect(calls).not.toContain("payout.findMany");
  });

  it("reads page views on this record under its id and its slug", async () => {
    plan["activityLog.findMany"] = [{ id: "a1", path: "/admin/tutors/priya-menon", createdAt: NOW }];
    const record = (await loadTutor360("tutor_1", NOW))!;
    expect(record.sections.activity.ok && record.sections.activity.data).toHaveLength(1);
    expect(args["activityLog.findMany"]![0]).toMatchObject({
      where: { entityType: "Tutor", entityId: { in: ["tutor_1", "priya-menon"] } },
    });
  });

  it("names who looked, and says so when the view carries no account", async () => {
    plan["activityLog.findMany"] = [
      { id: "a1", path: "/admin/tutors/tutor_1", createdAt: NOW, userId: "u-asha" },
      { id: "a2", path: "/admin/tutors/tutor_1", createdAt: NOW, userId: null },
    ];
    plan["user.findMany"] = [{ id: "u-asha", username: "asha", firstName: "Asha", lastName: "Rao" }];
    const { activity } = (await loadTutor360("tutor_1", NOW))!.sections;
    expect(activity.ok && activity.data.map((row) => row.viewer)).toEqual(["Asha Rao", "Not recorded"]);
  });

  it("returns a null quality section for a tutor nobody has scored", async () => {
    const record = (await loadTutor360("tutor_1", NOW))!;
    const quality = record.sections.quality;
    expect(quality.ok).toBe(true);
    if (quality.ok) expect(quality.data).toBeNull();
  });

  it("builds the quality inputs from the stored components", async () => {
    plan["tutorQuality.findUnique"] = {
      band: 6,
      score: 82.5,
      verificationScore: 20,
      completenessScore: 15,
      responseScore: 12,
      conversionScore: 10,
      attendanceScore: 14,
      reviewScore: 11.5,
      complaintPenalty: 0.5,
      missingInputs: ["attendance"],
      computedAt: NOW,
    };

    const record = (await loadTutor360("tutor_1", NOW))!;
    const quality = record.sections.quality;
    if (!quality.ok || !quality.data) throw new Error("expected a quality band");

    expect(quality.data.band).toBe(6);
    expect(quality.data.inputs.map((input) => input.label)).toEqual([
      "Verification",
      "Profile completeness",
      "Response time",
      "Demo conversion",
      "Attendance",
      "Reviews",
    ]);
    expect(quality.data.missingInputs).toEqual(["attendance"]);
  });

  it("flattens a location's three mode flags into the list the page renders", async () => {
    plan["tutorLocation.findMany"] = [
      {
        id: "loc_1",
        cityName: "Gurugram",
        areaName: "Sector 54",
        sectorName: null,
        societyName: null,
        nearbySchoolName: "Pathways World School",
        homeTutoringAvailable: true,
        onlineTutoringAvailable: true,
        hybridTutoringAvailable: false,
        serviceRadiusKm: 12,
        priority: 0,
        isActive: true,
        notes: "Travels up to Golf Course Road.",
      },
    ];

    const record = (await loadTutor360("tutor_1", NOW))!;
    const locations = record.sections.locations;
    if (!locations.ok) throw new Error("expected locations");
    expect(locations.data[0]!.modes).toEqual(["home", "online"]);
    expect(locations.data[0]!.notes).toBe("Travels up to Golf Course Road.");
  });

  it("reads the visibility placements without borrowing the profile section's query", async () => {
    plan["tutorProfile.findUnique"] = {
      education: "MSc Mathematics",
      methodology: null,
      successRate: "96%",
      responseTime: "Under an hour",
      availabilityText: "Weekday evenings",
      languages: ["English", "Hindi"],
      tags: ["DP", "HL"],
      metadata: {
        teachingModes: ["home", "online"],
        visibilityPlacements: [{ pagePath: "/", pageLabel: "Homepage", sortOrder: 1, isActive: true }],
      },
    };
    plan["tutorReachPage.count"] = 4;

    const record = (await loadTutor360("tutor_1", NOW))!;
    const visibility = record.sections.visibility;
    if (!visibility.ok) throw new Error("expected visibility");
    expect(visibility.data.placements.map((entry) => entry.pagePath)).toEqual(["/"]);

    const profile = record.sections.profile;
    if (!profile.ok) throw new Error("expected profile");
    expect(profile.data.teachingModes).toEqual(["home", "online"]);
    expect(profile.data.present).toBe(true);

    // Two reads of TutorProfile, deliberately: sharing one would make the
    // visibility panel blank whenever the profile panel failed.
    expect(calls.filter((call) => call === "tutorProfile.findUnique")).toHaveLength(2);
  });

  it("marks a tutor with no profile row as absent rather than inventing blanks", async () => {
    plan["tutorProfile.findUnique"] = null;
    const record = (await loadTutor360("tutor_1", NOW))!;
    const profile = record.sections.profile;
    if (!profile.ok) throw new Error("expected profile");
    expect(profile.data.present).toBe(false);
    expect(profile.data.languages).toEqual([]);
    expect(profile.data.qualifications).toEqual([]);
  });
});
