import { describe, expect, it } from "vitest";

import { NO_ROWS, scopeWhere, withScope, type ScopeRow } from "../scope";

/**
 * scopeWhere, evaluated rather than snapshotted.
 *
 * `matches` below is a small interpreter for the Prisma `where` shapes the
 * function emits (AND / OR / in / equals / contains / insensitive / some / is),
 * so these assertions say which ROWS a Gurgaon operator gets back — the thing
 * that matters — instead of pinning one spelling of the query.
 */

type Row = Record<string, unknown>;

function test(value: unknown, filter: Record<string, unknown>): boolean {
  const fold = (v: unknown) => (filter.mode === "insensitive" && typeof v === "string" ? v.toLowerCase() : v);
  if ("in" in filter) return (filter.in as unknown[]).map(fold).includes(fold(value));
  if ("equals" in filter) return fold(value) === fold(filter.equals);
  if ("contains" in filter) return typeof value === "string" && String(fold(value)).includes(String(fold(filter.contains)));
  if ("some" in filter) return Array.isArray(value) && value.some((item) => matches(item as Row, filter.some as Row));
  if ("is" in filter) return value != null && matches(value as Row, filter.is as Row);
  return value != null && matches(value as Row, filter); // a to-one relation filtered directly
}

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === "AND") return (value as Row[]).every((part) => matches(row, part));
    if (key === "OR") return (value as Row[]).some((part) => matches(row, part));
    return test(row[key], value as Row);
  });
}

const visible = (rows: Row[], where: Row | null) => rows.filter((row) => !where || matches(row, where)).map((row) => row.id);

const OWNER = { scopes: [] as ScopeRow[] };
const GURGAON_OPERATOR = { scopes: [{ kind: "city", refId: "Gurgaon" }] };
const HARYANA_LEAD = { scopes: [{ kind: "state", refId: "haryana" }] };
const LAPSED = { scopes: [{ kind: "city", refId: "gurgaon", endedAt: "2026-01-01T00:00:00Z" }] };
const NOW = new Date("2026-11-09T00:00:00Z");

const place = (citySlug: string, state: string, areaSlug: string | null = null) => ({
  citySlug,
  areaSlug,
  city: { state: { slug: state }, country: { slug: "india", code: "IN" } },
});

const TUTORS: Row[] = [
  { id: "t-gurgaon", locations: [place("gurgaon", "haryana", "dlf-phase-3")] },
  { id: "t-gurugram", locations: [place("gurugram", "haryana")] },
  { id: "t-mumbai", locations: [place("mumbai", "maharashtra")] },
  { id: "t-both", locations: [place("mumbai", "maharashtra"), place("gurgaon", "haryana")] },
  { id: "t-nowhere", locations: [] },
];

const STUDENTS: Row[] = [
  { id: "s-gurgaon", city: "Gurgaon" },
  { id: "s-gurugram", city: "gurugram" },
  { id: "s-mumbai", city: "Mumbai" },
  { id: "s-unset", city: "Not set" },
];

const LEADS: Row[] = [
  { id: "l-city-page", sourcePage: "/gurgaon/ib-maths-tutors/" },
  { id: "l-keyword-page", sourcePage: "/ib-tutor-in-gurgaon/" },
  { id: "l-mumbai", sourcePage: "/mumbai/igcse-tutors/" },
  { id: "l-contact", sourcePage: "/contact-us/" },
  { id: "l-none", sourcePage: null },
];

