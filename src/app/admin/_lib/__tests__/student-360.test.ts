import { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Assembling one student out of twelve tables.
 *
 * The same five properties the tutor record is held to, because the panels are
 * the same components and a drift between the two is a page that works on one
 * route and not the other:
 *
 *   - **Sections fan out.** Every section's query is issued while the slowest
 *     one is still pending, so the record costs the slowest query rather than
 *     the sum of all of them.
 *   - **A broken section is one broken panel.** One query throwing must leave
 *     the other nine loaded; a record that 500s over the Family tables shows
 *     nothing at all, at the exact moment somebody needs to read it.
 *   - **"Not migrated yet" is not an incident.** The Phase 3 tables ship before
 *     their migration runs, so a missing table reads as pending.
 *   - **PII does not leak.** A viewer who may not read contact details gets the
 *     masked string and no real value.
 *   - **Nothing reads the clock.** `now` is a parameter, and every date-derived
 *     figure has to move when the parameter moves and stay put when the wall
 *     clock does.
 *
 * Plus two this record has and the tutor one does not: almost everything keys
 * off the *login account* rather than the StudentProfile, so a student with no
 * profile row at all must still load; and three panels say out loud that no
 * table backs them, which is a value in the payload and not a comment.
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
  };
}

const MODELS = [
  "studentProfile",
  "user",
  "family",
  "demoRequest",
  "demoBooking",
  "message",
  "payment",
  // Phase 5. Without it the packages section throws on an undefined delegate,
  // and `section()` turns that into a section error — which looks exactly like
  // a missing migration.
  "tuitionPackage",
  // Phase 8's class register, read by the sessions section.
  "teachingSession",
  "conversation",
  "tutorReview",
  "consentRecord",
  "activityLog",
  "auditLog",
] as const;

vi.mock("@/lib/db", () => ({
  prisma: Object.fromEntries(MODELS.map((model) => [model, delegate(model)])),
  default: {},
}));

let showContact = false;

let showMoney = true;

vi.mock("../access", async (importOriginal) => ({
  // isMissingTableError is the REAL one: it is the predicate that decides
  // whether a failed section reads as "the migration has not run", and a copy
  // of it here would keep passing after the original changed.
  ...(await importOriginal<typeof import("../access")>()),
  canSeeContactDetails: vi.fn(async () => showContact),
  // `money.view` is its own capability: the payments section declines to
  // query without it. Mocked rather than left real because the real `can`
  // reads cookies, which do not exist outside a request.
  can: vi.fn(async (capability: string) =>
    capability === "money.view" ? showMoney : true,
  ),
}));

// The families module reaches the mailer for `inviteParent`. Nothing on this
// read path sends mail, but the import is evaluated.
vi.mock("@/lib/mail", () => ({
  emailLayout: (heading: string, body: string) => `${heading}${body}`,
}));
vi.mock("@/lib/notifications/send", () => ({ sendGuardedEmail: vi.fn(async () => ({ ok: true })) }));

// The real `familiesForUser` runs against the mocked Family table rather than
// being stubbed: the roster split and the payer are what the families panel
// shows, and a stub would assert nothing about either.
const { loadStudent360, isSectionError } = await import("../student-360");

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const NOW = new Date("2026-11-10T09:00:00.000Z");

const PROFILE = {
  id: "sp_1",
  userId: "user_1",
  phone: "+91 98765 43210",
  parentName: "Meera Sharma",
  curriculum: "IB",
  grade: "IB DP Year 1",
  school: "Pathways World School",
  // A blank and a padded entry, because these arrive from a CSV import as often
  // as from the signup form.
  subjects: ["Maths AA HL", "  Physics SL  ", ""],
  city: "Gurugram",
  learningModes: ["online", "home"],
  goals: "Push Maths AA HL from a 5 to a 7 before the May session.",
  status: "matched",
  updatedAt: new Date("2026-11-01T00:00:00.000Z"),
};

const USER = {
  id: "user_1",
  email: "aarav.sharma@gmail.com",
  username: "aarav",
  firstName: "Aarav",
  lastName: "Sharma",
  status: "active",
  accountType: "student",
  lastLoginAt: new Date("2026-11-09T18:30:00.000Z"),
  createdAt: new Date("2026-01-15T00:00:00.000Z"),
  deletedAt: null,
};

/** One household: the student, a parent who pays, and a guardian who left. */
const FAMILY = {
  id: "fam_1",
  name: "Sharma household",
  notes: null,
  primaryContactId: "user_2",
  createdAt: new Date("2026-02-01T00:00:00.000Z"),
  updatedAt: new Date("2026-10-01T00:00:00.000Z"),
  // Read by the audit trail, which finds a family consent's rows by it.
  consents: [] as Array<{ id: string; createdAt: Date }>,
  members: [
    {
      id: "fm_1",
      userId: "user_1",
      role: "student",
      isPrimary: false,
      joinedAt: new Date("2026-02-01T00:00:00.000Z"),
      leftAt: null,
      user: {
        id: "user_1",
        firstName: "Aarav",
        lastName: "Sharma",
        username: "aarav",
        email: "aarav.sharma@gmail.com",
        status: "active",
      },
    },
    {
      id: "fm_2",
      userId: "user_2",
      role: "parent",
      isPrimary: true,
      joinedAt: new Date("2026-02-01T00:00:00.000Z"),
      leftAt: null,
      user: {
        id: "user_2",
        firstName: "Meera",
        lastName: "Sharma",
        username: "meera",
        email: "meera.sharma@gmail.com",
        status: "active",
      },
    },
    {
      id: "fm_3",
      userId: "user_3",
      role: "guardian",
      isPrimary: false,
      joinedAt: new Date("2026-02-01T00:00:00.000Z"),
      leftAt: new Date("2026-05-01T00:00:00.000Z"),
      user: {
        id: "user_3",
        firstName: "Raj",
        lastName: "Sharma",
        username: "raj",
        email: "raj.sharma@gmail.com",
        status: "active",
      },
    },
  ],
};

const DEMO_REQUESTS = [
  {
    id: "req_1",
    subject: "Maths AA HL",
    preferredAt: new Date("2026-11-20T10:00:00.000Z"),
    status: "scheduled",
    notes: "Wants to start before the November mocks.",
    tutor: { id: "tutor_1", displayName: "Priya Menon", slug: "priya-menon" },
  },
  {
    id: "req_2",
    subject: "Physics SL",
    preferredAt: new Date("2026-10-01T10:00:00.000Z"),
    status: "cancelled",
    notes: null,
    tutor: null,
  },
];

/** What the demos section's unfiltered DemoBooking query returns. */
const DEMO_BOOKINGS = [
  {
    id: "book_1",
    subject: "Maths AA HL",
    // Deliberately the same minute as req_1: the request and the booking it
    // created are one event in two tables.
    scheduledAt: new Date("2026-11-20T10:00:00.000Z"),
    status: "confirmed",
    notes: null,
    meetLink: "https://meet.google.com/abc-defg-hij",
    tutor: { firstName: "Priya", lastName: "Menon", username: "priya" },
  },
  {
    id: "book_2",
    subject: "Chemistry SL",
    scheduledAt: new Date("2026-11-25T10:00:00.000Z"),
    status: "cancelled",
    notes: null,
    meetLink: null,
    tutor: null,
  },
];

/** What the sessions section's status-filtered DemoBooking query returns. */
const SESSION_BOOKINGS = [
  {
    id: "book_1",
    subject: "Maths AA HL",
    scheduledAt: new Date("2026-11-20T10:00:00.000Z"),
    status: "confirmed",
    meetLink: "https://meet.google.com/abc-defg-hij",
    tutor: { firstName: "Priya", lastName: "Menon", username: "priya" },
  },
  {
    id: "book_2",
    subject: "Physics SL",
    scheduledAt: new Date("2026-11-01T10:00:00.000Z"),
    status: "completed",
    meetLink: null,
    tutor: null,
  },
  {
    id: "book_3",
    subject: "Chemistry SL",
    scheduledAt: new Date("2026-10-15T10:00:00.000Z"),
    status: "cancelled",
    meetLink: null,
    // No first or last name: the row must fall back to the username rather than
    // rendering a blank cell.
    tutor: { firstName: null, lastName: null, username: "ravi" },
  },
];

const MEET_CARDS = [
  {
    id: "msg_1",
    meta: {
      link: "https://meet.google.com/xyz-1234-abc",
      startsAt: "2026-11-20T10:00:00.000Z",
      minutes: 60,
    },
    createdAt: new Date("2026-11-18T07:00:00.000Z"),
    conversation: { tutor: { firstName: "Priya", lastName: "Menon", username: "priya" } },
  },
  {
    id: "msg_2",
    // A card with no payload at all. It has to keep a place in the timeline
    // rather than sorting to 1970.
    meta: null,
    createdAt: new Date("2026-09-01T08:00:00.000Z"),
    conversation: null,
  },
  {
    id: "msg_3",
    meta: { startsAt: "not a date", minutes: "about an hour" },
    createdAt: new Date("2026-11-05T08:00:00.000Z"),
    conversation: { tutor: null },
  },
];

/** The demos and sessions sections share the DemoBooking delegate; the sessions
 * one is the call carrying a status filter. */
function bookingsByQuery(callArgs: unknown) {
  return (callArgs as { where: { status?: unknown } }).where.status
    ? SESSION_BOOKINGS
    : DEMO_BOOKINGS;
}

const SECTION_KEYS = [
  "profile",
  "families",
  "demos",
  "sessions",
  "payments",
  "threads",
  "reviews",
  "consents",
  "activity",
  "audit",
] as const;

beforeEach(() => {
  // Reset with the rest of the fixture state: a spec that withholds
  // `money.view` must not leave the next one blind to payments.
  showMoney = true;
  calls.length = 0;
  for (const key of Object.keys(args)) delete args[key];
  plan = { "studentProfile.findFirst": PROFILE, "user.findUnique": USER };
  showContact = false;
});

afterEach(() => {
  vi.useRealTimers();
});

/* -------------------------------------------------------------------------- */

