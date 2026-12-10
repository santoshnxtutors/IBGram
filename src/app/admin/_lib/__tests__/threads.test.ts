import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  /** Stored `FamilyMember.role` values. Null: the tables refuse, as below. */
  roles: null as string[] | null,
  /** The `where` each `user.count` was asked with. */
  counted: [] as unknown[],
}));

/**
 * Every delegate refuses, so the "the migration has not run" path can be
 * exercised. `P2021` is Prisma's "table does not exist"; the code must
 * recognise it by that code and never by the message text. A test that sets
 * `h.roles` gets a family table holding those roles and a user table that
 * counts nobody.
 *
 * Built inside the factory because `vi.mock` is hoisted above every top-level
 * declaration in the file — referencing one from here is a
 * `ReferenceError` at collection time.
 */
vi.mock("@/lib/db", () => {
  const missing = Object.assign(new Error("relation does not exist"), { code: "P2021" });
  const refuse = () => Promise.reject(missing);
  const delegate = {
    findMany: refuse,
    findFirst: refuse,
    findUnique: refuse,
    count: refuse,
    groupBy: refuse,
  };
  return {
    prisma: {
      thread: delegate,
      staffMember: delegate,
      familyMember: { ...delegate, groupBy: async () => (h.roles ? h.roles.map((role) => ({ role })) : refuse()) },
      user: {
        ...delegate,
        count: async ({ where }: { where: unknown }) => {
          if (!h.roles) return refuse();
          h.counted.push(where);
          return 0;
        },
        findMany: async () => (h.roles ? [] : refuse()),
      },
    },
  };
});

beforeEach(() => {
  h.roles = null;
  h.counted = [];
});

import { SLA_BREACH_MINUTES, SLA_DUE_MINUTES } from "@/lib/threads/types";

import {
  BROADCAST_USERS,
  EMPTY_FILTERS,
  MIGRATION_PENDING,
  audienceWhere,
  byWaitingLongestFirst,
  directPairKey,
  hasActiveFilter,
  listBroadcasts,
  listThreads,
  loadBroadcast,
  parentRoleSpellings,
  parseAudience,
  parseThreadFilters,
  personName,
  resolveAudience,
  threadWhere,
  type ThreadRow,
} from "../threads";

/**
 * The three pure pieces of the conversations surface.
 *
 * `threadWhere` and `audienceWhere` are the two clauses that decide who an
 * operator can read and who receives a message that cannot be recalled, so
 * they are asserted on directly rather than through a page render. The
 * visibility rules themselves are already tested in
 * `src/lib/threads/__tests__/participants.test.ts`; nothing here restates them.
 */

const NOW = new Date("2026-03-01T12:00:00.000Z");

function minutesAgo(minutes: number): Date {
  return new Date(NOW.getTime() - minutes * 60_000);
}

/** Only the fields the comparator reads. */
function row(waitingMinutes: number | null, lastMessageAt: Date): ThreadRow {
  return {
    id: `t-${waitingMinutes ?? "none"}-${lastMessageAt.getTime()}`,
    kind: "support",
    subject: null,
    status: "active",
    permanent: false,
    lastMessageAt,
    firstStaffReplyAt: null,
    createdAt: lastMessageAt,
    messageCount: 0,
    participants: [],
    waitingMinutes,
    sla: null,
  };
}

