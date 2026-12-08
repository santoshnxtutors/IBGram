import { describe, expect, it } from "vitest";

import { matchOpenRequests, type OpenRequest } from "@/lib/tutor/request-matching";
import { isActive } from "@/components/tutor";

import {
  applicationFrom,
  applicationGaps,
  demoAnswerProblem,
  matchableTutor,
  missingSchema,
  MIN_DECLINE_REASON,
  type ApplicantProfile,
  type TutorRows,
} from "../t2-rules";

/* ────────────────────────────────────────────────────────────────────────────
 * "The migration has not run" is decided BY CODE
 * ──────────────────────────────────────────────────────────────────────────── */

describe("missingSchema", () => {
  it("recognises Prisma's missing-table code", () => {
    expect(missingSchema({ code: "P2021" })).toBe("table");
  });

  it("recognises the raw Postgres code a $queryRaw failure carries in meta", () => {
    // A raw query against a missing table does NOT arrive as P2021: Prisma
    // wraps it as P2010 and tucks 42P01 into `meta`. Checking only `code`
    // would miss every raw read in t2-data.ts.
    expect(missingSchema({ code: "P2010", meta: { code: "42P01" } })).toBe("table");
  });

  it("recognises a missing column, typed and raw", () => {
    expect(missingSchema({ code: "P2022" })).toBe("column");
    expect(missingSchema({ code: "P2010", meta: { code: "42703" } })).toBe("column");
  });

  it("follows the cause chain", () => {
    expect(missingSchema(new Error("wrapped", { cause: { code: "P2021" } }))).toBe("table");
  });

  it("is not fooled by message text", () => {
    // The whole point: a guard that reads messages stops working the first
    // time Prisma rewords one, silently.
    const error = Object.assign(new Error('The table `StudentRequest` does not exist'), { code: "P2002" });
    expect(missingSchema(error)).toBeNull();
  });

  it("returns null for an ordinary failure, so real bugs still throw", () => {
    expect(missingSchema(new Error("connection reset"))).toBeNull();
    expect(missingSchema(null)).toBeNull();
    expect(missingSchema("P2021")).toBeNull();
  });

  it("terminates on a self-referencing error", () => {
    const loop: { code: string; cause?: unknown } = { code: "P2002" };
    loop.cause = loop;
    expect(missingSchema(loop)).toBeNull();
  });
});

/* ────────────────────────────────────────────────────────────────────────────
 * Database rows → MatchableTutor
 * ──────────────────────────────────────────────────────────────────────────── */

const ROWS: TutorRows = {
  tutorId: "tut_1",
  verified: true,
  status: "active",
  approved: true,
  acceptingStudents: true,
  subjects: [
    { subjectSlug: "physics-hl", curriculum: "IB" },
    { subjectSlug: "physics-hl", curriculum: "IB" },
    { subjectSlug: "maths-aa", curriculum: "IGCSE" },
  ],
  curriculums: [{ curriculum: "IB" }],
  locations: [
    {
      citySlug: "gurgaon",
      onlineTutoringAvailable: true,
      homeTutoringAvailable: true,
      hybridTutoringAvailable: false,
    },
  ],
};