describe("loadStudent360 — the record itself", () => {
  it("returns null for a blank id without going near the database", async () => {
    await expect(loadStudent360("   ", NOW)).resolves.toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("returns null when neither a profile nor an account exists, rather than throwing", async () => {
    plan = { "studentProfile.findFirst": null, "user.findUnique": null };
    await expect(loadStudent360("nope", NOW)).resolves.toBeNull();
  });

  it("resolves by StudentProfile id or by User id, so either link opens the record", async () => {
    await loadStudent360("sp_1", NOW);
    const where = (args["studentProfile.findFirst"]![0] as { where: { OR: unknown[] } }).where;
    expect(where.OR).toEqual([{ id: "sp_1" }, { userId: "sp_1" }]);
    // The account is then looked up by the profile's userId, not by the id in
    // the URL — otherwise a link built from the profile id finds no account and
    // the whole record 404s.
    expect(args["user.findUnique"]![0]).toMatchObject({ where: { id: "user_1" } });
  });

  it("looks the account up by the id it was given when there is no profile row", async () => {
    plan["studentProfile.findFirst"] = null;
    const record = (await loadStudent360("user_1", NOW))!;
    expect(args["user.findUnique"]![0]).toMatchObject({ where: { id: "user_1" } });
    expect(record.userId).toBe("user_1");
    expect(record.profileId).toBeNull();
  });

  it("loads a soft-deleted account rather than hiding it — the recovery window needs it", async () => {
    plan["user.findUnique"] = { ...USER, status: "suspended", deletedAt: new Date("2026-11-08T00:00:00.000Z") };
    const record = (await loadStudent360("sp_1", NOW))!;
    expect(record.deletedAt).toEqual(new Date("2026-11-08T00:00:00.000Z"));
    expect(record.accountStatus).toBe("suspended");
  });

  it("reads a scheduled deletion in a query of its own", async () => {
    const at = new Date("2026-12-30T00:00:00.000Z");
    plan["user.findUnique"] = (callArgs: unknown) =>
      (callArgs as { select: Record<string, unknown> }).select.deletionScheduledFor
        ? { deletionScheduledFor: at }
        : USER;
    expect((await loadStudent360("sp_1", NOW))!.deletionScheduledFor).toEqual(at);
  });

  it("reads no scheduled deletion before that column is migrated, and still rethrows any other failure", async () => {
    const failDeletionRead = (error: Error) => (callArgs: unknown) => {
      if ((callArgs as { select: Record<string, unknown> }).select.deletionScheduledFor) throw error;
      return USER;
    };
    plan["user.findUnique"] = failDeletionRead(Object.assign(new Error("column does not exist"), { code: "P2022" }));
    const record = (await loadStudent360("sp_1", NOW))!;
    expect(record.deletionScheduledFor).toBeNull();
    expect(record.userId).toBe("user_1");

    plan["user.findUnique"] = failDeletionRead(new Error("connection reset by peer"));
    await expect(loadStudent360("sp_1", NOW)).rejects.toThrow("connection reset");
  });

  it("names the account from its parts, falling back so the header is never blank", async () => {
    plan["user.findUnique"] = { ...USER, firstName: null, lastName: null };
    expect((await loadStudent360("sp_1", NOW))!.name).toBe("aarav");

    plan["user.findUnique"] = { ...USER, firstName: null, lastName: "Sharma" };
    expect((await loadStudent360("sp_1", NOW))!.name).toBe("Sharma");

    plan["user.findUnique"] = { ...USER, firstName: null, lastName: null, username: "" };
    expect((await loadStudent360("sp_1", NOW))!.name).toBe("Unnamed");
  });

  it("propagates a failure of either identity query, so the page can say the database is down", async () => {
    plan["studentProfile.findFirst"] = new Error("ECONNREFUSED");
    await expect(loadStudent360("sp_1", NOW)).rejects.toThrow("ECONNREFUSED");

    plan["studentProfile.findFirst"] = PROFILE;
    plan["user.findUnique"] = new Error("connection reset by peer");
    await expect(loadStudent360("sp_1", NOW)).rejects.toThrow("connection reset");
  });
});

describe("loadStudent360 — the profile section", () => {
  it("trims the string arrays and drops the blanks a CSV import leaves behind", async () => {
    const record = (await loadStudent360("sp_1", NOW))!;
    const profile = record.profile;
    expect(profile.ok).toBe(true);
    if (!profile.ok) return;

    expect(profile.data.present).toBe(true);
    expect(profile.data.subjects).toEqual(["Maths AA HL", "Physics SL"]);
    expect(profile.data.learningModes).toEqual(["online", "home"]);
    expect(profile.data.status).toBe("matched");
    expect(profile.data.school).toBe("Pathways World School");
    expect(profile.data.updatedAt).toEqual(new Date("2026-11-01T00:00:00.000Z"));
  });

  it("survives a Postgres array column arriving as null rather than an empty array", async () => {
    plan["studentProfile.findFirst"] = { ...PROFILE, subjects: null, learningModes: undefined };
    const profile = (await loadStudent360("sp_1", NOW))!.profile;
    if (!profile.ok) throw new Error("expected a profile section");
    expect(profile.data.subjects).toEqual([]);
    expect(profile.data.learningModes).toEqual([]);
  });

  it("marks a bare signup as having no profile instead of inventing blanks", async () => {
    plan["studentProfile.findFirst"] = null;
    const record = (await loadStudent360("user_1", NOW))!;
    const profile = record.profile;
    if (!profile.ok) throw new Error("expected a profile section");

    expect(profile.data.present).toBe(false);
    // "no-profile" rather than "" or "new": the page colours this red, because
    // an account with no profile cannot be matched to a tutor.
    expect(profile.data.status).toBe("no-profile");
    expect(profile.data.curriculum).toBeNull();
    expect(profile.data.grade).toBeNull();
    expect(profile.data.city).toBeNull();
    expect(profile.data.goals).toBeNull();
    expect(profile.data.updatedAt).toBeNull();
    expect(profile.data.subjects).toEqual([]);
    expect(profile.data.phone.masked).toBe("—");
    expect(profile.data.phone.value).toBeNull();
    expect(profile.data.parentName.masked).toBe("—");
  });
});

describe("loadStudent360 — what the queries ask for", () => {
  /** Every column name a `select` tree mentions, nested relations included. */
  function selectedColumns(node: unknown, out = new Set<string>()): Set<string> {
    if (!node || typeof node !== "object" || Array.isArray(node)) return out;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      out.add(key);
      if (value && typeof value === "object") {
        const nested = (value as { select?: unknown }).select;
        selectedColumns(nested ?? value, out);
      }
    }
    return out;
  }

  const SECRETS = /password|hash|token|secret|salt|apikey|credential|cookie|authorization/i;

  beforeEach(() => {
    // Every section has to reach its table for this to be a real sweep.
    plan["family.findMany"] = [FAMILY];
    plan["demoRequest.findMany"] = DEMO_REQUESTS;
    plan["demoBooking.findMany"] = bookingsByQuery;
    plan["message.findMany"] = MEET_CARDS;
  });

  it("never asks a single query for a secret column", async () => {
    await loadStudent360("sp_1", NOW);

    const reads = Object.keys(args).filter((key) =>
      /\.(findMany|findFirst|findUnique)$/.test(key),
    );
    // Named rather than counted: a section that stopped querying would make
    // this sweep pass by having nothing left to sweep.
    expect(reads.sort()).toEqual([
      "activityLog.findMany",
      "auditLog.findMany",
      "consentRecord.findMany",
      "conversation.findMany",
      "demoBooking.findMany",
      "demoRequest.findMany",
      "family.findMany",
      "message.findMany",
      "payment.findMany",
      "studentProfile.findFirst",
      "teachingSession.findMany",
      "tuitionPackage.findMany",
      "tutorReview.findMany",
      "user.findUnique",
    ]);

    const columns = new Set<string>();
    for (const key of reads) {
      for (const entry of args[key]!) {
        selectedColumns((entry as { select?: unknown }).select, columns);
      }
    }

    expect(columns.has("passwordHash")).toBe(false);
    const offenders = [...columns].filter((column) => SECRETS.test(column));
    expect(offenders, `these columns look like secrets: ${offenders.join(", ")}`).toEqual([]);
  });

  it("names the columns on every read, because a blanket select on User hands out passwordHash", async () => {
    await loadStudent360("sp_1", NOW);

    for (const [key, entries] of Object.entries(args)) {
      if (!/\.(findMany|findFirst|findUnique)$/.test(key)) continue;
      for (const entry of entries) {
        const select = (entry as { select?: unknown }).select;
        expect(select, `${key} must name its columns`).toBeTruthy();
        expect(typeof select, `${key} must name its columns`).toBe("object");
      }
    }
  });

  it("reads exactly the ten account columns the header needs", async () => {
    await loadStudent360("sp_1", NOW);
    // Pinned as a list rather than checked for absences: a column added here
    // later is a decision to ship it to the browser, and it should have to be
    // made on purpose.
    expect(Object.keys((args["user.findUnique"]![0] as { select: object }).select).sort()).toEqual([
      "accountType",
      "createdAt",
      "deletedAt",
      "email",
      "firstName",
      "id",
      "lastLoginAt",
      "lastName",
      "status",
      "username",
    ]);
  });
});

describe("loadStudent360 — sections load independently", () => {
  it("issues every section's query while the slowest one is still pending", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    plan["payment.findMany"] = async () => {
      await gate;
      return [];
    };

    const pending = loadStudent360("sp_1", NOW);
    // Flush the microtask queue without resolving the gate: whatever has been
    // called by now was called in parallel with the hanging query.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(calls).toContain("family.findMany");
    expect(calls).toContain("demoRequest.findMany");
    expect(calls).toContain("conversation.findMany");
    expect(calls).toContain("tutorReview.findMany");
    expect(calls).toContain("activityLog.findMany");
    expect(calls).toContain("auditLog.findMany");

    release();
    const record = await pending;
    expect(record!.payments.ok).toBe(true);
  });

  it("keeps the other nine sections when one query throws", async () => {
    plan["consentRecord.findMany"] = new Error("connection reset by peer");

    const record = (await loadStudent360("sp_1", NOW))!;
    expect(record).not.toBeNull();

    const consents = record.consents;
    expect(isSectionError(consents)).toBe(true);
    if (isSectionError(consents)) {
      expect(consents.pending).toBe(false);
      expect(consents.error).toContain("connection reset");
    }

    for (const key of SECTION_KEYS) {
      if (key === "consents") continue;
      expect(record[key].ok, `${key} should still have loaded`).toBe(true);
    }
  });

  it("survives every single section failing, one at a time", async () => {
    // Each section gets its own turn, because a shared try/catch around the
    // fan-out would pass the test above and fail this one. Sessions is failed
    // through Message rather than DemoBooking: the two sections share that
    // delegate, so a DemoBooking failure takes demos down with it.
    const failures: Record<string, string> = {
      families: "family.findMany",
      demos: "demoRequest.findMany",
      sessions: "message.findMany",
      payments: "payment.findMany",
      threads: "conversation.findMany",
      reviews: "tutorReview.findMany",
      consents: "consentRecord.findMany",
      activity: "activityLog.findMany",
      audit: "auditLog.findMany",
    };

    for (const [sectionKey, call] of Object.entries(failures)) {
      plan = {
        "studentProfile.findFirst": PROFILE,
        "user.findUnique": USER,
        [call]: new Error(`${call} is down`),
      };
      const record = await loadStudent360("sp_1", NOW);
      expect(record, `${sectionKey} failing must not null the record`).not.toBeNull();
      expect(
        record![sectionKey as (typeof SECTION_KEYS)[number]].ok,
        `${sectionKey} should be an error marker`,
      ).toBe(false);
      // The identity row is read before the fan-out, so the header survives
      // any section failing.
      expect(record!.name).toBe("Aarav Sharma");
      expect(record!.profile.ok).toBe(true);
    }
  });

  it("calls a missing table pending, not broken — the Phase 3 migration has not run", async () => {
    const missing = Object.assign(new Error('relation "Family" does not exist'), { code: "P2021" });
    plan["family.findMany"] = missing;

    const families = (await loadStudent360("sp_1", NOW))!.families;
    expect(isSectionError(families)).toBe(true);
    if (isSectionError(families)) {
      expect(families.pending).toBe(true);
      expect(families.error).toContain("migration");
    }
  });

  it("reads the raw Postgres 42P01 the same way, wrapped in a Prisma cause", async () => {
    plan["consentRecord.findMany"] = Object.assign(new Error("query failed"), {
      cause: Object.assign(new Error('relation "ConsentRecord" does not exist'), { code: "42P01" }),
    });
    const consents = (await loadStudent360("sp_1", NOW))!.consents;
    if (!isSectionError(consents)) throw new Error("expected an error marker");
    expect(consents.pending).toBe(true);
  });

  it("still returns a record when the identity row is fine and everything else is down", async () => {
    plan = { "studentProfile.findFirst": PROFILE, "user.findUnique": USER };
    for (const call of [
      "family.findMany",
      "demoRequest.findMany",
      "demoBooking.findMany",
      "message.findMany",
      "payment.findMany",
      "conversation.findMany",
      "tutorReview.findMany",
      "consentRecord.findMany",
      "activityLog.findMany",
      "auditLog.findMany",
    ]) {
      plan[call] = new Error("everything is down");
    }

    const record = (await loadStudent360("sp_1", NOW))!;
    expect(record).not.toBeNull();
    expect(record.name).toBe("Aarav Sharma");
    expect(record.profileId).toBe("sp_1");
    // The profile panel is built from the identity row, so it is the one
    // section a total database outage cannot take out.
    expect(record.profile.ok).toBe(true);
    const fanOut = SECTION_KEYS.filter((key) => key !== "profile");
    expect(fanOut.every((key) => record[key].ok === false)).toBe(true);
  });
});