describe("parseThreadFilters", () => {
  it("defaults to everything, newest first", () => {
    expect(parseThreadFilters({})).toEqual(EMPTY_FILTERS);
  });

  it("refuses a kind that is not one of the four", () => {
    expect(parseThreadFilters({ kind: "gossip" }).kind).toBeNull();
    expect(parseThreadFilters({ kind: "support" }).kind).toBe("support");
  });

  it("refuses an SLA band it does not know", () => {
    expect(parseThreadFilters({ sla: "late" }).sla).toBeNull();
    expect(parseThreadFilters({ sla: "breached" }).sla).toBe("breached");
  });

  it("takes the first value when a param arrives repeated", () => {
    // `?kind=support&kind=team` is a legitimate URL and must not crash or
    // stringify to "support,team", which would match no kind at all.
    expect(parseThreadFilters({ kind: ["support", "team"] }).kind).toBe("support");
  });

  it("ignores a non-numeric or negative unanswered age", () => {
    expect(parseThreadFilters({ unanswered: "soon" }).unanswered).toBeNull();
    expect(parseThreadFilters({ unanswered: "-5" }).unanswered).toBeNull();
    expect(parseThreadFilters({ unanswered: "240" }).unanswered).toBe(240);
  });

  it("only accepts the two sorts it offers", () => {
    expect(parseThreadFilters({ sort: "waiting" }).sort).toBe("waiting");
    expect(parseThreadFilters({ sort: "alphabetical" }).sort).toBe("recent");
  });

  it("caps free text so a filter cannot carry a payload", () => {
    const long = "x".repeat(500);
    expect(parseThreadFilters({ who: long, city: long }).participant).toHaveLength(80);
    expect(parseThreadFilters({ who: long, city: long }).city).toHaveLength(80);
  });

  it("knows whether anything is narrowing the list", () => {
    expect(hasActiveFilter(EMPTY_FILTERS)).toBe(false);
    // The sort alone is not a filter — "unanswered longest first" shows the
    // same rows in a different order, so the empty state must not blame a
    // filter the operator has not set.
    expect(hasActiveFilter({ ...EMPTY_FILTERS, sort: "waiting" })).toBe(false);
    expect(hasActiveFilter({ ...EMPTY_FILTERS, city: "Gurgaon" })).toBe(true);
    expect(hasActiveFilter({ ...EMPTY_FILTERS, unanswered: 60 })).toBe(true);
  });
});

describe("threadWhere", () => {
  it("asks for nothing when nothing is filtered", () => {
    expect(threadWhere(EMPTY_FILTERS, NOW)).toEqual({});
  });

  it("matches a participant by name, username or email", () => {
    const where = threadWhere({ ...EMPTY_FILTERS, participant: "priya" }, NOW);
    const some = (where.participants as { some: { leftAt: null; user: { OR: unknown[] } } }).some;
    // Somebody who left is not a current participant, so they must not pull
    // the thread into a "who is in it" filter.
    expect(some.leftAt).toBeNull();
    expect(some.user.OR).toHaveLength(4);
  });

  it("looks for a city on both profiles, because User has none", () => {
    const serialised = JSON.stringify(threadWhere({ ...EMPTY_FILTERS, city: "Gurgaon" }, NOW));
    // The two profiles keep the city in different places. A tutor's is a row
    // per place they teach (`TutorLocation.cityName`); a student's is a plain
    // column. Asking only the student side is what would silently hide every
    // tutor, and `Tutor.city` — the obvious guess — does not exist.
    expect(serialised).toContain("tutorProfile");
    expect(serialised).toContain("cityName");
    expect(serialised).toContain("studentProfile");
    expect(serialised).not.toContain('"tutorProfile":{"city"');
  });

  it("keeps the participant and city filters as separate ANDed clauses", () => {
    // Both are `participants: { some: … }`. Merged into one `some` they would
    // mean "one person who is BOTH named Priya and in Gurgaon"; ANDed they mean
    // "somebody named Priya and somebody in Gurgaon", which is what the two
    // boxes on screen say.
    const where = threadWhere({ ...EMPTY_FILTERS, participant: "priya", city: "Gurgaon" }, NOW);
    expect(where.participants).toBeDefined();
    expect(where.AND).toHaveLength(1);
  });

  it("gates every SLA filter on an unanswered, active support thread", () => {
    const where = threadWhere({ ...EMPTY_FILTERS, sla: "breached" }, NOW);
    const clause = (where.AND as Array<Record<string, unknown>>)[0]!;
    expect(clause.kind).toBe("support");
    expect(clause.status).toBe("active");
    expect(clause.firstStaffReplyAt).toBeNull();
  });

  it("derives the band windows from the contract's constants", () => {
    const breached = threadWhere({ ...EMPTY_FILTERS, sla: "breached" }, NOW);
    const due = threadWhere({ ...EMPTY_FILTERS, sla: "due" }, NOW);
    const fresh = threadWhere({ ...EMPTY_FILTERS, sla: "fresh" }, NOW);

    const windowOf = (where: Record<string, unknown>) =>
      (where.AND as Array<{ createdAt: { gt?: Date; lte?: Date } }>)[0]!.createdAt;

    expect(windowOf(breached)).toEqual({ lte: minutesAgo(SLA_BREACH_MINUTES) });
    expect(windowOf(due)).toEqual({
      gt: minutesAgo(SLA_BREACH_MINUTES),
      lte: minutesAgo(SLA_DUE_MINUTES),
    });
    expect(windowOf(fresh)).toEqual({ gt: minutesAgo(SLA_DUE_MINUTES) });
  });

  it("lets the tighter of the two age cutoffs win", () => {
    // "due" caps age at 8h; "unanswered 24h+" is stricter, so the result must
    // be the 24h cutoff and not silently the looser one.
    const where = threadWhere({ ...EMPTY_FILTERS, sla: "due", unanswered: 1440 }, NOW);
    const createdAt = (where.AND as Array<{ createdAt: { gt?: Date; lte?: Date } }>)[0]!.createdAt;
    expect(createdAt.lte).toEqual(minutesAgo(1440));
  });
});