describe("matchableTutor", () => {
  it("treats an unknown duty column as ON duty, not off", () => {
    // The column does not exist until the T1/T2 migration runs. Reading null
    // as `false` would empty every tutor's feed on an un-migrated box, which
    // is exactly the silent outage the migration's default guards against.
    expect(matchableTutor({ ...ROWS, acceptingStudents: null }).acceptingStudents).toBe(true);
  });

  it("still honours an explicit false", () => {
    expect(matchableTutor({ ...ROWS, acceptingStudents: false }).acceptingStudents).toBe(false);
  });

  it("takes curricula from the subject rows as well as the curriculum table", () => {
    // A tutor who filled in subjects and skipped the curriculum table still
    // teaches what those subjects are tagged with.
    expect(matchableTutor(ROWS).curricula.sort()).toEqual(["IB", "IGCSE"]);
  });

  it("de-duplicates subject slugs", () => {
    expect(matchableTutor(ROWS).subjectSlugs).toEqual(["physics-hl", "maths-aa"]);
  });

  it("derives modes from the location flags", () => {
    expect(matchableTutor(ROWS).modes.sort()).toEqual(["home", "online"]);
  });

  it("treats a tutor with no locations as teaching online", () => {
    const online = matchableTutor({ ...ROWS, locations: [] });
    expect(online.modes).toEqual(["online"]);
    expect(online.citySlugs).toEqual([]);
  });

  it("never invents verification", () => {
    expect(matchableTutor({ ...ROWS, verified: false }).verified).toBe(false);
  });
});

/* ────────────────────────────────────────────────────────────────────────────
 * The adapter, through the gate it feeds
 * ──────────────────────────────────────────────────────────────────────────── */

const REQUEST: OpenRequest = {
  id: "req_1",
  subjectSlug: "physics-hl",
  subjectName: "Physics HL",
  curriculum: "IB",
  citySlug: "gurgaon",
  areaName: "Sector 56",
  mode: "online",
  grade: "Grade 11",
  budgetBand: "1500-2000",
  urgency: "immediate",
  createdAt: new Date("2026-11-01T09:00:00Z"),
  student: { name: "Ananya Rao", email: "ananya@example.com", phone: "+91 99999 00000" },
};

describe("the feed the surface renders", () => {
  it("carries no student object at all once matched", () => {
    const verdict = matchOpenRequests(matchableTutor(ROWS), [REQUEST]);
    expect(verdict.requests).toHaveLength(1);

    const [row] = verdict.requests;
    // Not "is null" — the property does not exist. A component typed for this
    // shape has nothing to read even if somebody attached one.
    expect("student" in row).toBe(false);
    expect(JSON.stringify(row)).not.toContain("ananya@example.com");
    expect(JSON.stringify(row)).not.toContain("99999");
    expect(row.studentInitial).toBe("A.");
  });

  it("shows nothing to an unverified tutor, through the adapter", () => {
    const verdict = matchOpenRequests(matchableTutor({ ...ROWS, verified: false }), [REQUEST]);
    expect(verdict.requests).toEqual([]);
    expect(verdict.blockedBy).toBe("unverified");
  });

  it("shows nothing to a paused, draft or unapproved profile, through the adapter", () => {
    for (const rows of [
      { ...ROWS, status: "paused" },
      { ...ROWS, status: "draft" },
      { ...ROWS, approved: false },
    ]) {
      const verdict = matchOpenRequests(matchableTutor(rows), [REQUEST]);
      expect(verdict.requests).toEqual([]);
      expect(verdict.blockedBy).toBe("paused");
    }
    expect(matchableTutor(ROWS).listed).toBe(true);
  });

  it("shows nothing once the tutor marks themselves full", () => {
    const verdict = matchOpenRequests(matchableTutor({ ...ROWS, acceptingStudents: false }), [REQUEST]);
    expect(verdict.requests).toEqual([]);
    expect(verdict.blockedBy).toBe("off-duty");
  });
});

/* ────────────────────────────────────────────────────────────────────────────
 * Answering a demo request
 * ──────────────────────────────────────────────────────────────────────────── */

const NOW = Date.parse("2026-11-13T10:00:00Z");