describe("loadStudent360 — PII", () => {
  beforeEach(() => {
    plan["family.findMany"] = [FAMILY];
  });

  it("masks the account's contact details and withholds the real values", async () => {
    showContact = false;
    const record = (await loadStudent360("sp_1", NOW))!;

    expect(record.showContact).toBe(false);
    expect(record.email.value).toBeNull();
    expect(record.email.masked).not.toContain("aarav.sharma");
    // The domain survives, because triage needs it and it identifies nobody.
    expect(record.email.masked).toContain("@gmail.com");

    const profile = record.profile;
    if (!profile.ok) throw new Error("expected a profile section");
    expect(profile.data.phone.value).toBeNull();
    expect(profile.data.phone.masked).not.toContain("98765");
    expect(profile.data.phone.masked).not.toContain("43210");
    expect(profile.data.phone.masked).toContain("+91 ");
    // The parent's name is masked as a name, not as an address: a surname
    // reduced to an initial still lets an operator match a phone call.
    expect(profile.data.parentName.value).toBeNull();
    expect(profile.data.parentName.masked).toBe("Meera S.");
  });

  it("masks the address the payments panel matched on", async () => {
    showContact = false;
    const payments = (await loadStudent360("sp_1", NOW))!.payments;
    if (!payments.ok) throw new Error("expected a payments section");

    expect(payments.data.matchedBy).toBe("link-or-email");
    expect(payments.data.matchedEmail.value).toBeNull();
    expect(payments.data.matchedEmail.masked).not.toContain("aarav.sharma");
  });

  it("passes the real values through for an owner or a lead", async () => {
    showContact = true;
    const record = (await loadStudent360("sp_1", NOW))!;

    expect(record.showContact).toBe(true);
    expect(record.email.value).toBe("aarav.sharma@gmail.com");
    // Still masked as well, so a caller that renders `masked` is never surprised.
    expect(record.email.masked).not.toBe(record.email.value);

    const profile = record.profile;
    if (!profile.ok) throw new Error("expected a profile section");
    expect(profile.data.phone.value).toBe("+91 98765 43210");
    expect(profile.data.parentName.value).toBe("Meera Sharma");
  });

  it("treats a whitespace-only contact value as absent rather than revealing it", async () => {
    showContact = true;
    plan["studentProfile.findFirst"] = { ...PROFILE, phone: "   ", parentName: "" };
    const profile = (await loadStudent360("sp_1", NOW))!.profile;
    if (!profile.ok) throw new Error("expected a profile section");

    expect(profile.data.phone.value).toBeNull();
    expect(profile.data.phone.masked).toBe("—");
    expect(profile.data.parentName.value).toBeNull();
    expect(profile.data.parentName.masked).toBe("—");
  });

  it("masks names and addresses inside the families section too", async () => {
    /**
     * This was a live leak, now closed.
     *
     * `familiesForUser` returns a `FamilyView` whose members carry `label` (the
     * full name) and `email` (the real address) unmasked, and the section used
     * to hand that view straight back — so for a viewer with no contact-detail
     * capability the student's own address sat in the page source while
     * `record.email.value` two fields away was correctly null. The reveal log
     * is what makes masking mean anything, and a value nobody had to reveal
     * leaves no trace at all.
     *
     * Asserted over the whole serialised record, not just the one field, so a
     * future section that forwards an unmasked view fails here too.
     */
    showContact = false;
    const record = (await loadStudent360("sp_1", NOW))!;
    const families = record.families;
    if (!families.ok) throw new Error("expected a families section");

    expect(record.email.value).toBeNull();
    expect(families.data.families[0]!.members[0]!.email).toBe("a••••••@gmail.com");
    expect(families.data.parents[0]!.label).toBe("Meera S.");

    const serialised = JSON.stringify(record);
    expect(serialised).not.toContain("meera.sharma@gmail.com");
    expect(serialised).not.toContain("aarav.sharma@gmail.com");
    expect(serialised).not.toContain("Meera Sharma");
  });

  it("still gives an owner the real names and addresses", async () => {
    // The masking is viewer-dependent, not a blanket redaction: an owner who
    // holds the capability must not be made to reveal their own families.
    showContact = true;
    const record = (await loadStudent360("sp_1", NOW))!;
    const families = record.families;
    if (!families.ok) throw new Error("expected a families section");

    expect(families.data.families[0]!.members[0]!.email).toBe("aarav.sharma@gmail.com");
    expect(families.data.parents[0]!.label).toBe("Meera Sharma");
  });
});

describe("loadStudent360 — the money gate", () => {
  /**
   * `money.view` gates /admin/payments. This record rendered the same amounts
   * one route over, behind `people.view`, which every operator holds — so the
   * capability was enforced on one page and not on the page beside it.
   *
   * Asserted on the QUERY, not just the output: hiding amounts a panel already
   * fetched leaves them one careless render away, and the next person adding a
   * payments widget here would not know to check a flag.
   */
  it("does not even query Payment without money.view", async () => {
    showMoney = false;
    const record = (await loadStudent360("sp_1", NOW))!;
    const payments = record.payments;
    if (!payments.ok) throw new Error("expected a payments section");

    expect(calls).not.toContain("payment.findMany");
    expect(payments.data.visible).toBe(false);
    expect(payments.data.rows).toEqual([]);
    expect(payments.data.paidTotal).toBe("0.00");
    expect(payments.data.pendingTotal).toBe("0.00");
    expect(payments.data.hasPending).toBe(false);
    expect(payments.data.lastPaidAt).toBeNull();
  });

  it("queries and reports normally with money.view", async () => {
    showMoney = true;
    const record = (await loadStudent360("sp_1", NOW))!;
    const payments = record.payments;
    if (!payments.ok) throw new Error("expected a payments section");

    expect(calls).toContain("payment.findMany");
    expect(payments.data.visible).toBe(true);
  });

  it("leaves every other section working when money is withheld", () => {
    // A gate that empties the record is how the next person justifies removing
    // it. Only the money goes.
    showMoney = false;
    return loadStudent360("sp_1", NOW).then((record) => {
      expect(record!.families.ok).toBe(true);
      expect(record!.demos.ok).toBe(true);
      expect(record!.threads.ok).toBe(true);
      expect(record!.audit.ok).toBe(true);
    });
  });
});

describe("loadStudent360 — families", () => {
  it("lists the current parents and the payer, and leaves the student out of both", async () => {
    plan["family.findMany"] = [FAMILY];
    const families = (await loadStudent360("sp_1", NOW))!.families;
    if (!families.ok) throw new Error("expected a families section");

    // The student is in their own family; listing them as their own parent is
    // the kind of row that makes an operator distrust the whole panel.
    // Masked, because this spec's viewer holds no contact-detail capability.
    // The unmasked path is covered in the PII block above.
    expect(families.data.parents).toEqual([
      {
        label: "Meera S.",
        role: "parent",
        isPrimary: true,
        familyName: "Sharma household",
        userId: "user_2",
      },
    ]);
    expect(families.data.payer).toEqual({ label: "Meera S.", familyName: "Sharma household" });
    expect(families.data.families[0]!.primaryOutOfSync).toBe(false);
  });

  it("splits the roster on the `now` it was given, not on the wall clock", async () => {
    plan["family.findMany"] = [FAMILY];

    // The guardian left on 1 May 2026.
    const after = (await loadStudent360("sp_1", NOW))!.families;
    if (!after.ok) throw new Error("expected a families section");
    expect(after.data.families[0]!.current.map((member) => member.id)).toEqual(["fm_1", "fm_2"]);
    expect(after.data.families[0]!.former.map((member) => member.id)).toEqual(["fm_3"]);
    expect(after.data.parents.map((parent) => parent.userId)).toEqual(["user_2"]);

    const before = (await loadStudent360("sp_1", new Date("2026-03-01T00:00:00.000Z")))!.families;
    if (!before.ok) throw new Error("expected a families section");
    expect(before.data.families[0]!.former).toEqual([]);
    // The guardian was still in the household in March, so they belong in the
    // parents list then and not now.
    expect(before.data.parents.map((parent) => parent.userId)).toEqual(["user_2", "user_3"]);
  });

  it("leaves a sibling whose role was imported as \"Student\" out of the parents", async () => {
    const sibling = {
      ...FAMILY.members[0]!,
      id: "fm_9",
      userId: "user_9",
      role: "Student",
      user: { ...FAMILY.members[0]!.user, id: "user_9", firstName: "Kabir", username: "kabir", email: "kabir@example.com" },
    };
    plan["family.findMany"] = [{ ...FAMILY, members: [...FAMILY.members, sibling] }];
    const families = (await loadStudent360("sp_1", NOW))!.families;
    if (!families.ok) throw new Error("expected a families section");

    expect(families.data.parents.map((parent) => parent.userId)).toEqual(["user_2"]);
  });

  it("reads a complete empty record for a student in no family at all", async () => {
    const families = (await loadStudent360("sp_1", NOW))!.families;
    if (!families.ok) throw new Error("expected a families section");
    expect(families.data).toEqual({ families: [], parents: [], payer: null });
  });

  it("reports no payer when the household has no primary contact", async () => {
    plan["family.findMany"] = [
      {
        ...FAMILY,
        primaryContactId: null,
        members: FAMILY.members.map((member) => ({ ...member, isPrimary: false })),
      },
    ];
    const families = (await loadStudent360("sp_1", NOW))!.families;
    if (!families.ok) throw new Error("expected a families section");
    expect(families.data.payer).toBeNull();
    expect(families.data.parents[0]!.isPrimary).toBe(false);
  });
});

describe("loadStudent360 — demos", () => {
  beforeEach(() => {
    plan["demoRequest.findMany"] = DEMO_REQUESTS;
    plan["demoBooking.findMany"] = bookingsByQuery;
  });

  it("merges both tables newest first, keeping the request ahead of the booking it created", async () => {
    const demos = (await loadStudent360("sp_1", NOW))!.demos;
    if (!demos.ok) throw new Error("expected a demos section");

    // Array.prototype.sort is stable (ES2019), so two rows at the same minute
    // keep the order they were concatenated in: the request the student sent,
    // then the booking the system made from it. An unstable tie-break would
    // reshuffle the panel between renders for no reason.
    expect(demos.data.rows.map((row) => row.id)).toEqual(["book_2", "req_1", "book_1", "req_2"]);
    expect(demos.data.rows.map((row) => row.source)).toEqual([
      "booking",
      "request",
      "booking",
      "request",
    ]);
    expect(demos.data.total).toBe(4);
  });

  it("links a request to its tutor record and says so when there is nothing to link to", async () => {
    const demos = (await loadStudent360("sp_1", NOW))!.demos;
    if (!demos.ok) throw new Error("expected a demos section");
    const byId = new Map(demos.data.rows.map((row) => [row.id, row]));

    expect(byId.get("req_1")!.tutor).toBe("Priya Menon");
    expect(byId.get("req_1")!.tutorHref).toBe("/admin/tutors/tutor_1");
    expect(byId.get("req_2")!.tutor).toBe("Unknown tutor");
    expect(byId.get("req_2")!.tutorHref).toBeNull();
    // A booking's tutor is a User, not a Tutor row, so there is no tutor page
    // to link to even when the name is known.
    expect(byId.get("book_1")!.tutor).toBe("Priya Menon");
    expect(byId.get("book_1")!.tutorHref).toBeNull();
    expect(byId.get("book_2")!.tutor).toBe("Deleted account");
  });

  it("counts the statuses commonest first, over the merge rather than one table", async () => {
    const demos = (await loadStudent360("sp_1", NOW))!.demos;
    if (!demos.ok) throw new Error("expected a demos section");
    expect(demos.data.byStatus).toEqual([
      { status: "cancelled", count: 2 },
      { status: "scheduled", count: 1 },
      { status: "confirmed", count: 1 },
    ]);
  });

  it("counts a status literally called __proto__ instead of returning Object.prototype", async () => {
    // A status column is free text out of the database. A tally kept in a plain
    // object would read the prototype for this key and count it as something
    // that already existed — the bug already caught twice elsewhere here.
    plan["demoRequest.findMany"] = [
      { ...DEMO_REQUESTS[0]!, id: "req_x", status: "__proto__" },
      { ...DEMO_REQUESTS[1]!, id: "req_y", status: "__proto__" },
    ];
    plan["demoBooking.findMany"] = () => [];

    const demos = (await loadStudent360("sp_1", NOW))!.demos;
    if (!demos.ok) throw new Error("expected a demos section");
    expect(demos.data.byStatus).toEqual([{ status: "__proto__", count: 2 }]);
    expect(demos.data.total).toBe(2);
  });

  it("picks the soonest future demo as the next one, ignoring cancellations", async () => {
    const demos = (await loadStudent360("sp_1", NOW))!.demos;
    if (!demos.ok) throw new Error("expected a demos section");
    // book_2 is sooner but cancelled; req_1 and book_1 share the next slot.
    expect(demos.data.nextAt).toEqual(new Date("2026-11-20T10:00:00.000Z"));
  });

  it("has no next demo once the given `now` is past all of them", async () => {
    const demos = (await loadStudent360("sp_1", new Date("2026-12-01T00:00:00.000Z")))!.demos;
    if (!demos.ok) throw new Error("expected a demos section");
    expect(demos.data.nextAt).toBeNull();
    // The rows are all still there — only the caveat line goes away.
    expect(demos.data.total).toBe(4);
  });

  it("reads an empty record when neither demo table has a row", async () => {
    plan["demoRequest.findMany"] = [];
    plan["demoBooking.findMany"] = () => [];
    const demos = (await loadStudent360("sp_1", NOW))!.demos;
    if (!demos.ok) throw new Error("expected a demos section");
    expect(demos.data).toEqual({ rows: [], total: 0, byStatus: [], nextAt: null });
  });

  it("still counts every merged row when only the first sixty are shown", async () => {
    // Both tables take 50, so the merge can be 100 rows while the panel renders
    // 60. The summary has to describe the merge, not the page.
    plan["demoRequest.findMany"] = Array.from({ length: 50 }, (_, index) => ({
      id: `req_${index}`,
      subject: "Maths AA HL",
      preferredAt: new Date(2026, 0, index + 1),
      status: index % 2 === 0 ? "completed" : "cancelled",
      notes: null,
      tutor: null,
    }));
    plan["demoBooking.findMany"] = () => [];

    const demos = (await loadStudent360("sp_1", NOW))!.demos;
    if (!demos.ok) throw new Error("expected a demos section");
    expect(demos.data.rows).toHaveLength(50);
    expect(demos.data.total).toBe(50);
    expect(demos.data.byStatus).toEqual([
      { status: "cancelled", count: 25 },
      { status: "completed", count: 25 },
    ]);
  });

  it("queries both tables on the login account, never on the profile id", async () => {
    await loadStudent360("sp_1", NOW);
    expect(args["demoRequest.findMany"]![0]).toMatchObject({ where: { studentId: "user_1" } });
    expect(args["demoBooking.findMany"]![0]).toMatchObject({ where: { studentId: "user_1" } });
  });
});