describe("byWaitingLongestFirst", () => {
  it("puts the longest wait first", () => {
    const rows = [row(10, NOW), row(600, NOW), row(120, NOW)];
    expect(rows.sort(byWaitingLongestFirst).map((r) => r.waitingMinutes)).toEqual([600, 120, 10]);
  });

  it("sorts threads nobody is waiting on to the bottom, newest first", () => {
    const old = row(null, minutesAgo(1000));
    const recent = row(null, minutesAgo(5));
    const waiting = row(30, minutesAgo(30));
    const sorted = [old, recent, waiting].sort(byWaitingLongestFirst);
    expect(sorted[0]).toBe(waiting);
    expect(sorted[1]).toBe(recent);
    expect(sorted[2]).toBe(old);
  });
});

describe("audienceWhere", () => {
  const SPELLINGS = ["parent", "guardian"];

  it("never includes a deleted account", () => {
    for (const type of ["student", "tutor", "parent", "all"] as const) {
      const where = audienceWhere({ type, city: "", status: "active" }, SPELLINGS);
      // A soft-deleted account being emailed turns a deletion request into a
      // complaint, so this is asserted for every audience and not just one.
      expect(where.deletedAt).toBeNull();
    }
  });

  it("picks people by account type", () => {
    expect(audienceWhere({ type: "student", city: "", status: "active" }, SPELLINGS).accountType).toBe("student");
    expect(audienceWhere({ type: "tutor", city: "", status: "active" }, SPELLINGS).accountType).toBe("tutor");
  });

  it("finds parents through a current family membership", () => {
    const where = audienceWhere({ type: "parent", city: "", status: "active" }, SPELLINGS);
    expect(where.accountType).toBeUndefined();
    expect(JSON.stringify(where)).toContain("familyMemberships");
    // A parent who left the family is no longer a parent on our records.
    expect(JSON.stringify(where)).toContain('"leftAt":null');
  });

  it("unions the three audiences for \"all\"", () => {
    const where = audienceWhere({ type: "all", city: "", status: "active" }, SPELLINGS);
    expect((where.OR as unknown[]).length).toBe(2);
  });

  it("carries the status through", () => {
    expect(audienceWhere({ type: "student", city: "", status: "suspended" }, SPELLINGS).status).toBe("suspended");
  });

  it("adds a city clause only when a city was given", () => {
    expect(audienceWhere({ type: "student", city: "", status: "active" }, SPELLINGS).AND).toBeUndefined();
    const where = audienceWhere({ type: "student", city: "Gurgaon", status: "active" }, SPELLINGS);
    expect(JSON.stringify(where.AND)).toContain("cityName");
    expect(JSON.stringify(where.AND)).toContain("studentProfile");
  });

  it("ANDs the city instead of overwriting the \"all\" audience", () => {
    // `all` owns the top-level OR. Writing the city into the same key would
    // replace "students, tutors and parents" with "anybody in Gurgaon" —
    // including staff accounts, which no audience is meant to reach.
    const where = audienceWhere({ type: "all", city: "Gurgaon", status: "active" }, SPELLINGS);
    expect((where.OR as unknown[]).length).toBe(2);
    expect((where.AND as unknown[]).length).toBe(1);
  });
});