describe("demoAnswerProblem", () => {
  it("lets an accept through", () => {
    expect(demoAnswerProblem({ kind: "accept" }, NOW)).toBeNull();
  });

  it("refuses a decline with no reason", () => {
    const problem = demoAnswerProblem({ kind: "decline", reason: "   " }, NOW);
    expect(problem).toBeTruthy();
    // Written out in full: the bundled Zod renders "Invalid input" for any
    // rule without a message, and that teaches a tutor nothing.
    expect(problem).not.toMatch(/invalid input/i);
  });

  it("refuses a reason shorter than the floor but accepts a short true one", () => {
    expect(demoAnswerProblem({ kind: "decline", reason: "x".repeat(MIN_DECLINE_REASON - 1) }, NOW)).toBeTruthy();
    expect(demoAnswerProblem({ kind: "decline", reason: "ill" }, NOW)).toBeNull();
  });

  it("refuses a proposed time in the past", () => {
    expect(demoAnswerProblem({ kind: "propose", at: new Date(NOW - 60_000) }, NOW)).toBeTruthy();
    expect(demoAnswerProblem({ kind: "propose", at: new Date(NOW + 60_000) }, NOW)).toBeNull();
  });

  it("refuses an unparseable time rather than storing an Invalid Date", () => {
    expect(demoAnswerProblem({ kind: "propose", at: new Date("not a date") }, NOW)).toBeTruthy();
  });
});

/* ────────────────────────────────────────────────────────────────────────────
 * One-click apply
 * ──────────────────────────────────────────────────────────────────────────── */

const APPLICANT: ApplicantProfile = {
  firstName: "Meera",
  lastName: "Nair",
  email: "meera@example.com",
  phone: "+91 98888 11111",
  city: "Gurgaon",
  experienceYears: 7,
  headline: "IB Physics, 7 years",
  resumeUrl: null,
};

describe("applying for a listed role", () => {
  it("is ready when the three required columns are on file", () => {
    expect(applicationGaps(APPLICANT)).toEqual([]);
  });

  it("names what is missing instead of failing after the tap", () => {
    expect(applicationGaps({ ...APPLICANT, lastName: "  " })).toEqual(["your last name"]);
    expect(applicationGaps({ firstName: null, lastName: null, email: null, phone: null, city: null, experienceYears: null, headline: null, resumeUrl: null })).toHaveLength(3);
  });

  it("builds the row from what the tutor already told us", () => {
    const row = applicationFrom(APPLICANT, { id: "job_1", title: "IB Physics Tutor", slug: "ib-physics-tutor" }, "tut_1");
    expect(row).toMatchObject({
      jobId: "job_1",
      jobTitleSnapshot: "IB Physics Tutor",
      firstName: "Meera",
      lastName: "Nair",
      email: "meera@example.com",
      experienceYears: 7,
      consentAccepted: true,
    });
    // So the desk opens a known tutor's profile instead of reading them as a
    // cold applicant.
    expect(row.answersJson).toEqual({ source: "tutor-dashboard", tutorId: "tut_1", jobSlug: "ib-physics-tutor" });
  });

  it("stores a blank optional field as null rather than an empty string", () => {
    const row = applicationFrom({ ...APPLICANT, phone: "   ", city: "" }, { id: "j", title: "t", slug: "s" }, "tut_1");
    expect(row.phone).toBeNull();
    expect(row.currentLocation).toBeNull();
  });
});

/* ────────────────────────────────────────────────────────────────────────────
 * The nav
 * ──────────────────────────────────────────────────────────────────────────── */

describe("the Work tab", () => {
  it("lights on all four T2 surfaces, which are siblings and not children", () => {
    for (const path of ["/tutor/work", "/tutor/requests", "/tutor/proposals", "/tutor/jobs"]) {
      expect(isActive("/tutor/work", path)).toBe(true);
      expect(isActive("/tutor/work", `${path}/`)).toBe(true);
    }
  });

  it("does not light anywhere else", () => {
    for (const path of ["/tutor", "/tutor/earnings", "/tutor/schedule", "/tutor/requests-archive"]) {
      expect(isActive("/tutor/work", path)).toBe(false);
    }
  });

  it("leaves the other destinations alone", () => {
    expect(isActive("/tutor", "/tutor/work")).toBe(false);
    expect(isActive("/tutor/earnings", "/tutor/earnings")).toBe(true);
  });
});