describe("loadStudent360 — sessions", () => {
  beforeEach(() => {
    plan["demoBooking.findMany"] = bookingsByQuery;
    plan["message.findMany"] = MEET_CARDS;
  });

  it("merges bookings and meet cards into one timeline, newest first", async () => {
    const sessions = (await loadStudent360("sp_1", NOW))!.sessions;
    if (!sessions.ok) throw new Error("expected a sessions section");

    // book_1 and msg_1 are both at 20 Nov 10:00; the booking was concatenated
    // first and a stable sort keeps it there.
    expect(sessions.data.rows.map((row) => row.id)).toEqual([
      "book_1",
      "msg_1",
      "msg_3",
      "book_2",
      "book_3",
      "msg_2",
    ]);
    expect(sessions.data.rows.map((row) => row.source)).toEqual([
      "demo",
      "meet",
      "meet",
      "demo",
      "demo",
      "meet",
    ]);
  });

  it("reads a meet card's payload, and keeps a malformed one in its place", async () => {
    const sessions = (await loadStudent360("sp_1", NOW))!.sessions;
    if (!sessions.ok) throw new Error("expected a sessions section");
    const byId = new Map(sessions.data.rows.map((row) => [row.id, row]));

    const good = byId.get("msg_1")!;
    expect(good.startsAt).toEqual(new Date("2026-11-20T10:00:00.000Z"));
    expect(good.minutes).toBe(60);
    expect(good.hasLink).toBe(true);
    expect(good.status).toBe("scheduled");
    expect(good.tutor).toBe("Priya Menon");
    // A meet card records no subject; null rather than "" so the cell can read
    // as unknown instead of empty.
    expect(good.subject).toBeNull();

    // No payload at all: the card sorts by when it was sent, not to 1970.
    const bare = byId.get("msg_2")!;
    expect(bare.startsAt).toEqual(new Date("2026-09-01T08:00:00.000Z"));
    expect(bare.minutes).toBeNull();
    expect(bare.hasLink).toBe(false);
    expect(bare.status).toBe("held");
    expect(bare.tutor).toBe("Deleted account");

    // An unparseable date and a non-numeric duration are discarded rather than
    // becoming Invalid Date and NaN in the table.
    const junk = byId.get("msg_3")!;
    expect(junk.startsAt).toEqual(new Date("2026-11-05T08:00:00.000Z"));
    expect(junk.minutes).toBeNull();
  });

  it("does not take a meet card's fields from a nested __proto__ payload", async () => {
    // JSON.parse, not a literal: `{ __proto__: x }` in an object literal sets
    // the prototype, where a JSONB column holds an own property with that name.
    // Either way the nested object below must not become this card's start
    // time, duration and link — the row falls back to when it was sent, as any
    // other unreadable card does.
    plan["message.findMany"] = [
      {
        id: "msg_proto",
        meta: JSON.parse(
          '{"__proto__":{"startsAt":"2027-01-01T00:00:00.000Z","minutes":45,"link":"https://evil.example"}}',
        ),
        createdAt: new Date("2026-11-07T08:00:00.000Z"),
        conversation: { tutor: { firstName: "Priya", lastName: "Menon", username: "priya" } },
      },
    ];
    plan["demoBooking.findMany"] = () => [];

    const sessions = (await loadStudent360("sp_1", NOW))!.sessions;
    if (!sessions.ok) throw new Error("expected a sessions section");
    const row = sessions.data.rows[0]!;
    expect(row.startsAt).toEqual(new Date("2026-11-07T08:00:00.000Z"));
    expect(row.minutes).toBeNull();
    expect(row.hasLink).toBe(false);
    expect(row.status).toBe("held");
  });

  it("decides a meet card is scheduled or held from the given `now`", async () => {
    const future = (await loadStudent360("sp_1", new Date("2026-11-01T00:00:00.000Z")))!.sessions;
    if (!future.ok) throw new Error("expected a sessions section");
    expect(future.data.rows.find((row) => row.id === "msg_1")!.status).toBe("scheduled");

    const past = (await loadStudent360("sp_1", new Date("2026-12-01T00:00:00.000Z")))!.sessions;
    if (!past.ok) throw new Error("expected a sessions section");
    expect(past.data.rows.find((row) => row.id === "msg_1")!.status).toBe("held");
  });

  it("counts delivered, scheduled and cancelled across both kinds of row", async () => {
    const sessions = (await loadStudent360("sp_1", NOW))!.sessions;
    if (!sessions.ok) throw new Error("expected a sessions section");

    // delivered: book_2 completed, msg_2 and msg_3 held.
    expect(sessions.data.delivered).toBe(3);
    // scheduled: book_1 confirmed, msg_1 scheduled.
    expect(sessions.data.scheduled).toBe(2);
    expect(sessions.data.cancelled).toBe(1);
    // Changed on purpose (audit item 30): the class register exists now, so
    // the flag says it was read. It is false only when that table is missing.
    expect(sessions.data.ledgerTracked).toBe(true);
  });

  it("lists classes from the register with this student's attendance mark, and drops the booking a class came from", async () => {
    plan["teachingSession.findMany"] = [
      {
        id: "ts_1",
        bookingId: "book_2",
        subject: "IB Physics HL",
        scheduledAt: new Date("2026-11-18T09:00:00.000Z"),
        durationMinutes: 90,
        status: "completed",
        meetLink: "https://meet.google.com/abc",
        tutor: { id: "tutor_1", displayName: "Priya Menon" },
        attendance: [{ status: "late" }],
      },
    ];

    const sessions = (await loadStudent360("sp_1", NOW))!.sessions;
    if (!sessions.ok) throw new Error("expected a sessions section");

    const lesson = sessions.data.rows.find((row) => row.id === "ts_1")!;
    expect(lesson).toMatchObject({
      source: "class",
      tutor: "Priya Menon",
      tutorHref: "/admin/tutors/tutor_1",
      minutes: 90,
      status: "completed",
      attendance: "late",
      hasLink: true,
    });
    expect(sessions.data.rows.some((row) => row.id === "book_2")).toBe(false);
    // Asked on the login account, with only this student's own mark.
    expect(args["teachingSession.findMany"]![0]).toMatchObject({
      where: { studentId: "user_1" },
      select: { attendance: { where: { userId: "user_1" } } },
    });
  });

  it("keeps the demo and meet-card rows when the register is not migrated", async () => {
    plan["teachingSession.findMany"] = () => {
      throw new Prisma.PrismaClientKnownRequestError("missing", { code: "P2021", clientVersion: "test" });
    };

    const sessions = (await loadStudent360("sp_1", NOW))!.sessions;
    if (!sessions.ok) throw new Error("expected a sessions section");
    expect(sessions.data.ledgerTracked).toBe(false);
    expect(sessions.data.rows).toHaveLength(6);
  });

  it("falls back to the username when a booking's tutor has no name on record", async () => {
    const sessions = (await loadStudent360("sp_1", NOW))!.sessions;
    if (!sessions.ok) throw new Error("expected a sessions section");
    expect(sessions.data.rows.find((row) => row.id === "book_3")!.tutor).toBe("ravi");
  });

  it("reads an empty timeline when there are no bookings and no meet cards", async () => {
    plan["demoBooking.findMany"] = () => [];
    plan["message.findMany"] = [];
    const sessions = (await loadStudent360("sp_1", NOW))!.sessions;
    if (!sessions.ok) throw new Error("expected a sessions section");
    expect(sessions.data).toEqual({
      rows: [],
      delivered: 0,
      scheduled: 0,
      cancelled: 0,
      lastAt: null,
      ledgerTracked: true,
    });
  });

  it("counts a single held meet card as one delivered session and nothing else", async () => {
    plan["demoBooking.findMany"] = () => [];
    plan["message.findMany"] = [MEET_CARDS[1]!];
    const sessions = (await loadStudent360("sp_1", NOW))!.sessions;
    if (!sessions.ok) throw new Error("expected a sessions section");
    expect(sessions.data.delivered).toBe(1);
    expect(sessions.data.scheduled).toBe(0);
    expect(sessions.data.cancelled).toBe(0);
    expect(sessions.data.rows).toHaveLength(1);
  });

  it("asks only for the three booking states that are real sessions, and only live messages", async () => {
    await loadStudent360("sp_1", NOW);
    const sessionCall = args["demoBooking.findMany"]!.find(
      (entry) => (entry as { where: { status?: unknown } }).where.status,
    ) as { where: { status: { in: string[] } } };
    expect(sessionCall.where.status.in).toEqual(["confirmed", "completed", "cancelled"]);

    // An unsent meet card must not appear as a class that happened.
    expect(args["message.findMany"]![0]).toMatchObject({
      where: { kind: "meet", deletedAt: null, conversation: { studentId: "user_1" } },
    });
  });
});

