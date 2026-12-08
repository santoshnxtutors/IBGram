import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The one piece of mutable state the fake database has.
 *
 * `migrated: false` is the default and most of this file runs against it: every
 * delegate refuses with `P2021`, so the "the migration has not run" path is
 * exercised rather than assumed. The Phase 8 tables genuinely do not exist on
 * this environment yet, and a loader that lets the error escape takes down
 * every admin page that imports it.
 *
 * `vi.hoisted` because `vi.mock`'s factory is hoisted above every top-level
 * declaration in the file — referencing an ordinary `const` from inside it is a
 * `ReferenceError` at collection time.
 */
const fake = vi.hoisted(() => ({
  migrated: false,
  sessions: [] as Array<Record<string, unknown>>,
  /** Rows the live-wall query answers with. Empty for every other test. */
  live: [] as Array<Record<string, unknown>>,
  /** What the ledger query actually asked for. The paging assertions read this. */
  asked: [] as Array<{ orderBy: unknown; skip: unknown; take: unknown }>,
  /** What the live-wall query asked for, so the n+1 probe is asserted not assumed. */
  askedLive: [] as Array<{ take: unknown }>,
  /** The ledger count's `where`, for the saved-view filter assertions. */
  countWhere: undefined as unknown,
}));

vi.mock("@/lib/db", () => {
  const missing = Object.assign(new Error('relation "TeachingSession" does not exist'), {
    code: "P2021",
  });
  const refuse = () => Promise.reject(missing);
  const delegate = {
    findMany: refuse,
    findFirst: refuse,
    findUnique: refuse,
    count: refuse,
    groupBy: refuse,
  };

  /**
   * Prisma's `orderBy` array, applied in precedence order.
   *
   * The point of ordering in the fake rather than returning insertion order is
   * that a page is a slice of an ORDERED list: a `skip`/`take` assertion means
   * nothing unless the slice is taken from the order the loader asked for.
   */
  const compareBy =
    (orderBy: Array<Record<string, "asc" | "desc">>) =>
    (a: Record<string, unknown>, b: Record<string, unknown>) => {
      for (const entry of orderBy) {
        const [key, direction] = Object.entries(entry)[0]!;
        const left = a[key];
        const right = b[key];
        let cmp = 0;
        if (left instanceof Date && right instanceof Date) cmp = left.getTime() - right.getTime();
        else if (typeof left === "number" && typeof right === "number") cmp = left - right;
        else cmp = String(left).localeCompare(String(right));
        if (cmp !== 0) return direction === "desc" ? -cmp : cmp;
      }
      return 0;
    };

  const teachingSession = {
    ...delegate,
    // No `where` handling: the filters are asserted at the parse level, and
    // every paging test below runs on a bare URL, so `where` is `{}` and every
    // row matches. What matters here is that the COUNT and the ROWS come from
    // the same set — a total read from somewhere else is how a pager starts
    // lying.
    count: async (args?: { where?: unknown }) => {
      fake.countWhere = args?.where;
      return fake.migrated ? fake.sessions.length : refuse();
    },
    groupBy: async () => {
      if (!fake.migrated) return refuse();
      const counts = new Map<string, number>();
      for (const row of fake.sessions) {
        const status = String(row.status);
        counts.set(status, (counts.get(status) ?? 0) + 1);
      }
      return [...counts].map(([status, count]) => ({ status, _count: { _all: count } }));
    },
    findMany: async (args: {
      orderBy: Array<Record<string, "asc" | "desc">>;
      skip?: number;
      take?: number;
    }) => {
      if (!fake.migrated) return refuse();
      // The phase14 side read (cancelledBy, lateStartMinutes) for rows already
      // fetched. Not a ledger or wall query; nothing to page.
      if ((args as { select?: { cancelledBy?: unknown } }).select?.cancelledBy) return [];
      /**
       * The live wall is a different query — no `skip`, and narrowed to
       * sessions that have already started. It answers from its own array,
       * which is empty everywhere except the live-wall tests, so every paging
       * assertion below stays about the ledger.
       *
       * `take` is honoured rather than ignored: the wall asks for one row past
       * its cap to find out whether there are more, and a fake that handed back
       * everything would make that probe untestable.
       */
      if (args.skip === undefined) {
        fake.askedLive.push({ take: args.take });
        return fake.live.slice(0, args.take ?? fake.live.length);
      }
      const compare = compareBy(args.orderBy);
      const rows = [...fake.sessions].sort(compare);
      /**
       * A plan only promises the order you asked for.
       *
       * Rows that tie on every named key may come back in any order — and in a
       * DIFFERENT order on the next query, because nothing in the index
       * decides between them. That is exactly how a page boundary falling
       * inside a tie group shows one class twice and another never. Rotating
       * each run of tied rows by the query number is the cheapest faithful
       * stand-in for it. An order ending on a unique column has no runs longer
       * than one, so this does nothing to a correctly ordered query.
       */
      const spin = fake.asked.length;
      for (let start = 0; start < rows.length; ) {
        let end = start + 1;
        while (end < rows.length && compare(rows[start]!, rows[end]!) === 0) end += 1;
        const run = rows.slice(start, end);
        if (run.length > 1) {
          const by = spin % run.length;
          rows.splice(start, run.length, ...run.slice(by), ...run.slice(0, by));
        }
        start = end;
      }
      fake.asked.push({ orderBy: args.orderBy, skip: args.skip, take: args.take });
      return rows.slice(args.skip, args.skip + (args.take ?? rows.length));
    },
  };

  return {
    prisma: {
      teachingSession,
      tutorAvailability: delegate,
      studentProfile: delegate,
      city: delegate,
      tutor: delegate,
      user: delegate,
    },
  };
});