describe("scopeWhere", () => {
  it("does not filter an unscoped person at all", () => {
    for (const surface of ["tutors", "students", "demand", "leads", "reviews", "payments", "demos"] as const) {
      expect(scopeWhere(OWNER, surface)).toBeNull();
    }
    expect(visible(TUTORS, scopeWhere(OWNER, "tutors"))).toHaveLength(TUTORS.length);
  });

  it("gives a city operator the tutors who teach there, under either spelling of the city", () => {
    expect(visible(TUTORS, scopeWhere(GURGAON_OPERATOR, "tutors", NOW))).toEqual(["t-gurgaon", "t-gurugram", "t-both"]);
  });

  it("reaches a tutor through any of their locations by state", () => {
    expect(visible(TUTORS, scopeWhere(HARYANA_LEAD, "tutors", NOW))).toEqual(["t-gurgaon", "t-gurugram", "t-both"]);
  });

  it("matches a student's free-text city without case", () => {
    expect(visible(STUDENTS, scopeWhere(GURGAON_OPERATOR, "students", NOW))).toEqual(["s-gurgaon", "s-gurugram"]);
  });

  it("places a lead by the page it was sent from, and a page with no place in nobody's territory", () => {
    expect(visible(LEADS, scopeWhere(GURGAON_OPERATOR, "leads", NOW))).toEqual(["l-city-page", "l-keyword-page"]);
  });

  it("gives the demand desk the city column, the source page and the team", () => {
    const desk: Row[] = [
      { id: "d-city", city: "GURGAON", source: null, teamId: null },
      { id: "d-page", city: null, source: "/gurgaon/", teamId: null },
      { id: "d-team", city: null, source: null, teamId: "team_A" },
      { id: "d-other", city: "Pune", source: "/pune/", teamId: "team_B" },
    ];
    const scoped = { scopes: [...GURGAON_OPERATOR.scopes, { kind: "team", refId: "team_A" }] };
    expect(visible(desk, scopeWhere(scoped, "demand", NOW))).toEqual(["d-city", "d-page", "d-team"]);
  });

  it("scopes payments and demos by the tutor or the student", () => {
    const demos: Row[] = [
      { id: "via-tutor", tutor: TUTORS[0], student: { studentProfile: null } },
      { id: "via-student", tutor: TUTORS[2], student: { studentProfile: { city: "Gurgaon" } } },
      { id: "neither", tutor: TUTORS[2], student: { studentProfile: { city: "Mumbai" } } },
    ];
    expect(visible(demos, scopeWhere(GURGAON_OPERATOR, "demos", NOW))).toEqual(["via-tutor", "via-student"]);
  });

  it("matches nothing once every scope has ended — expiry never widens access", () => {
    expect(scopeWhere(LAPSED, "tutors", NOW)).toEqual(NO_ROWS);
  });

  it("matches nothing on a surface the scope kind has no column for", () => {
    // A team is not a place a tutor or a lead has.
    expect(scopeWhere({ scopes: [{ kind: "team", refId: "team_A" }] }, "tutors", NOW)).toEqual(NO_ROWS);
    expect(scopeWhere({ scopes: [{ kind: "area", refId: "dlf-phase-3" }] }, "students", NOW)).toEqual(NO_ROWS);
  });
});