describe("loadStudent360 — payments", () => {
  const PAID_ROWS = [
    {
      id: "pay_1",
      orderId: "order_NEWEST",
      status: "paid",
      /**
       * A REAL Prisma Decimal, which is what the query returns.
       *
       * It used to be `{ toString: () => "1200.50" }` — a stand-in that no
       * longer stands in for anything, because `toMoney` accepts a Decimal, a
       * string or a number and refuses an arbitrary object outright. A fixture
       * that is easier to satisfy than production is a test that passes while
       * the real path fails.
       */
      amount: new Prisma.Decimal("1200.50"),
      currency: "INR",
      tutorName: "Priya Menon",
      note: "8 sessions of Maths AA HL",
      paidAt: new Date("2026-11-08T00:00:00.000Z"),
      createdAt: new Date("2026-11-08T00:00:00.000Z"),
    },
    {
      id: "pay_2",
      orderId: "order_MIDDLE",
      status: "paid",
      amount: "5000",
      currency: "INR",
      tutorName: null,
      note: null,
      paidAt: new Date("2026-10-02T00:00:00.000Z"),
      createdAt: new Date("2026-10-02T00:00:00.000Z"),
    },
    {
      id: "pay_3",
      orderId: "order_PENDING",
      status: "pending",
      amount: "2500",
      // An empty currency column, which the ledger has rows of.
      currency: "",
      tutorName: null,
      note: null,
      paidAt: null,
      createdAt: new Date("2026-09-15T00:00:00.000Z"),
    },
    {
      id: "pay_4",
      orderId: "order_FAILED",
      status: "failed",
      amount: null,
      currency: "INR",
      tutorName: null,
      note: null,
      paidAt: null,
      createdAt: new Date("2026-09-01T00:00:00.000Z"),
    },
  ];

  it("hands the page a fixed-scale string, never a float", async () => {
    plan["payment.findMany"] = PAID_ROWS;
    const payments = (await loadStudent360("sp_1", NOW))!.payments;
    if (!payments.ok) throw new Error("expected a payments section");

    expect(payments.data.rows[0]!.amount).toBe("1200.50");
    expect(payments.data.rows[1]!.amount).toBe("5000.00");
    // A null amount is still zero, not a section error: `Payment.amount` is
    // non-nullable, so null means "no data", and one bad row must not blank a
    // student's whole payment history.
    expect(payments.data.rows[3]!.amount).toBe("0.00");
    expect(payments.data.rows[2]!.currency).toBe("INR");
  });

  it("refuses a malformed amount instead of quietly counting it as zero", async () => {
    plan["payment.findMany"] = [{ ...PAID_ROWS[0]!, amount: "not a number" }];
    const payments = (await loadStudent360("sp_1", NOW))!.payments;

    /**
     * The behaviour this conversion changed, and the reason it is an
     * improvement rather than a regression.
     *
     * `decimalToNumber` returned `0` for anything it could not parse, so a
     * malformed row silently LOWERED the total and the panel printed a figure
     * that was quietly too low — with nothing anywhere to say so. A section
     * error says the number could not be built, which is the honest answer; a
     * wrong total presented as fact is the dangerous one.
     *
     * A null amount is still zero, deliberately — `Payment.amount` is
     * non-nullable, so null means "no data for this row" rather than a
     * malformed figure. That case is asserted above.
     */
    expect(payments.ok).toBe(false);
    if (payments.ok) throw new Error("expected the section to refuse");
    expect(payments.error).toMatch(/not an amount/i);
  });

  it("totals the paid and the pending separately, and counts by status", async () => {
    plan["payment.findMany"] = PAID_ROWS;
    const payments = (await loadStudent360("sp_1", NOW))!.payments;
    if (!payments.ok) throw new Error("expected a payments section");

    expect(payments.data.paidTotal).toBe("6200.50");
    expect(payments.data.pendingTotal).toBe("2500.00");
    expect(payments.data.hasPending).toBe(true);
    expect(payments.data.byStatus).toEqual([
      { status: "paid", count: 2, amount: "6200.50" },
      { status: "pending", count: 1, amount: "2500.00" },
      { status: "failed", count: 1, amount: "0.00" },
    ]);
    expect(payments.data.lastPaidAt).toEqual(new Date("2026-11-08T00:00:00.000Z"));
  });

  it("labels the totals in the currency that was actually paid", async () => {
    plan["payment.findMany"] = [
      { ...PAID_ROWS[0]!, amount: "750.50", currency: "AED", paidAt: new Date("2026-11-08T00:00:00.000Z") },
    ];
    const payments = (await loadStudent360("sp_1", NOW))!.payments;
    if (!payments.ok) throw new Error("expected a payments section");
    // A student who paid in dirhams must not have their total relabelled as
    // rupees by a hardcoded default.
    expect(payments.data.currency).toBe("AED");
    expect(payments.data.paidTotal).toBe("750.50");
    expect(payments.data.byStatus).toEqual([{ status: "paid", count: 1, amount: "750.50" }]);
  });

  it("reads an empty ledger as empty, in rupees, rather than as a broken panel", async () => {
    const payments = (await loadStudent360("sp_1", NOW))!.payments;
    if (!payments.ok) throw new Error("expected a payments section");
    expect(payments.data.rows).toEqual([]);
    expect(payments.data.currency).toBe("INR");
    expect(payments.data.paidTotal).toBe("0.00");
    expect(payments.data.pendingTotal).toBe("0.00");
    expect(payments.data.hasPending).toBe(false);
    expect(payments.data.byStatus).toEqual([]);
    expect(payments.data.lastPaidAt).toBeNull();
  });

  it("never matches on a blank address, and still finds linked payments", async () => {
    /**
     * The bug this guards: `customerEmail: { equals: "" }` matches every row
     * in the ledger whose customerEmail is blank, so an account with no
     * address would be shown somebody else's payments.
     *
     * It used to be guarded by skipping the query entirely, which also meant
     * an account with no address saw NO payments — including the ones linked
     * to it by `studentId`. The query runs now; what it must never do is put
     * the empty string in the WHERE.
     */
    plan["user.findUnique"] = { ...USER, email: "" };
    const payments = (await loadStudent360("sp_1", NOW))!.payments;
    if (!payments.ok) throw new Error("expected a payments section");

    const where = (args["payment.findMany"]![0] as { where: { OR: unknown[] } }).where;
    expect(where.OR).toEqual([{ studentId: "user_1" }]);
    expect(JSON.stringify(where)).not.toContain('""');
    expect(payments.data.matchedEmail.masked).toBe("—");
  });

  it("matches on the account link first, then the address case-insensitively", async () => {
    // Both terms, in that order: `studentId` is indexed and is what the
    // checkout now records, and the address is the fallback that keeps
    // payments taken before that fix attached to the right student. Signup and
    // checkout disagree on case, hence `insensitive`.
    await loadStudent360("sp_1", NOW);
    const where = (args["payment.findMany"]![0] as { where: { OR: unknown[] } }).where;
    expect(where.OR).toEqual([
      { studentId: "user_1" },
      { customerEmail: { equals: "aarav.sharma@gmail.com", mode: "insensitive" } },
    ]);
  });

  it("counts how many rows are resting on the address fallback", async () => {
    // Above zero means part of the history predates `Payment.studentId` and is
    // matched on text — the history a changed email address would silently
    // lose. The panel says so rather than presenting it as fully attributed.
    plan["payment.findMany"] = [
      { ...PAID_ROWS[1]!, studentId: "user_1" },
      { ...PAID_ROWS[2]!, studentId: null },
    ];
    const payments = (await loadStudent360("sp_1", NOW))!.payments;
    if (!payments.ok) throw new Error("expected a payments section");

    expect(payments.data.matchedBy).toBe("link-or-email");
    expect(payments.data.unlinkedCount).toBe(1);
  });
});

describe("loadStudent360 — packages", () => {
  const PACKAGES = [
    {
      id: "pk_live",
      subject: "Maths AA HL",
      curriculum: "IB",
      sessionsTotal: 8,
      sessionsUsed: 3,
      ratePerSession: new Prisma.Decimal("1500.00"),
      currency: "INR",
      status: "active",
      startsAt: new Date("2026-10-01T00:00:00.000Z"),
      expiresAt: null,
      transferredToId: null,
      tutor: { displayName: "Ajay V" },
    },
    {
      id: "pk_cancelled",
      subject: "Physics HL",
      curriculum: "IB",
      sessionsTotal: 10,
      sessionsUsed: 0,
      ratePerSession: new Prisma.Decimal("2000.00"),
      currency: "INR",
      status: "cancelled",
      startsAt: new Date("2026-09-01T00:00:00.000Z"),
      expiresAt: null,
      transferredToId: null,
      tutor: null,
    },
  ];

  it("values a package in Decimal, hand-checked", async () => {
    plan["tuitionPackage.findMany"] = PACKAGES;
    const packages = (await loadStudent360("sp_1", NOW))!.packages;
    if (!packages.ok) throw new Error("expected a packages section");

    // 8 x 1,500.00 = 12,000.00 bought; 5 left unused = 7,500.00 still owed.
    const live = packages.data.rows.find((row) => row.id === "pk_live")!;
    expect(live.value).toBe("12000.00");
    expect(live.remainingValue).toBe("7500.00");
    expect(live.ratePerSession).toBe("1500.00");
    expect(live.tutorName).toBe("Ajay V");
  });

  it("counts only live packages as a liability", async () => {
    /**
     * The cancelled row is worth 10 x 2,000.00 = 20,000.00 of UNUSED sessions,
     * so a naive sum would report 27,500.00 owed. It owes nothing: it was
     * cancelled. Counting it would overstate the liability by more than the
     * real figure.
     */
    plan["tuitionPackage.findMany"] = PACKAGES;
    const packages = (await loadStudent360("sp_1", NOW))!.packages;
    if (!packages.ok) throw new Error("expected a packages section");

    expect(packages.data.liability).toBe("7500.00");
    expect(packages.data.sessionsRemaining).toBe(5);
    // Both rows are still SHOWN — the panel hides nothing, it just does not
    // count a cancelled package as money owed.
    expect(packages.data.rows).toHaveLength(2);
  });

  it("never lets an over-used package read as the student owing service", async () => {
    // `sessionsUsed` is never decremented, but a correction could overshoot.
    // A negative remainder would subtract from the liability and, with one
    // package, invert its sign.
    plan["tuitionPackage.findMany"] = [{ ...PACKAGES[0]!, sessionsUsed: 99 }];
    const packages = (await loadStudent360("sp_1", NOW))!.packages;
    if (!packages.ok) throw new Error("expected a packages section");

    expect(packages.data.liability).toBe("0.00");
    expect(packages.data.sessionsRemaining).toBe(0);
    expect(packages.data.rows[0]!.remainingValue).toBe("0.00");
  });

  it("does not query packages without money.view", async () => {
    // Same rule as payments: a package carries a rate, so no amount may reach
    // this process without the capability.
    showMoney = false;
    const packages = (await loadStudent360("sp_1", NOW))!.packages;
    if (!packages.ok) throw new Error("expected a packages section");

    expect(packages.data.visible).toBe(false);
    expect(packages.data.rows).toEqual([]);
    expect(packages.data.liability).toBe("0.00");
    expect(calls).not.toContain("tuitionPackage.findMany");
  });
});

describe("loadStudent360 — conversations", () => {
  const THREADS = [
    {
      id: "conv_1",
      status: "active",
      permanent: true,
      lastMessageAt: new Date("2026-11-09T12:00:00.000Z"),
      createdAt: new Date("2026-10-01T00:00:00.000Z"),
      tutorId: "user_9",
      tutor: { firstName: "Priya", lastName: "Menon", username: "priya" },
      _count: { messages: 12 },
    },
    {
      id: "conv_2",
      status: "closed",
      permanent: false,
      lastMessageAt: null,
      createdAt: new Date("2026-08-01T00:00:00.000Z"),
      tutorId: "user_8",
      tutor: null,
      _count: { messages: 0 },
    },
  ];

  it("counts only messages the student did not send as unread", async () => {
    plan["conversation.findMany"] = THREADS;
    plan["message.groupBy"] = [{ conversationId: "conv_1", _count: { _all: 4 } }];
    // total/active are counted across every thread, not off the 50-row page,
    // so they come from their own grouped query.
    plan["conversation.groupBy"] = [
      { status: "active", _count: { _all: 1 } },
      { status: "closed", _count: { _all: 1 } },
    ];

    const threads = (await loadStudent360("sp_1", NOW))!.threads;
    if (!threads.ok) throw new Error("expected a threads section");

    expect(threads.data.rows[0]!.unreadFromTutor).toBe(4);
    expect(threads.data.rows[0]!.messageCount).toBe(12);
    // A thread the grouped count returned nothing for reads zero, not
    // undefined — an empty cell in the table is a bug report waiting to happen.
    expect(threads.data.rows[1]!.unreadFromTutor).toBe(0);
    expect(threads.data.total).toBe(2);
    expect(threads.data.active).toBe(1);
    expect(threads.data.rows[1]!.tutor).toBe("Deleted account");
    expect(threads.data.rows[0]!.permanent).toBe(true);

    const where = (args["message.groupBy"]![0] as {
      where: { senderId: { not: string }; conversationId: { in: string[] }; deletedAt: null };
    }).where;
    expect(where.senderId).toEqual({ not: "user_1" });
    expect(where.conversationId.in).toEqual(["conv_1", "conv_2"]);
    // An unsent message is not an unread one.
    expect(where.deletedAt).toBeNull();
  });

  it("counts past the 50-row page cap rather than reporting the page length", async () => {
    /**
     * `total` used to be `rows.length`, which says "50 threads" however many
     * there are. The tutor module already counted separately and `audit.total`
     * in this very module does too, so this was inconsistent with both its
     * sibling and itself.
     */
    plan["conversation.findMany"] = THREADS;
    plan["conversation.groupBy"] = [
      { status: "active", _count: { _all: 44 } },
      { status: "closed", _count: { _all: 16 } },
    ];

    const threads = (await loadStudent360("sp_1", NOW))!.threads;
    if (!threads.ok) throw new Error("expected a threads section");

    expect(threads.data.rows).toHaveLength(2);
    expect(threads.data.total).toBe(60);
    expect(threads.data.active).toBe(44);
  });

  it("reads an empty inbox as zero threads rather than throwing on the grouped count", async () => {
    const threads = (await loadStudent360("sp_1", NOW))!.threads;
    if (!threads.ok) throw new Error("expected a threads section");
    expect(threads.data).toEqual({ rows: [], total: 0, active: 0 });
  });

  it("counts a single closed thread as one thread and none active", async () => {
    plan["conversation.findMany"] = [THREADS[1]!];
    plan["conversation.groupBy"] = [{ status: "closed", _count: { _all: 1 } }];
    const threads = (await loadStudent360("sp_1", NOW))!.threads;
    if (!threads.ok) throw new Error("expected a threads section");
    expect(threads.data.total).toBe(1);
    expect(threads.data.active).toBe(0);
  });
});