import {
  LIVE_WALL_LIMIT,
  MIGRATION_PENDING,
  SESSION_SORT_KEYS,
  describeConflicts,
  isMissingColumnError,
  listAttendanceQueue,
  listSessions,
  listStudentPicks,
  listTutorPicks,
  loadSession,
  loadTimetable,
  parseSessionFilters,
  sessionOrderBy,
  sessionValueOf,
  weekStartIn,
} from "../sessions";
import { DEFAULT_PAGE_SIZE, KEYSET_THRESHOLD, parseMultiSort } from "../../_ui/ledger-state";
import { parseFilters } from "../../_ui/ledger-filters";

/**
 * The pieces of the teaching surfaces that are not already covered by
 * `src/lib/sessions/__tests__`.
 *
 * That suite owns the rules — conflicts, cancellation fees, attendance
 * outcomes, zone conversion. Nothing here restates them. What is asserted here
 * is the three things this module adds on top: what a GET param is allowed to
 * mean, what a class is worth in `Decimal`, and which Monday a week starts on
 * when the tutor is not in UTC. Plus the one behaviour the whole surface rests
 * on: every loader survives its tables being absent.
 */

describe("parseSessionFilters", () => {
  it("reads the four filters a URL can carry", () => {
    expect(
      parseSessionFilters({
        tutor: "tut_1",
        student: "usr_1",
        status: "completed",
        from: "2026-03-01",
        to: "2026-03-07",
      }),
    ).toEqual({
      tutorId: "tut_1",
      studentId: "usr_1",
      status: "completed",
      from: "2026-03-01",
      to: "2026-03-07",
    });
  });

  it("refuses a status it does not know rather than filtering on it", () => {
    // A typo'd status passed through to Prisma would match nothing and render
    // as "no classes" — indistinguishable from a quiet week.
    expect(parseSessionFilters({ status: "finished" }).status).toBeNull();
    expect(parseSessionFilters({ status: "" }).status).toBeNull();
  });

  it("ignores a date that is not a plain YYYY-MM-DD", () => {
    expect(parseSessionFilters({ from: "01/03/2026" }).from).toBe("");
    expect(parseSessionFilters({ from: "2026-3-1" }).from).toBe("");
    expect(parseSessionFilters({ to: "yesterday" }).to).toBe("");
  });

  it("takes the first value when a param arrives repeated", () => {
    expect(parseSessionFilters({ tutor: ["tut_1", "tut_2"] }).tutorId).toBe("tut_1");
  });

  it("has every filter empty for a bare URL", () => {
    expect(parseSessionFilters({})).toEqual({
      tutorId: "",
      studentId: "",
      status: null,
      from: "",
      to: "",
    });
  });
});