describe("record reach on the demand desk and the work queue", () => {
  const reach = (mode: "all" | "team" | "own", staffIds: string[] = [], teamIds: string[] = []) => ({ mode, staffIds, teamIds });

  const DESK: Row[] = [
    { id: "d-mine", ownerId: "me", teamId: null, city: "Gurgaon", source: null },
    { id: "d-report", ownerId: "my-report", teamId: null, city: "Mumbai", source: null },
    { id: "d-my-team", ownerId: null, teamId: "team_A", city: "Gurgaon", source: null },
    { id: "d-other", ownerId: "someone", teamId: "team_B", city: "Gurgaon", source: null },
    { id: "d-unassigned", ownerId: null, teamId: null, city: "Gurgaon", source: null },
  ];
  const WORK: Row[] = [
    { id: "w-mine", assigneeId: "me" },
    { id: "w-report", assigneeId: "my-report" },
    { id: "w-other", assigneeId: "someone" },
    { id: "w-unassigned", assigneeId: null },
  ];

  it("leaves an all-reach viewer unfiltered, and reach absent reads as all", () => {
    for (const surface of ["demand", "work"] as const) {
      expect(scopeWhere({ scopes: [], staffId: "me", reach: reach("all") }, surface)).toBeNull();
      expect(scopeWhere({ scopes: [], staffId: "me" }, surface)).toBeNull();
    }
  });

  it("shows an own-reach viewer only what is assigned to them", () => {
    const own = { scopes: [], staffId: "me", reach: reach("own", ["me"]) };
    expect(visible(DESK, scopeWhere(own, "demand"))).toEqual(["d-mine"]);
    expect(visible(WORK, scopeWhere(own, "work"))).toEqual(["w-mine"]);
  });

  it("shows a team-reach viewer their people's rows and their teams' leads, never the unassigned", () => {
    const team = { scopes: [], staffId: "me", reach: reach("team", ["me", "my-report"], ["team_A"]) };
    expect(visible(DESK, scopeWhere(team, "demand"))).toEqual(["d-mine", "d-report", "d-my-team"]);
    expect(visible(WORK, scopeWhere(team, "work"))).toEqual(["w-mine", "w-report"]);
  });

  it("narrows a team reach with no teams to its people", () => {
    const team = { scopes: [], staffId: "me", reach: reach("team", ["my-report"]) };
    expect(scopeWhere(team, "demand")).toEqual({ ownerId: { in: ["me", "my-report"] } });
    expect(visible(DESK, scopeWhere(team, "demand"))).toEqual(["d-mine", "d-report"]);
  });

  it("ANDs reach onto territory: a team lead in Gurgaon sees their team's Gurgaon leads only", () => {
    const viewer = { scopes: GURGAON_OPERATOR.scopes, staffId: "me", reach: reach("team", ["me", "my-report"], ["team_A"]) };
    const where = scopeWhere(viewer, "demand", NOW);
    expect(where).toHaveProperty("AND");
    expect(visible(DESK, where)).toEqual(["d-mine", "d-my-team"]);
  });

  it("never gives the work queue NO_ROWS from territory: it has no place, only reach narrows it", () => {
    expect(scopeWhere({ scopes: GURGAON_OPERATOR.scopes, staffId: "me" }, "work", NOW)).toBeNull();
    expect(scopeWhere(LAPSED, "work", NOW)).toBeNull();
    const own = { scopes: GURGAON_OPERATOR.scopes, staffId: "me", reach: reach("own", ["me"]) };
    expect(scopeWhere(own, "work", NOW)).toEqual({ assigneeId: { in: ["me"] } });
  });

  it("does not let reach narrow the other surfaces", () => {
    const own = { scopes: [], staffId: "me", reach: reach("own", ["me"]) };
    for (const surface of ["tutors", "students", "leads", "reviews", "payments", "demos"] as const) {
      expect(scopeWhere(own, surface), surface).toBeNull();
    }
  });

  it("fails closed when there is no id to match on", () => {
    expect(scopeWhere({ scopes: [], reach: reach("own") }, "demand")).toEqual(NO_ROWS);
    expect(scopeWhere({ scopes: [], reach: reach("team", [], ["team_A"]) }, "work")).toEqual(NO_ROWS);
    // The first reach id stands in for a missing staffId.
    expect(scopeWhere({ scopes: [], reach: reach("own", ["me"]) }, "work")).toEqual({ assigneeId: { in: ["me"] } });
  });
});

describe("withScope", () => {
  it("leaves the where alone for an unscoped person", () => {
    const where = { status: "new" };
    expect(withScope(where, null)).toBe(where);
  });

  it("ANDs the scope onto a filter, and stands alone when there is no filter", () => {
    expect(withScope({ status: "new" }, NO_ROWS)).toEqual({ AND: [{ status: "new" }, NO_ROWS] });
    expect(withScope({}, NO_ROWS)).toEqual(NO_ROWS);
  });
});