describe("loadStudent360 — reviews", () => {
  it("does not search on a name too short to belong to one person", async () => {
    // "Jo" would match half the table and present strangers' reviews as this
    // student's, so the query is not issued at all.
    plan["user.findUnique"] = { ...USER, firstName: "Jo", lastName: null };
    const reviews = (await loadStudent360("sp_1", NOW))!.reviews;
    if (!reviews.ok) throw new Error("expected a reviews section");

    expect(reviews.data.rows).toEqual([]);
    expect(reviews.data.searchedFor).toBe("Jo");
    expect(reviews.data.matchedByName).toBe(true);
    expect(calls).not.toContain("tutorReview.findMany");
  });

  it("matches on the display name and says that is what it did", async () => {
    plan["tutorReview.findMany"] = [
      {
        id: "rev_1",
        rating: 5,
        quote: "Priya got him from a 5 to a 7 in two terms.",
        status: "published",
        createdAt: new Date("2026-10-20T00:00:00.000Z"),
        tutor: { id: "tutor_1", displayName: "Priya Menon" },
      },
      {
        id: "rev_2",
        rating: 4,
        quote: "Good sessions.",
        status: "draft",
        createdAt: new Date("2026-09-20T00:00:00.000Z"),
        tutor: null,
      },
    ];

    const reviews = (await loadStudent360("sp_1", NOW))!.reviews;
    if (!reviews.ok) throw new Error("expected a reviews section");

    expect(reviews.data.searchedFor).toBe("Aarav Sharma");
    expect(reviews.data.rows[0]!.tutorName).toBe("Priya Menon");
    expect(reviews.data.rows[0]!.tutorId).toBe("tutor_1");
    // The tutor row is gone: an empty id rather than a link to nowhere.
    expect(reviews.data.rows[1]!.tutorName).toBe("Unknown tutor");
    expect(reviews.data.rows[1]!.tutorId).toBe("");

    expect(args["tutorReview.findMany"]![0]).toMatchObject({
      where: { authorName: { equals: "Aarav Sharma", mode: "insensitive" } },
    });
  });
});

describe("loadStudent360 — consent, activity and the audit trail", () => {
  it("hands consent rows back as they are, newest first", async () => {
    const rows = [
      {
        id: "con_1",
        kind: "recording",
        granted: true,
        statement: "I agree that IB Gram may record my child's online classes.",
        createdAt: new Date("2026-03-01T00:00:00.000Z"),
        revokedAt: null,
      },
    ];
    plan["consentRecord.findMany"] = rows;

    const consents = (await loadStudent360("sp_1", NOW))!.consents;
    if (!consents.ok) throw new Error("expected a consents section");
    expect(consents.data).toEqual(rows.map((row) => ({ ...row, given: "Yes" })));
    expect(args["consentRecord.findMany"]![0]).toMatchObject({ where: { userId: "user_1" } });
  });

  describe("the Given column reads a parent's agreement the way checkout does", () => {
    /**
     * Review: every granted row read "Yes", guardian-email requests and the
     * student's own ticks included, on the screen an operator opens for a
     * "consent missing" ticket — while checkout refused all of them.
     */
    const at = new Date("2026-03-01T00:00:00.000Z");
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      kind: "parent-for-minor",
      granted: true,
      statement: "I am the parent or legal guardian of this student, who is under 18.",
      createdAt: at,
      revokedAt: null,
      grantedByUserId: null,
      confirmedAt: null,
      ...extra,
    });
    const ROWS = [
      row("by_parent", { grantedByUserId: "user_2" }),
      row("by_staff", { grantedByUserId: "staff_9" }),
      row("by_owner", { grantedByUserId: "env:owner" }),
      row("pending"),
      row("confirmed", { confirmedAt: at }),
      row("tick"),
      // Withdrawn by staff: still never a grant checkout counted.
      row("tick_withdrawn", { revokedAt: at }),
      row("refused", { granted: false, grantedByUserId: "staff_9" }),
      row("marketing", { kind: "marketing" }),
    ];

    beforeEach(() => {
      plan["consentRecord.findMany"] = (callArgs: unknown) =>
        // The guardian-email lookup: the two rows that carry a token hash.
        "confirmTokenHash" in (callArgs as { where: object }).where ? [{ id: "pending" }, { id: "confirmed" }] : ROWS;
      plan["user.findMany"] = [
        { id: "user_2", firstName: "Meera", lastName: "Sharma", username: "meera", staffMember: null },
        { id: "staff_9", firstName: "Asha", lastName: "Nair", username: "asha", staffMember: { id: "sm_9" } },
      ];
    });

    it("says Yes only for a grant that counts, naming who gave it, and why the rest do not", async () => {
      const consents = (await loadStudent360("sp_1", NOW))!.consents;
      if (!consents.ok) throw new Error("expected a consents section");

      const tick = "No. The student's own tick, which a linked parent or the office has to confirm.";
      expect(Object.fromEntries(consents.data.map((c) => [c.id, c.given]))).toEqual({
        // Masked like the rest of the family for a viewer without contact details.
        by_parent: "Yes, by Meera S.",
        by_staff: "Yes, by the office (Asha Nair)",
        by_owner: "Yes, by the office (owner)",
        pending:
          "No. Requested by the student by email and not yet confirmed by a parent; a linked parent or the office has to give it.",
        confirmed:
          "No. A guardian confirmed the student's email request, which does not clear a paid booking; a linked parent or the office has to give it.",
        tick,
        tick_withdrawn: tick,
        refused: "Refused, by the office (Asha Nair)",
        marketing: "Yes",
      });
      // No account id travels to the page with the row.
      expect(JSON.stringify(consents.data)).not.toContain("user_2");
    });

    it("matches the token hash in the database and never selects it", async () => {
      await loadStudent360("sp_1", NOW);
      const [main, emailed] = args["consentRecord.findMany"]! as Array<{ where: object; select: object }>;
      expect(main!.select).toMatchObject({ grantedByUserId: true, confirmedAt: true });
      expect(emailed).toEqual({
        where: { id: { in: ["pending", "confirmed", "tick", "tick_withdrawn"] }, confirmTokenHash: { not: null } },
        select: { id: true },
      });
      expect(Object.keys(main!.select)).not.toContain("confirmTokenHash");
    });

    it("gives a viewer who reads contact details the grantor's full name", async () => {
      showContact = true;
      const consents = (await loadStudent360("sp_1", NOW))!.consents;
      if (!consents.ok) throw new Error("expected a consents section");
      expect(consents.data.find((c) => c.id === "by_parent")!.given).toBe("Yes, by Meera Sharma");
    });
  });

  it("reads activity and audit against both the account and the profile id", async () => {
    await loadStudent360("sp_1", NOW);
    // Rows are written against whichever id the writing code held, so reading
    // only one of them silently halves the trail.
    expect(args["activityLog.findMany"]![0]).toMatchObject({
      where: { entityId: { in: ["user_1", "sp_1"] } },
    });
    expect(args["auditLog.findMany"]![0]).toMatchObject({
      where: { OR: expect.arrayContaining([{ entityId: { in: ["user_1", "sp_1"] } }]) },
    });
    expect(args["auditLog.count"]![0]).toMatchObject({
      where: { OR: expect.arrayContaining([{ entityId: { in: ["user_1", "sp_1"] } }]) },
    });
  });

  it("reads the audit rows of the student's packages, so an assignment shows here", async () => {
    // `package.assign` is audited against the package it created, not the student.
    plan["tuitionPackage.findMany"] = [{ id: "pk_1" }];
    await loadStudent360("sp_1", NOW);
    expect(args["auditLog.findMany"]![0]).toMatchObject({
      where: { OR: expect.arrayContaining([{ entityId: { in: ["user_1", "sp_1", "pk_1"] } }]) },
    });
  });

  it("reads against the account alone when there is no profile row", async () => {
    plan["studentProfile.findFirst"] = null;
    await loadStudent360("user_1", NOW);
    expect(args["auditLog.findMany"]![0]).toMatchObject({
      where: { OR: expect.arrayContaining([{ entityId: { in: ["user_1"] } }]) },
    });
  });

  it("names the fields an audit row changed, including an own __proto__ key", async () => {
    // JSON.parse, not a literal: `{ __proto__: {} }` in an object literal sets
    // the prototype. Read as `before["__proto__"]` this would find
    // Object.prototype, which stringifies to "{}" and compares as unchanged —
    // so a tampered payload would be the one change the trail did not report.
    plan["auditLog.findMany"] = [
      {
        id: "audit_1",
        action: "student.update",
        metadata: { reason: "Parent asked us to correct the school name." },
        beforeJson: { status: "new", school: "Pathways" },
        afterJson: JSON.parse('{"status":"new","school":"Pathways World School","__proto__":{}}'),
        createdAt: new Date("2026-11-03T00:00:00.000Z"),
        actor: { firstName: "Asha", lastName: "Nair", username: "asha" },
      },
    ];
    plan["auditLog.count"] = 57;

    const audit = (await loadStudent360("sp_1", NOW))!.audit;
    if (!audit.ok) throw new Error("expected an audit section");

    expect(audit.data.rows[0]!.changedFields).toEqual(["school", "__proto__"]);
    expect(audit.data.rows[0]!.actor).toBe("Asha Nair");
    expect(audit.data.rows[0]!.reason).toBe("Parent asked us to correct the school name.");
    // Counted separately from the page of rows, so the figure stays right past
    // the 40-row cap.
    expect(audit.data.total).toBe(57);
  });

  it("does not name a money field an audit row changed for a viewer without money.view", async () => {
    const row = {
      id: "audit_2",
      action: "package.topup",
      entityType: "TuitionPackage",
      metadata: { reason: "Family asked for four more sessions." },
      beforeJson: { sessionsTotal: 8, ratePerSession: "1500.00" },
      afterJson: { sessionsTotal: 12, ratePerSession: "1800.00" },
      createdAt: new Date("2026-11-04T00:00:00.000Z"),
      actor: null,
    };
    plan["auditLog.findMany"] = [row];

    showMoney = false;
    const without = (await loadStudent360("sp_1", NOW))!.audit;
    if (!without.ok) throw new Error("expected an audit section");
    expect(without.data.rows[0]!.changedFields).toEqual(["sessionsTotal"]);

    showMoney = true;
    const withMoney = (await loadStudent360("sp_1", NOW))!.audit;
    if (!withMoney.ok) throw new Error("expected an audit section");
    expect(withMoney.data.rows[0]!.changedFields).toEqual(["sessionsTotal", "ratePerSession"]);
  });

  it("lists at most twelve fields when there is no before image to diff against", async () => {
    const after: Record<string, string> = {};
    for (let index = 0; index < 14; index += 1) after[`field_${index}`] = "x";
    plan["auditLog.findMany"] = [
      {
        id: "audit_1",
        action: "student.create",
        metadata: null,
        beforeJson: null,
        afterJson: after,
        createdAt: NOW,
        actor: null,
      },
    ];

    const audit = (await loadStudent360("sp_1", NOW))!.audit;
    if (!audit.ok) throw new Error("expected an audit section");
    // A one-line summary, not the payload: fourteen column names in a table
    // cell is the same as none.
    expect(audit.data.rows[0]!.changedFields).toHaveLength(12);
    expect(audit.data.rows[0]!.changedFields[0]).toBe("field_0");
  });

  it("reports no changed fields when the payload is not an object", async () => {
    plan["auditLog.findMany"] = [
      {
        id: "audit_1",
        action: "student.view",
        metadata: null,
        beforeJson: null,
        afterJson: null,
        createdAt: NOW,
        actor: null,
      },
    ];
    const audit = (await loadStudent360("sp_1", NOW))!.audit;
    if (!audit.ok) throw new Error("expected an audit section");
    expect(audit.data.rows[0]!.changedFields).toEqual([]);
  });

  it("falls back to the username the audit row recorded when the actor is gone", async () => {
    // What the cutover owner's rows look like: `mutateAs` stores actorId as
    // null for an `env:` id but writes actorUsername into the metadata, and the
    // actorId foreign key is SetNull — so reading only the relation attributes
    // every one of those changes to nobody.
    plan["auditLog.findMany"] = [
      {
        id: "audit_1",
        action: "student.soft-delete",
        metadata: { actorUsername: "  owner  ", reason: "   " },
        beforeJson: null,
        afterJson: null,
        createdAt: NOW,
        actor: null,
      },
    ];
    const audit = (await loadStudent360("sp_1", NOW))!.audit;
    if (!audit.ok) throw new Error("expected an audit section");
    expect(audit.data.rows[0]!.actor).toBe("owner");
    // A whitespace-only reason is no reason.
    expect(audit.data.rows[0]!.reason).toBeNull();
  });

  it("reads 'Unknown' only when nothing on the row names an actor", async () => {
    plan["auditLog.findMany"] = [
      {
        id: "audit_1",
        action: "student.status",
        metadata: ["not", "an", "object"],
        beforeJson: null,
        afterJson: null,
        createdAt: NOW,
        actor: null,
      },
    ];
    const audit = (await loadStudent360("sp_1", NOW))!.audit;
    if (!audit.ok) throw new Error("expected an audit section");
    expect(audit.data.rows[0]!.actor).toBe("Unknown");
    expect(audit.data.rows[0]!.reason).toBeNull();
  });

  it("reads an empty trail for an account nothing has happened to", async () => {
    const record = (await loadStudent360("sp_1", NOW))!;
    const audit = record.audit;
    const activity = record.activity;
    if (!audit.ok || !activity.ok) throw new Error("expected both sections");
    expect(audit.data).toEqual({ rows: [], total: 0 });
    expect(activity.data).toEqual([]);
  });
});