describe("sessionValueOf", () => {
  it("uses the package's rate per session when there is a package", () => {
    expect(
      sessionValueOf({ packageRate: "2500.00", tutorHourlyRate: "1200", durationMinutes: 90 })
        .toFixed(2),
    ).toBe("2500.00");
  });

  it("does not scale a package rate by the lesson length", () => {
    // `ratePerSession` is already per session. Pro-rating it would bill a
    // 90-minute lesson at one and a half sessions out of a package the family
    // bought by the session.
    const sixty = sessionValueOf({ packageRate: "2500", tutorHourlyRate: null, durationMinutes: 60 });
    const ninety = sessionValueOf({ packageRate: "2500", tutorHourlyRate: null, durationMinutes: 90 });
    expect(ninety.toFixed(2)).toBe(sixty.toFixed(2));
  });

  it("pro-rates the tutor's hourly rate when there is no package", () => {
    expect(
      sessionValueOf({ packageRate: null, tutorHourlyRate: "1200", durationMinutes: 90 }).toFixed(2),
    ).toBe("1800.00");
    expect(
      sessionValueOf({ packageRate: null, tutorHourlyRate: "1200", durationMinutes: 30 }).toFixed(2),
    ).toBe("600.00");
  });

  it("rounds a rate that does not divide into the hour", () => {
    // 1200 × 50 ÷ 60 = 1000 exactly; 1000.01 × 20 ÷ 60 = 333.33666…
    expect(
      sessionValueOf({ packageRate: null, tutorHourlyRate: "1200", durationMinutes: 50 }).toFixed(2),
    ).toBe("1000.00");
    expect(
      sessionValueOf({ packageRate: null, tutorHourlyRate: "1000.01", durationMinutes: 20 }).toFixed(2),
    ).toBe("333.34");
  });

  it("is zero when neither a package nor an hourly rate is on file", () => {
    expect(
      sessionValueOf({ packageRate: null, tutorHourlyRate: null, durationMinutes: 60 }).toFixed(2),
    ).toBe("0.00");
  });

  it("treats a negative or nonsense duration as no time at all", () => {
    expect(
      sessionValueOf({ packageRate: null, tutorHourlyRate: "1200", durationMinutes: -60 }).toFixed(2),
    ).toBe("0.00");
    expect(
      sessionValueOf({ packageRate: null, tutorHourlyRate: "1200", durationMinutes: Number.NaN }).toFixed(2),
    ).toBe("0.00");
  });
});

describe("weekStartIn", () => {
  /**
   * Sunday 2026-03-01 20:00 UTC is already Monday 2026-03-02, 01:30, in Delhi.
   *
   * So the two answers MUST differ. If this test ever reports the same Monday
   * for both zones, the grid has gone back to being computed in UTC — which
   * silently files every late-evening Gulf class under the wrong day.
   */
  const instant = new Date("2026-03-01T20:00:00.000Z");

  it("starts the week on the Monday of the tutor's own local date", () => {
    expect(weekStartIn(instant, "Asia/Kolkata").toISOString()).toBe("2026-03-02T00:00:00.000Z");
  });

  it("gives a different Monday for the same instant read in UTC", () => {
    expect(weekStartIn(instant, "UTC").toISOString()).toBe("2026-02-23T00:00:00.000Z");
  });

  it("puts a Sunday in the week that began six days earlier, not the next one", () => {
    // Monday-first grid. Treating Sunday as day one would move every Sunday
    // class a week forward in the timetable.
    expect(weekStartIn(new Date("2026-03-08T06:00:00.000Z"), "Asia/Kolkata").toISOString()).toBe(
      "2026-03-02T00:00:00.000Z",
    );
  });

  it("falls back to the default zone rather than throwing on a bad one", () => {
    // A typo in a stored profile must degrade to a default, not blank the page.
    expect(weekStartIn(instant, "Not/AZone").toISOString()).toBe("2026-03-02T00:00:00.000Z");
  });
});

describe("describeConflicts", () => {
  it("renders each clashing class in the zone it is read in", () => {
    const sentence = describeConflicts(
      [
        {
          with: {
            id: "s1",
            scheduledAt: new Date("2026-03-04T10:30:00.000Z"),
            durationMinutes: 60,
          },
          who: "tutor",
          reason: "This tutor is already teaching then.",
        },
      ],
      "Asia/Kolkata",
    );
    expect(sentence).toContain("This tutor is already teaching then.");
    // 10:30 UTC is 16:00 in Delhi. The whole point of printing it at all.
    expect(sentence).toContain("16:00");
  });
});