/**
 * `FamilyMember.role` is free text and an import writes "Parent". Matched as
 * `in: ["parent", "guardian"]`, those parents were missing from both the
 * broadcast preview and the send.
 */
describe("the parent audience reads every stored spelling of the role", () => {
  const CLAUSE = (spellings: string[]) => ({ familyMemberships: { some: { role: { in: spellings }, leftAt: null } } });

  it("puts the spellings it is given into the parent clause, for parents and for all", () => {
    const spellings = ["parent", "Parent", " parent", "GUARDIAN"];
    expect(audienceWhere({ type: "parent", city: "", status: "active" }, spellings)).toMatchObject(CLAUSE(spellings));
    expect((audienceWhere({ type: "all", city: "", status: "active" }, spellings).OR as unknown[])[1]).toEqual(
      CLAUSE(spellings),
    );
  });

  it("lists the stored spellings that read as parent or guardian, and no other role", async () => {
    h.roles = ["student", "parent", "Parent", " parent", "GUARDIAN", "grandparent", "Student"];
    expect(await parentRoleSpellings()).toEqual(["parent", "Parent", " parent", "GUARDIAN"]);
  });

  it("previews with them, so an imported \"Parent\" is counted", async () => {
    h.roles = ["student", "Parent", "guardian"];
    const audience = await resolveAudience({ type: "parent", city: "", status: "active" });

    expect(audience.error).toBeNull();
    expect(h.counted).toEqual([expect.objectContaining(CLAUSE(["Parent", "guardian"]))]);
  });
});

describe("parseAudience", () => {
  it("defaults to active students rather than to everybody", () => {
    // The default audience is the one the Send button is pre-loaded with, so
    // the safe default is a narrow one.
    expect(parseAudience({})).toEqual({ type: "student", city: "", status: "active" });
  });

  it("refuses an unknown type or status", () => {
    expect(parseAudience({ audience: "everyone", status: "deleted" })).toEqual({
      type: "student",
      city: "",
      status: "active",
    });
  });
});

describe("directPairKey", () => {
  it("is the same key whichever colleague clicks first", () => {
    expect(directPairKey("u2", "u1")).toBe(directPairKey("u1", "u2"));
  });
});

/**
 * The whole chunk ships before its migration does, so every loader has to come
 * back with an empty state rather than let P2021 escape. A loader that throws
 * here takes down whichever admin page imports it — which has happened in this
 * project once already, and took every admin page with it.
 */
describe("a missing table is an empty state, not a 500", () => {
  it("listThreads", async () => {
    const list = await listThreads(EMPTY_FILTERS, NOW);
    expect(list.error).toBe(MIGRATION_PENDING);
    expect(list.rows).toEqual([]);
    expect(list.total).toBe(0);
    // Zeroed, not undefined: the metric rail indexes this by kind and would
    // render "undefined" for all four.
    expect(list.byKind).toEqual({ tutoring: 0, support: 0, team: 0, broadcast: 0, family: 0 });
  });

  it("listBroadcasts", async () => {
    const list = await listBroadcasts(BROADCAST_USERS);
    expect(list.error).toBe(MIGRATION_PENDING);
    expect(list.rows).toEqual([]);
  });

  it("loadBroadcast", async () => {
    const loaded = await loadBroadcast("whatever");
    expect(loaded.error).toBe(MIGRATION_PENDING);
    expect(loaded.detail).toBeNull();
  });

  it("resolveAudience", async () => {
    const audience = await resolveAudience({ type: "student", city: "", status: "active" });
    expect(audience.error).toBe(MIGRATION_PENDING);
    // Zero, so the composer's Send button stays disabled rather than offering
    // to send to an audience it could not count.
    expect(audience.count).toBe(0);
  });
});

describe("personName", () => {
  it("falls back to the username when there is no name on file", () => {
    expect(personName({ firstName: null, lastName: null, username: "priya.s" })).toBe("priya.s");
    expect(personName({ firstName: "Priya", lastName: null, username: "priya.s" })).toBe("Priya");
    expect(personName({ firstName: "Priya", lastName: "Shah", username: "priya.s" })).toBe("Priya Shah");
  });
});