describe("loadStudent360 — family changes on the audit trail", () => {
  /**
   * A family change is filed on the family, on a member's row (the student
   * side's older rows carry nothing else), or on another member's account with
   * the family in its metadata, as the console's change to a parent's chat is.
   * The records operators open are the students', so each covered student's
   * trail has to show it. The mock answers the WHERE the way Postgres would,
   * for the filters the trail uses, and refuses any other.
   */
  function matchesWhere(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, condition]) => {
      if (key === "OR") return (condition as Array<Record<string, unknown>>).some((clause) => matchesWhere(row, clause));
      if (typeof condition !== "object" || condition === null) return row[key] === condition;
      if ("in" in condition) return (condition as { in: unknown[] }).in.includes(row[key]);
      if ("gte" in condition || "lte" in condition) {
        const { gte, lte } = condition as { gte?: Date; lte?: Date };
        const at = (row[key] as Date).getTime();
        return (!gte || at >= gte.getTime()) && (!lte || at <= lte.getTime());
      }
      if ("path" in condition) {
        const { path, equals } = condition as { path: string[]; equals: unknown };
        let value: unknown = row[key];
        for (const step of path) value = value && typeof value === "object" ? (value as Record<string, unknown>)[step] : undefined;
        return value === equals;
      }
      throw new Error(`This mock cannot answer ${key}: ${JSON.stringify(condition)}`);
    });
  }

  const DIYA = {
    ...USER,
    id: "user_4",
    email: "diya.sharma@gmail.com",
    username: "diya",
    firstName: "Diya",
    createdAt: new Date("2026-03-01T00:00:00.000Z"),
  };
  const HOUSEHOLD = {
    ...FAMILY,
    members: [
      ...FAMILY.members,
      {
        id: "fm_4",
        userId: DIYA.id,
        role: "student",
        isPrimary: false,
        joinedAt: new Date("2026-03-01T00:00:00.000Z"),
        leftAt: null,
        user: { id: DIYA.id, firstName: "Diya", lastName: "Sharma", username: "diya", email: DIYA.email, status: "active" },
      },
    ],
  };
  const OTHER = {
    ...FAMILY,
    id: "fam_2",
    name: "Rao household",
    members: [{ ...FAMILY.members[0]!, id: "fm_9", userId: "user_9", user: { ...FAMILY.members[0]!.user, id: "user_9" } }],
  };

  const row = (id: string, fields: Record<string, unknown>) => ({
    id,
    metadata: null,
    beforeJson: null,
    afterJson: null,
    createdAt: NOW,
    actor: { firstName: "Asha", lastName: "Nair", username: "asha" },
    ...fields,
  });
  const ROWS = [
    // The console's change to Meera's chat: on her account, the family in its metadata.
    row("console_chat", {
      action: "family.parent_permissions_changed",
      entityType: "User",
      entityId: "user_2",
      metadata: { familyId: "fam_1", reason: "Both students asked us on the phone." },
      beforeJson: { permissions: {} },
      afterJson: { permissions: { chat: true } },
    }),
    // Diya's own change from her account page, on Meera's membership.
    row("student_chat", {
      action: "family.parent_permissions_changed",
      entityType: "FamilyMember",
      entityId: "fm_2",
      metadata: { familyId: "fam_1" },
      beforeJson: { permissions: { chat: true } },
      afterJson: { permissions: {} },
      actor: { firstName: "Diya", lastName: "Sharma", username: "diya" },
    }),
    // Written before these rows carried the family: found by the membership alone.
    row("old_removal", { action: "family.parent_removed", entityType: "FamilyMember", entityId: "fm_3", afterJson: { leftAt: "2026-05-01" } }),
    row("primary", { action: "family.primary.set", entityType: "Family", entityId: "fam_1", afterJson: { primaryContactId: "user_2" } }),
    // Another household's, and Meera's own account business: on neither student's trail.
    row("other_add", { action: "family.member.add", entityType: "User", entityId: "user_9", metadata: { familyId: "fam_2" } }),
    row("other_end", { action: "family.member.end", entityType: "FamilyMember", entityId: "fm_9", metadata: { familyId: "fam_2" } }),
    row("other_primary", { action: "family.primary.set", entityType: "Family", entityId: "fam_2" }),
    row("parent_reset", { action: "student.password_reset_sent", entityType: "User", entityId: "user_2", metadata: { via: "backend" } }),
  ];
  const HOUSEHOLD_ROWS = ["console_chat", "student_chat", "old_removal", "primary"];

  const whereOf = (callArgs: unknown) => (callArgs as { where: Record<string, unknown> }).where;

  beforeEach(() => {
    plan["family.findMany"] = (callArgs: unknown) => {
      const userId = (whereOf(callArgs) as { members: { some: { userId: string } } }).members.some.userId;
      return [HOUSEHOLD, OTHER].filter((family) => family.members.some((member) => member.userId === userId));
    };
    plan["auditLog.findMany"] = (callArgs: unknown) => ROWS.filter((entry) => matchesWhere(entry, whereOf(callArgs)));
    plan["auditLog.count"] = (callArgs: unknown) => ROWS.filter((entry) => matchesWhere(entry, whereOf(callArgs))).length;
  });

  async function trailOf(student: typeof USER) {
    plan["studentProfile.findFirst"] = student.id === USER.id ? PROFILE : null;
    plan["user.findUnique"] = student;
    const record = (await loadStudent360(student.id, NOW))!;
    if (!record.audit.ok) throw new Error("expected an audit section");
    return record.audit.data;
  }

  it("shows the console's change to a parent's chat on each student it covers", async () => {
    for (const student of [USER, DIYA]) {
      const trail = await trailOf(student);
      expect(trail.rows.find((entry) => entry.id === "console_chat"), `${student.firstName}'s record`).toMatchObject({
        action: "family.parent_permissions_changed",
        actor: "Asha Nair",
        reason: "Both students asked us on the phone.",
        changedFields: ["permissions"],
      });
    }
  });

  it("shows a student's own change to a parent on their record and their sibling's, and nothing from another household", async () => {
    for (const student of [DIYA, USER]) {
      const trail = await trailOf(student);
      expect(trail.rows.map((entry) => entry.id).sort(), `${student.firstName}'s record`).toEqual([...HOUSEHOLD_ROWS].sort());
      // The count reads the same rows as the list.
      expect(trail.total).toBe(HOUSEHOLD_ROWS.length);
    }
    expect(args["auditLog.count"]!.map(whereOf)).toEqual(args["auditLog.findMany"]!.map(whereOf));
  });

  it("shows family rows without money.view, and still reads no package without it", async () => {
    showMoney = false;
    const trail = await trailOf(USER);
    expect(trail.rows.map((entry) => entry.id).sort()).toEqual([...HOUSEHOLD_ROWS].sort());
    expect(calls).not.toContain("tuitionPackage.findMany");
  });

  it("still reads the trail when the Family table is not there yet", async () => {
    plan["family.findMany"] = Object.assign(new Error('relation "Family" does not exist'), { code: "P2021" });
    plan["auditLog.findMany"] = [ROWS[0]];

    const record = (await loadStudent360("sp_1", NOW))!;
    expect(record.families.ok).toBe(false);
    if (!record.audit.ok) throw new Error("expected an audit section");
    expect(record.audit.data.rows.map((entry) => entry.id)).toEqual(["console_chat"]);
  });

  const MEERA = { ...USER, id: "user_2", email: "meera.sharma@gmail.com", username: "meera", firstName: "Meera" };
  const RAJ = { ...USER, id: "user_3", email: "raj.sharma@gmail.com", username: "raj", firstName: "Raj" };
  const at = (iso: string) => new Date(iso);
  const idsOf = (trail: { rows: Array<{ id: string }> }) => trail.rows.map((entry) => entry.id).sort();

  function answer(rows: Array<Record<string, unknown>>) {
    plan["auditLog.findMany"] = (callArgs: unknown) => rows.filter((entry) => matchesWhere(entry, whereOf(callArgs)));
    plan["auditLog.count"] = (callArgs: unknown) => rows.filter((entry) => matchesWhere(entry, whereOf(callArgs))).length;
  }

  it("names an entityId in every branch, so an AuditLog index finds the family rows and the family filter only narrows them", async () => {
    // A metadata filter on its own is served by no index: Postgres read the
    // whole of AuditLog for it, on every record of anyone in a family.
    plan["family.findMany"] = [{ ...HOUSEHOLD, consents: [{ id: "con_1", createdAt: at("2026-04-10T10:00:00.000Z") }] }];
    await trailOf(USER);

    const branches = whereOf(args["auditLog.findMany"]![0]).OR as Array<Record<string, unknown>>;
    expect(branches.length).toBeGreaterThan(4);
    expect(branches.filter((branch) => !("entityId" in branch))).toEqual([]);
    // The one with no id to name, for consent.record rows written before they
    // named their consent, is held to a two-minute window on the
    // (entityType, entityId, createdAt) index.
    const unnamed = branches.filter((branch) => branch.entityId === null);
    expect(unnamed).toHaveLength(1);
    expect(unnamed[0]).toMatchObject({ entityType: "ConsentRecord", createdAt: { gte: expect.any(Date), lte: expect.any(Date) } });
    const window = unnamed[0]!.createdAt as { gte: Date; lte: Date };
    expect(window.lte.getTime() - window.gte.getTime()).toBeLessThanOrEqual(2 * 60_000);
    expect(whereOf(args["auditLog.count"]![0])).toEqual(whereOf(args["auditLog.findMany"]![0]));
  });

  it("shows a parent the student removed the household's changes up to the day they left, and their own removal after it", async () => {
    // Aarav removed Raj (fm_3) from his account page on 1 May.
    answer([
      row("before", { action: "family.primary.set", entityType: "Family", entityId: "fam_1", metadata: { familyId: "fam_1" }, createdAt: at("2026-04-01T00:00:00.000Z") }),
      // removeLinkedParent stamps leftAt, then writes this row a few milliseconds later.
      row("raj_removed", {
        action: "family.parent_removed",
        entityType: "FamilyMember",
        entityId: "fm_3",
        metadata: { familyId: "fam_1" },
        createdAt: at("2026-05-01T00:00:00.040Z"),
        actor: { firstName: "Aarav", lastName: "Sharma", username: "aarav" },
      }),
      row("after", {
        action: "family.parent_permissions_changed",
        entityType: "User",
        entityId: "user_2",
        metadata: { familyId: "fam_1", reason: "Both students asked us on the phone." },
        createdAt: at("2026-06-01T00:00:00.000Z"),
      }),
      row("after_member", { action: "family.parent_removed", entityType: "FamilyMember", entityId: "fm_2", metadata: { familyId: "fam_1" }, createdAt: at("2026-06-02T00:00:00.000Z") }),
      row("raj_own", { action: "student.update", entityType: "User", entityId: "user_3", createdAt: at("2026-07-01T00:00:00.000Z") }),
    ]);

    const raj = await trailOf(RAJ);
    expect(idsOf(raj)).toEqual(["before", "raj_own", "raj_removed"]);
    expect(raj.total).toBe(3);
    // Somebody still in the family sees all of it, and none of Raj's own account.
    expect(idsOf(await trailOf(USER))).toEqual(["after", "after_member", "before", "raj_removed"]);
  });

  it("shows a student added by mistake and taken out only what happened to the household before they left", async () => {
    const KABIR = { ...USER, id: "user_6", email: "kabir.rao@gmail.com", username: "kabir", firstName: "Kabir", lastName: "Rao" };
    const kabir = {
      ...FAMILY.members[0]!,
      id: "fm_6",
      userId: KABIR.id,
      joinedAt: at("2026-04-20T00:00:00.000Z"),
      leftAt: at("2026-04-21T00:00:00.000Z") as Date | null,
      user: { ...FAMILY.members[0]!.user, id: KABIR.id, firstName: "Kabir", lastName: "Rao", username: "kabir" },
    };
    plan["family.findMany"] = [{ ...HOUSEHOLD, members: [...HOUSEHOLD.members, kabir] }];
    answer([
      row("primary", { action: "family.primary.set", entityType: "Family", entityId: "fam_1", metadata: { familyId: "fam_1" }, createdAt: at("2026-04-01T00:00:00.000Z") }),
      row("added", { action: "family.member.add", entityType: "User", entityId: "user_6", metadata: { familyId: "fam_1" }, createdAt: at("2026-04-20T00:00:00.000Z") }),
      row("ended", {
        action: "family.member.end",
        entityType: "FamilyMember",
        entityId: "fm_6",
        metadata: { familyId: "fam_1", reason: "Added to the wrong family by mistake." },
        createdAt: at("2026-04-21T00:00:00.030Z"),
      }),
      row("later_chat", { action: "family.parent_permissions_changed", entityType: "User", entityId: "user_2", metadata: { familyId: "fam_1", reason: "Both students asked us on the phone." }, createdAt: at("2026-06-01T00:00:00.000Z") }),
      row("later_join", { action: "family.member.add", entityType: "User", entityId: "user_4", metadata: { familyId: "fam_1" }, createdAt: at("2026-07-01T00:00:00.000Z") }),
    ]);

    expect(idsOf(await trailOf(KABIR))).toEqual(["added", "ended", "primary"]);
    // The household's own records keep Kabir's spell.
    expect(idsOf(await trailOf(DIYA))).toEqual(["added", "ended", "later_chat", "later_join", "primary"]);
  });

  it("reads a member who left and came back as in the household, and one who left twice up to the last time", async () => {
    const back = { ...FAMILY.members[2]!, id: "fm_5", joinedAt: at("2026-08-01T00:00:00.000Z"), leftAt: null as Date | null };
    answer([
      // Between Raj's two spells.
      row("gap", { action: "family.primary.set", entityType: "Family", entityId: "fam_1", metadata: { familyId: "fam_1" }, createdAt: at("2026-06-01T00:00:00.000Z") }),
      row("back", { action: "family.parent_permissions_changed", entityType: "User", entityId: "user_2", metadata: { familyId: "fam_1" }, createdAt: at("2026-08-15T00:00:00.000Z") }),
      row("later", { action: "family.parent_removed", entityType: "FamilyMember", entityId: "fm_2", metadata: { familyId: "fam_1" }, createdAt: at("2026-10-01T00:00:00.000Z") }),
    ]);

    // In again since August: the first spell's leftAt is not where the record stops.
    plan["family.findMany"] = [{ ...HOUSEHOLD, members: [...HOUSEHOLD.members, back] }];
    expect(idsOf(await trailOf(RAJ))).toEqual(["back", "gap", "later"]);

    // Left again on 1 September: up to then, like any member who left.
    plan["family.findMany"] = [{ ...HOUSEHOLD, members: [...HOUSEHOLD.members, { ...back, leftAt: at("2026-09-01T00:00:00.000Z") }] }];
    expect(idsOf(await trailOf(RAJ))).toEqual(["back", "gap"]);
  });

  it("finds the console's consent rows through the family's consents, and not another household's from the same minute", async () => {
    const recorded = at("2026-04-10T10:00:00.000Z");
    plan["family.findMany"] = (callArgs: unknown) => {
      const userId = (whereOf(callArgs) as { members: { some: { userId: string } } }).members.some.userId;
      return [
        { ...HOUSEHOLD, consents: [{ id: "con_1", createdAt: recorded }] },
        { ...OTHER, consents: [{ id: "con_2", createdAt: recorded }] },
      ].filter((family) => family.members.some((member) => member.userId === userId));
    };
    answer([
      // Written before consent.record named its consent: no entityId, matched by
      // time to it, as both are written in one transaction.
      row("recorded", {
        action: "consent.record",
        entityType: "ConsentRecord",
        entityId: null,
        metadata: { kind: "recording", familyId: "fam_1" },
        createdAt: at("2026-04-10T10:00:00.006Z"),
      }),
      // A withdrawal written before it carried the family: found by the consent's id.
      row("withdrawn", {
        action: "consent.revoke",
        entityType: "ConsentRecord",
        entityId: "con_1",
        metadata: { kind: "recording", reason: "The parent withdrew it by email." },
        createdAt: at("2026-05-20T00:00:00.000Z"),
      }),
      row("other_recorded", {
        action: "consent.record",
        entityType: "ConsentRecord",
        entityId: null,
        metadata: { kind: "recording", familyId: "fam_2" },
        createdAt: at("2026-04-10T10:00:00.009Z"),
      }),
      row("other_withdrawn", { action: "consent.revoke", entityType: "ConsentRecord", entityId: "con_2", metadata: { familyId: "fam_2" } }),
    ]);

    for (const student of [USER, DIYA]) {
      expect(idsOf(await trailOf(student)), `${student.firstName}'s record`).toEqual(["recorded", "withdrawn"]);
    }
  });

  it("shows a withdrawn parent invite on the record of each member of that family", async () => {
    // As admin/families/actions.ts files it: on the student the invite was about.
    answer([
      row("invite_revoked", {
        action: "family.invite_revoked",
        entityType: "User",
        entityId: "user_1",
        metadata: { familyId: "fam_1", inviteId: "inv_1", reason: "Sent to the wrong address." },
        beforeJson: { revokedAt: null },
        afterJson: { revokedAt: "2026-11-01T00:00:00.000Z" },
      }),
      row("other_invite", { action: "family.invite_revoked", entityType: "User", entityId: "user_9", metadata: { familyId: "fam_2", inviteId: "inv_2" } }),
    ]);

    for (const member of [USER, DIYA, MEERA]) {
      const trail = await trailOf(member);
      expect(trail.rows.map((entry) => entry.id), `${member.firstName}'s record`).toEqual(["invite_revoked"]);
      expect(trail.rows[0]).toMatchObject({ reason: "Sent to the wrong address.", changedFields: ["revokedAt"] });
    }
  });
});