describe("isMissingColumnError", () => {
  /**
   * The case `isMissingTableError` cannot see.
   *
   * The Phase 8 migration creates `TeachingSession` AND adds two columns to
   * `TutorAvailability`, which already exists. So an unmigrated environment
   * answers the timetable's read with P2022 — a missing column — and without
   * this predicate the operator is shown raw Postgres text instead of "the
   * migration has not run".
   */
  it("recognises Prisma's code and the SQLSTATE it wraps", () => {
    expect(isMissingColumnError({ code: "P2022" })).toBe(true);
    expect(isMissingColumnError({ code: "42703" })).toBe(true);
  });

  it("looks through the cause chain Prisma wraps the driver error in", () => {
    expect(isMissingColumnError({ cause: { cause: { code: "42703" } } })).toBe(true);
  });

  it("says no to everything else, including a message that mentions a column", () => {
    // By code, never by text. A predicate that reads a message is one driver
    // upgrade away from swallowing a real failure as "not migrated yet".
    expect(isMissingColumnError(new Error('column "effectiveFrom" does not exist'))).toBe(false);
    expect(isMissingColumnError({ code: "P2002" })).toBe(false);
    expect(isMissingColumnError("P2022")).toBe(false);
    expect(isMissingColumnError(null)).toBe(false);
  });

  it("does not loop on a self-referential cause", () => {
    const circular: { code: string; cause?: unknown } = { code: "P2002" };
    circular.cause = circular;
    expect(isMissingColumnError(circular)).toBe(false);
  });
});

describe("every loader survives the Phase 8 tables being absent", () => {
  /**
   * The rule this locks: `P2021` is caught by CODE and reported as a sentence,
   * and no loader throws. The tables ship before their migration runs, and a
   * page that 500s is a console nobody can use to find out why.
   */
  it("listSessions reports the pending migration and no rows", async () => {
    const list = await listSessions(parseSessionFilters({}));
    expect(list.error).toBe(MIGRATION_PENDING);
    expect(list.rows).toEqual([]);
    expect(list.total).toBe(0);
    expect(list.liveNow).toEqual([]);
  });

  it("still returns the sort and the page it was asked for when the table is absent", async () => {
    // The Ledger reads `multiSort` and `pageState` whatever the table did, and
    // an `undefined` page would crash the pager it renders beside the error —
    // turning "the migration has not run" into a blank screen.
    const list = await listSessions(parseSessionFilters({}), { sort: "-subject", per: "25", page: "3" });
    expect(list.error).toBe(MIGRATION_PENDING);
    expect(list.sort).toEqual([{ key: "subject", direction: "desc" }]);
    expect(list.page).toEqual({ page: 3, pageSize: 25 });
  });

  it("listAttendanceQueue reports it too", async () => {
    const queue = await listAttendanceQueue(parseSessionFilters({}));
    expect(queue.error).toBe(MIGRATION_PENDING);
    expect(queue.rows).toEqual([]);
    expect(queue.unmarked).toBe(0);
  });

  it("loadSession returns no detail rather than throwing", async () => {
    const { detail, error } = await loadSession("sess_1");
    expect(detail).toBeNull();
    expect(error).toBe(MIGRATION_PENDING);
  });

  it("loadTimetable reports it for a chosen tutor", async () => {
    const view = await loadTimetable("tut_1");
    expect(view.error).toBe(MIGRATION_PENDING);
    expect(view.slots).toEqual([]);
    expect(view.sessions).toEqual([]);
  });

  it("loadTimetable with no tutor is an empty view, not an error", async () => {
    // "Pick a tutor" is not a failure, and reporting it as one would put a red
    // panel on the page every time somebody opens it.
    const view = await loadTimetable("");
    expect(view.error).toBeNull();
    expect(view.tutorId).toBe("");
  });

  it("the pickers degrade to empty lists so the filter bar still renders", async () => {
    expect(await listTutorPicks()).toEqual([]);
    expect(await listStudentPicks()).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Sorting                                                                    */
/* -------------------------------------------------------------------------- */

describe("SESSION_SORT_KEYS", () => {
  it("is the four columns the ledger offers, and nothing else", () => {
    expect([...SESSION_SORT_KEYS]).toEqual(["scheduledAt", "subject", "status", "durationMinutes"]);
  });

  it("names only real scalar columns of TeachingSession", () => {
    /**
     * The failure this catches: a key spelled like a column that is not one
     * reaches `orderBy` and Prisma answers P2009 — a 500 on an operator's
     * ledger, from a URL. Read out of the schema rather than asserted by hand,
     * so renaming a column fails this test instead of the page.
     */
    const schema = readFileSync(join(process.cwd(), "database/prisma/schema.prisma"), "utf8");
    const model = /model TeachingSession \{([\s\S]*?)\n\}/.exec(schema);
    expect(model).not.toBeNull();
    const fields = model![1]!
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^[a-z][A-Za-z0-9_]*\s+\S/.test(line))
      .map((line) => line.split(/\s+/)[0]!);
    for (const key of SESSION_SORT_KEYS) expect(fields).toContain(key);
  });

  it("refuses a column a URL invents, rather than ordering by it", () => {
    // SECURITY: an unvalidated key reaching `orderBy: { [key]: dir }` lets a
    // URL order the ledger by any column on the model.
    expect(parseMultiSort({ sort: "meetLink" }, SESSION_SORT_KEYS)).toEqual([]);
    expect(parseMultiSort({ sort: "cancellationNote" }, SESSION_SORT_KEYS)).toEqual([]);
    expect(parseMultiSort({ sort: "tutor" }, SESSION_SORT_KEYS)).toEqual([]);
    // One bad key among good ones drops only itself.
    expect(parseMultiSort({ sort: "status,passwordHash,-subject" }, SESSION_SORT_KEYS)).toEqual([
      { key: "status", direction: "asc" },
      { key: "subject", direction: "desc" },
    ]);
  });

  it("does not let a URL name the tiebreaker", () => {
    // `sessionOrderBy` appends `{ id: "asc" }`. A URL that could also name `id`
    // would produce `[{ id: "desc" }, { id: "asc" }]` — the same column twice,
    // the second entry contradicting the first.
    expect(SESSION_SORT_KEYS).not.toContain("id");
    expect(parseMultiSort({ sort: "-id" }, SESSION_SORT_KEYS)).toEqual([]);
  });
});

describe("sessionOrderBy", () => {
  /**
   * The rule: the order always ENDS on a unique column.
   *
   * A page is `skip`/`take` over an ordered list. Sort by `status` alone and
   * hundreds of rows tie; a tied row's position is then whatever the plan
   * happened to produce, so the same class turns up on page 2 and again on
   * page 3 while another is never shown at all.
   */
  it("falls back to newest first, with the id tiebreak", () => {
    expect(sessionOrderBy([])).toEqual([{ scheduledAt: "desc" }, { id: "asc" }]);
  });

  it("appends the id tiebreak to every sort a URL can ask for", () => {
    for (const key of SESSION_SORT_KEYS) {
      for (const direction of ["asc", "desc"] as const) {
        const orderBy = sessionOrderBy([{ key, direction }]);
        expect(orderBy[0]).toEqual({ [key]: direction });
        expect(orderBy[orderBy.length - 1]).toEqual({ id: "asc" });
      }
    }
  });

  it("keeps the chosen precedence and still ends on id", () => {
    expect(
      sessionOrderBy([
        { key: "status", direction: "asc" },
        { key: "scheduledAt", direction: "desc" },
      ]),
    ).toEqual([{ status: "asc" }, { scheduledAt: "desc" }, { id: "asc" }]);
  });

  it("mentions id exactly once, in every shape", () => {
    const shapes = [
      [],
      [{ key: "subject", direction: "asc" as const }],
      SESSION_SORT_KEYS.slice(0, 3).map((key) => ({ key, direction: "desc" as const })),
    ];
    for (const sort of shapes) {
      const keys = sessionOrderBy(sort).flatMap((entry) => Object.keys(entry));
      expect(keys.filter((key) => key === "id")).toHaveLength(1);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Paging                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * One stored session, shaped as `SESSION_SELECT` returns it.
 *
 * Every row shares one `scheduledAt` on purpose: that is the tie the `id`
 * tiebreak exists for, and a fixture with distinct timestamps would page
 * correctly with or without it.
 */
function storedSession(index: number) {
  return {
    id: `sess_${String(index).padStart(3, "0")}`,
    subject: `Subject ${String(index).padStart(3, "0")}`,
    status: index % 2 === 0 ? "completed" : "scheduled",
    mode: "online",
    scheduledAt: new Date("2026-03-04T10:30:00.000Z"),
    durationMinutes: 60,
    tutorId: "tut_1",
    studentId: "usr_1",
    packageId: null,
    meetLink: null,
    startedAt: null,
    endedAt: null,
    cancellationFee: null,
    cancellationNote: null,
    rescheduledFromId: null,
    tutor: { id: "tut_1", displayName: "Asha", currency: "INR", hourlyRate: "1200" },
    student: { id: "usr_1", firstName: "Ravi", lastName: null, username: "ravi" },
    package: null,
    attendance: [],
    lessonNotes: [],
  };
}

describe("listSessions pages, instead of truncating at 200", () => {
  beforeEach(() => {
    fake.migrated = true;
    fake.sessions = Array.from({ length: 412 }, (_, index) => storedSession(index + 1));
    fake.asked = [];
  });

  afterEach(() => {
    // Back to the unmigrated default, which is what the rest of this file —
    // and this environment — runs against.
    fake.migrated = false;
    fake.sessions = [];
    fake.asked = [];
  });

  it("reports the real total, not the number of rows on screen", async () => {
    const list = await listSessions(parseSessionFilters({}), {});
    expect(list.rows).toHaveLength(DEFAULT_PAGE_SIZE);
    // 412, so the pager can honestly say "page 1 of 9". A `take: n + 1` probe
    // could only ever have said "there is more".
    expect(list.total).toBe(412);
    expect(list.error).toBeNull();
  });

  it("asks for exactly one page, from the right offset", async () => {
    await listSessions(parseSessionFilters({}), { page: "4", per: "25" });
    expect(fake.asked).toEqual([
      { orderBy: [{ scheduledAt: "desc" }, { id: "asc" }], skip: 75, take: 25 },
    ]);
  });

  it("hands the sort from the URL to the query, with the tiebreak", async () => {
    const list = await listSessions(parseSessionFilters({}), { sort: "status,-subject" });
    expect(fake.asked[0]!.orderBy).toEqual([{ status: "asc" }, { subject: "desc" }, { id: "asc" }]);
    // Echoed back so the headers can render which way they are pointing.
    expect(list.sort).toEqual([
      { key: "status", direction: "asc" },
      { key: "subject", direction: "desc" },
    ]);
  });

  it("shows the last page rather than an empty table when the page is past the end", async () => {
    // `?page=900` on a nine-page ledger. Unclamped this returned no rows under
    // a caption reading "No classes match this filter", which is untrue — 412
    // classes match.
    const list = await listSessions(parseSessionFilters({}), { page: "900" });
    expect(list.page).toEqual({ page: 9, pageSize: 50 });
    expect(list.rows).toHaveLength(12);
    expect(list.total).toBe(412);
  });

  it("clamps an offset too large for Postgres to accept", async () => {
    // `(page - 1) * pageSize` as an i32 overflows, and Prisma answers that
    // with a 500 rather than an empty page.
    const list = await listSessions(parseSessionFilters({}), { page: "99999999999" });
    expect(list.page.page).toBe(9);
    expect(fake.asked[0]!.skip).toBe(400);
  });

  it("never shows the same class on two pages", async () => {
    // The property the `id` tiebreak buys, over a fixture where every row
    // shares one `scheduledAt` — so the order is decided by the tiebreak alone.
    const seen: string[] = [];
    for (const page of ["1", "2", "3", "4", "5", "6", "7", "8", "9"]) {
      const list = await listSessions(parseSessionFilters({}), { page });
      seen.push(...list.rows.map((row) => row.id));
    }
    expect(seen).toHaveLength(412);
    expect(new Set(seen).size).toBe(412);
  });

  it("counts every status for the rail, not just the page", async () => {
    const list = await listSessions(parseSessionFilters({}), { per: "25" });
    expect(list.rows).toHaveLength(25);
    expect(list.byStatus).toEqual({ completed: 206, scheduled: 206 });
  });

  it("applies a saved view's filters on top of the bar, and saves the bar as clauses (gap 18)", async () => {
    const query = { status: "completed", from: "2026-12-01", f: "subject:contains:phys~ipAddress:is:1.2.3.4" };
    const list = await listSessions(parseSessionFilters(query), query);

    // The unpublished key is dropped; the published one is ANDed onto the bar.
    expect(list.clauses).toEqual([{ key: "subject", op: "contains", value: "phys" }]);
    expect(fake.countWhere).toEqual({
      AND: [
        { status: "completed", scheduledAt: { gte: new Date("2026-12-01T00:00:00.000Z") } },
        { AND: [{ subject: { contains: "phys", mode: "insensitive" } }] },
      ],
    });
    // What "save this view" stores reads back as the same filter.
    expect(parseFilters(list.viewFilters)).toEqual([
      { key: "status", op: "is", value: "completed" },
      { key: "scheduledAt", op: "gte", value: "2026-12-01T00:00:00.000Z" },
      { key: "subject", op: "contains", value: "phys" },
    ]);
  });

  it("pages past the keyset threshold by cursor, never OFFSET (gap 153)", async () => {
    fake.sessions = Array.from({ length: KEYSET_THRESHOLD + 1 }, (_, index) => storedSession(index + 1));
    const first = await listSessions(parseSessionFilters({}), {});
    expect(first.page.keyset).toEqual({ previous: null, next: expect.any(String) });

    fake.asked = [];
    // A stale `?page=` beside a cursor is ignored: the cursor is the page.
    const next = await listSessions(parseSessionFilters({}), { after: first.page.keyset!.next!, page: "90" });
    expect(fake.asked).toEqual([
      { orderBy: [{ scheduledAt: "desc" }, { id: "asc" }], skip: 0, take: DEFAULT_PAGE_SIZE + 1 },
    ]);
    expect(next.page).toEqual(
      expect.objectContaining({ page: 1, keyset: expect.objectContaining({ previous: expect.any(String) }) }),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* The live wall                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The wall stays capped, and admits it.
 *
 * Unlike the ledger it is not total-aware and is not meant to be: it is a
 * glance at what is on air. So it uses the `take: n + 1` probe the brief allows
 * ONLY when stated — it can say "and more", never "of 70". What it must not do
 * is what the ledger used to: show the first N and read as all of them.
 */
describe("the live wall is capped and says so", () => {
  const now = new Date("2026-03-04T11:00:00.000Z");

  /** Started half an hour ago, an hour long: running at `now`. */
  function runningSession(index: number) {
    return {
      ...storedSession(index),
      id: `live_${String(index).padStart(3, "0")}`,
      status: "scheduled",
      scheduledAt: new Date("2026-03-04T10:30:00.000Z"),
      durationMinutes: 60,
    };
  }

  beforeEach(() => {
    fake.migrated = true;
    fake.sessions = [];
    fake.asked = [];
    fake.askedLive = [];
  });

  afterEach(() => {
    fake.migrated = false;
    fake.sessions = [];
    fake.live = [];
    fake.asked = [];
    fake.askedLive = [];
  });

  it("asks for one row past the cap, purely to know there is more", async () => {
    fake.live = Array.from({ length: 3 }, (_, index) => runningSession(index + 1));
    await listSessions(parseSessionFilters({}), {}, now);
    expect(fake.askedLive).toEqual([{ take: LIVE_WALL_LIMIT + 1 }]);
  });

  it("claims nothing extra when the wall holds everything running", async () => {
    fake.live = Array.from({ length: LIVE_WALL_LIMIT }, (_, index) => runningSession(index + 1));
    const list = await listSessions(parseSessionFilters({}), {}, now);
    expect(list.liveNow).toHaveLength(LIVE_WALL_LIMIT);
    expect(list.liveTruncated).toBe(false);
  });

  it("reports the truncation, and never renders the probe row", async () => {
    // 51 running, a wall of 50. The heading has to read "and more"; the extra
    // row exists to answer that question and must not appear on screen.
    fake.live = Array.from({ length: LIVE_WALL_LIMIT + 1 }, (_, index) => runningSession(index + 1));
    const list = await listSessions(parseSessionFilters({}), {}, now);
    expect(list.liveTruncated).toBe(true);
    expect(list.liveNow).toHaveLength(LIVE_WALL_LIMIT);
    expect(list.liveNow.map((row) => row.id)).not.toContain(
      `live_${String(LIVE_WALL_LIMIT + 1).padStart(3, "0")}`,
    );
  });

  it("drops a class that has already finished rather than calling it live", async () => {
    // The cap is a SQL window on `scheduledAt`; whether a class is still
    // running is `scheduledAt + durationMinutes`, which is not a column.
    fake.live = [{ ...runningSession(1), durationMinutes: 15 }];
    const list = await listSessions(parseSessionFilters({}), {}, now);
    expect(list.liveNow).toEqual([]);
    expect(list.liveTruncated).toBe(false);
  });
});