describe("loadStudent360 — the clock", () => {
  it("derives every date figure from the `now` it was passed, not from the wall clock", async () => {
    plan["demoRequest.findMany"] = DEMO_REQUESTS;
    plan["demoBooking.findMany"] = bookingsByQuery;
    plan["message.findMany"] = MEET_CARDS;
    plan["family.findMany"] = [FAMILY];

    // A wall clock set well past every fixture date. Nothing in the record may
    // move, because `now` was given explicitly.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-06-01T00:00:00.000Z"));

    const record = (await loadStudent360("sp_1", NOW))!;
    const demos = record.demos;
    const sessions = record.sessions;
    const families = record.families;
    if (!demos.ok || !sessions.ok || !families.ok) throw new Error("expected three sections");

    expect(demos.data.nextAt).toEqual(new Date("2026-11-20T10:00:00.000Z"));
    expect(sessions.data.rows.find((row) => row.id === "msg_1")!.status).toBe("scheduled");
    expect(families.data.families[0]!.former.map((member) => member.id)).toEqual(["fm_3"]);
  });

  it("uses the real clock only as the default for a caller that gave none", async () => {
    plan["demoRequest.findMany"] = DEMO_REQUESTS;
    plan["demoBooking.findMany"] = bookingsByQuery;

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-06-01T00:00:00.000Z"));

    const demos = (await loadStudent360("sp_1"))!.demos;
    if (!demos.ok) throw new Error("expected a demos section");
    // Every demo is in the past by June 2027, so there is no next one.
    expect(demos.data.nextAt).toBeNull();
  });
});

describe("loadStudent360 — a student with nothing attached", () => {
  it("renders a complete empty record rather than throwing", async () => {
    // No family, no demos, no payments, no threads, no reviews, no consent, no
    // trail. The one case every new account is in, and the one most likely to
    // be opened by somebody wondering why a signup never got a demo.
    const record = (await loadStudent360("sp_1", NOW))!;

    for (const key of SECTION_KEYS) {
      expect(record[key].ok, `${key} should have loaded`).toBe(true);
    }

    expect(record.profileId).toBe("sp_1");
    expect(record.userId).toBe("user_1");
    expect(record.username).toBe("aarav");
    expect(record.accountType).toBe("student");
    expect(record.lastLoginAt).toEqual(new Date("2026-11-09T18:30:00.000Z"));
    expect(record.deletedAt).toBeNull();

    const { families, demos, sessions, payments, threads, reviews, consents, activity, audit } =
      record;
    if (
      !families.ok ||
      !demos.ok ||
      !sessions.ok ||
      !payments.ok ||
      !threads.ok ||
      !reviews.ok ||
      !consents.ok ||
      !activity.ok ||
      !audit.ok
    ) {
      throw new Error("expected every section to have loaded");
    }

    expect(families.data.parents).toEqual([]);
    expect(demos.data.total).toBe(0);
    expect(sessions.data.lastAt).toBeNull();
    expect(payments.data.paidTotal).toBe("0.00");
    expect(threads.data.total).toBe(0);
    expect(reviews.data.rows).toEqual([]);
    expect(consents.data).toEqual([]);
    expect(activity.data).toEqual([]);
    expect(audit.data.total).toBe(0);

    // The panels with no table behind them still say so in the payload, so the
    // page cannot present demo bookings as an attendance ledger by accident.
    // `packagesTracked` is gone from this list: Phase 5 built the table, and a
    // flag asserting its absence had become a false statement in the payload.
    // `ledgerTracked` went the same way (audit item 30): the class register is
    // read now, so an empty one is an empty register, not a missing table.
    expect(sessions.data.ledgerTracked).toBe(true);
    expect(reviews.data.matchedByName).toBe(true);
  });
});
