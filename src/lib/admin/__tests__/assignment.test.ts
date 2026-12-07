import { describe, expect, it } from "vitest";

import { PLANS } from "@/lib/booking/plans";
import {
  MIN_NOTE_LENGTH,
  assignmentDraft,
  assignmentProblems,
  assignmentSummary,
  type AssignmentInput,
  type AssignmentStudent,
  type AssignmentTutor,
} from "../assignment";

/**
 * An assignment is a promise made to a parent on somebody's behalf: this
 * tutor, these lessons, until this date. Every test here is a way that promise
 * could be made and then not kept — a rate nobody set, an expiry before the
 * start, a tutor who is not active, a note nobody wrote.
 */

const STARTS = new Date("2026-03-01T09:00:00.000Z");
const ASSIGNED = new Date("2026-02-28T11:00:00.000Z");

const student: AssignmentStudent = { id: "stu_1", name: "Aarav Sharma" };

const tutor: AssignmentTutor = {
  id: "tut_1",
  userId: "usr_tutor_1",
  name: "Priya Shah",
  status: "active",
  approved: true,
  hourlyRate: "2500.00",
  currency: "INR",
};

function input(overrides: Partial<AssignmentInput> = {}): AssignmentInput {
  return {
    student,
    tutor,
    subject: "Maths AA HL",
    planId: "starter",
    startsAt: STARTS,
    assignedById: "usr_staff_1",
    assignedAt: ASSIGNED,
    assignmentNote: "Parent asked for weekly Maths support before the May mocks.",
    ...overrides,
  };
}

const problemsFor = (overrides: Partial<AssignmentInput> = {}) =>
  assignmentProblems(assignmentDraft(input(overrides)));

describe("assignmentDraft", () => {
  it("builds the TuitionPackage row a catalogue plan implies", () => {
    const draft = assignmentDraft(input());

    expect(draft.row).toMatchObject({
      studentId: "stu_1",
      tutorId: "tut_1",
      subject: "Maths AA HL",
      sessionsTotal: 4,
      sessionsUsed: 0,
      currency: "INR",
      status: "active",
      assignedById: "usr_staff_1",
      assignedAt: ASSIGNED,
    });
    expect(draft.row.startsAt).toEqual(STARTS);
    expect(assignmentProblems(draft)).toEqual([]);
  });

  it("derives the expiry from the plan's validity, never from a typed date", () => {
    const starter = PLANS.find((plan) => plan.id === "starter")!;
    const draft = assignmentDraft(input());

    expect(draft.validDays).toBe(starter.validDays);
    expect(draft.row.expiresAt?.getTime()).toBe(
      STARTS.getTime() + starter.validDays * 24 * 60 * 60_000,
    );
  });

  it("prices through the pricing contract and nothing else", () => {
    // 4 x 2500.00, no discount on the starter plan.
    const draft = assignmentDraft(input());
    expect(draft.quote?.total).toBe("10000.00");
    expect(draft.quote?.amountMinor).toBe(1_000_000);
    expect(draft.row.ratePerSession).toBe("2500.00");
  });

  it("writes the DISCOUNTED per-session rate, so the row multiplies back to the total", () => {
    const draft = assignmentDraft(input({ planId: "standard" }));

    // 12 x 2500 less 5% = 28500.00, so a lesson is 2375.00, not 2500.00.
    expect(draft.quote?.total).toBe("28500.00");
    expect(draft.row.ratePerSession).toBe("2375.00");
    expect(Number(draft.row.ratePerSession) * draft.row.sessionsTotal).toBeLessThanOrEqual(
      Number(draft.quote!.total),
    );
  });

  it("takes a custom session count and validity when no plan covers the case", () => {
    const draft = assignmentDraft(
      input({ planId: null, sessions: 7, validDays: 60 }),
    );

    expect(draft.plan).toBeNull();
    expect(draft.row.sessionsTotal).toBe(7);
    expect(draft.row.ratePerSession).toBe("2500.00");
    expect(draft.quote?.total).toBe("17500.00");
    expect(draft.row.expiresAt?.getTime()).toBe(STARTS.getTime() + 60 * 24 * 60 * 60_000);
    expect(assignmentProblems(draft)).toEqual([]);
  });

  it("accepts the figures as strings, the shape a form actually sends", () => {
    const draft = assignmentDraft(input({ planId: null, sessions: "7", validDays: "60" }));
    expect(draft.row.sessionsTotal).toBe(7);
    expect(draft.validDays).toBe(60);
  });

  it("refuses a session count that is not a plain whole number", () => {
    // "1e4" parses as ten thousand sessions through Number(); it must not.
    for (const sessions of ["1e4", "7.5", " ", "four", "0x10"]) {
      expect(assignmentDraft(input({ planId: null, sessions, validDays: 60 })).row.sessionsTotal).toBe(0);
    }
  });

  it("lets an operator override the rate without touching the tutor profile", () => {
    const draft = assignmentDraft(
      input({ planId: null, sessions: 2, validDays: 30, ratePerSession: "1800.00" }),
    );
    expect(draft.row.ratePerSession).toBe("1800.00");
    expect(draft.quote?.total).toBe("3600.00");
  });

  it("quotes nothing at all for a tutor with no rate", () => {
    const draft = assignmentDraft(input({ tutor: { ...tutor, hourlyRate: null } }));

    // The honest absence: no quote, no zero, and a sentence saying why.
    expect(draft.quote).toBeNull();
    expect(draft.row.ratePerSession).toBe("");
    expect(draft.rateError).toContain("no hourly rate");
    expect(assignmentProblems(draft)).toContain(draft.rateError);
  });

  it("blames the session count, not the rate, when only the count is missing", () => {
    const draft = assignmentDraft(input({ planId: null, sessions: null, validDays: 60 }));

    expect(draft.rateError).toBeNull();
    expect(draft.row.ratePerSession).toBe("2500.00");
    expect(assignmentProblems(draft)).toEqual([
      "Say how many sessions this assignment covers — at least one, as a whole number.",
    ]);
  });

  it("defaults assignedAt to now when the caller does not pass one", () => {
    const before = Date.now();
    const draft = assignmentDraft(input({ assignedAt: undefined }));
    expect(draft.row.assignedAt.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("trims the note and the subject, and empties a blank subject to null", () => {
    const draft = assignmentDraft(input({ subject: "   ", assignmentNote: "  Replacement tutor.  " }));
    expect(draft.row.subject).toBeNull();
    expect(draft.row.assignmentNote).toBe("Replacement tutor.");
  });

  it("never throws on an empty draft", () => {
    const draft = assignmentDraft({
      student: null,
      tutor: null,
      startsAt: STARTS,
      assignedById: null,
    });
    expect(draft.quote).toBeNull();
    expect(draft.row.currency).toBe("INR");
    expect(assignmentProblems(draft).length).toBeGreaterThan(4);
  });
});

describe("assignmentProblems", () => {
  it("passes a complete draft", () => {
    expect(problemsFor()).toEqual([]);
  });

  it("refuses a missing student", () => {
    expect(problemsFor({ student: null })).toContain(
      "Choose the student this tutor is being assigned to.",
    );
  });

  it("refuses a missing tutor", () => {
    expect(problemsFor({ tutor: null })).toContain("Choose the tutor to assign.");
  });

  it("refuses a tutor who is the student", () => {
    expect(problemsFor({ student: { id: "usr_tutor_1", name: "Priya Shah" } })).toContain(
      "That tutor and that student are the same login, so there is nobody to assign them to.",
    );
  });

  it("refuses zero, negative and absent session counts", () => {
    const sentence = "Say how many sessions this assignment covers — at least one, as a whole number.";
    for (const sessions of [0, -4, null]) {
      expect(problemsFor({ planId: null, sessions, validDays: 30 })).toContain(sentence);
    }
  });

  it("refuses a tutor whose profile is not active", () => {
    for (const status of ["draft", "paused", "archived"]) {
      const problems = problemsFor({ tutor: { ...tutor, status } });
      expect(problems.some((line) => line.includes("not active"))).toBe(true);
    }
  });

  it("refuses an active tutor who has not been approved", () => {
    expect(problemsFor({ tutor: { ...tutor, approved: false } })).toContain(
      "Priya Shah has not been approved, so they cannot be given a student yet. Approve the profile first.",
    );
  });

  it("refuses an expiry on or before the start", () => {
    const sentence = "This assignment would expire on or before the day it starts.";
    expect(problemsFor({ planId: null, sessions: 4, validDays: -1 })).toContain(sentence);
    expect(problemsFor({ planId: null, sessions: 4, validDays: 0 })).toContain(sentence);
  });

  it("refuses an assignment with no end date at all", () => {
    const problems = problemsFor({ planId: null, sessions: 4, validDays: null });
    expect(problems.some((line) => line.includes("no end date"))).toBe(true);
  });

  it("refuses an unreadable start date", () => {
    expect(problemsFor({ startsAt: new Date("not a date") })).toContain(
      "That start date could not be read.",
    );
  });

  it("refuses a currency the tutor does not charge in, rather than converting", () => {
    const problems = problemsFor({ currency: "USD" });
    expect(problems.some((line) => line.includes("charges in INR, not USD"))).toBe(true);
  });

  it("accepts the tutor's own currency being stated explicitly", () => {
    expect(problemsFor({ currency: "INR" })).toEqual([]);
  });

  it("refuses an assignment with nobody attached to it", () => {
    expect(problemsFor({ assignedById: null })).toContain(
      "An assignment has to record who made it, and no staff account was attached to this one.",
    );
  });

  it("refuses a missing or token note, in the rules and not only in the form", () => {
    for (const note of [null, "", "   ", "ok", "fine"]) {
      const problems = problemsFor({ assignmentNote: note });
      expect(problems.some((line) => line.includes(`at least ${MIN_NOTE_LENGTH} characters`))).toBe(true);
    }
  });

  it("reports every reason at once, not just the first", () => {
    const problems = problemsFor({
      student: null,
      tutor: { ...tutor, hourlyRate: null, status: "paused" },
      planId: null,
      sessions: 0,
      validDays: null,
      assignedById: null,
      assignmentNote: "x",
    });
    expect(problems.length).toBeGreaterThanOrEqual(6);
  });
});

describe("assignmentSummary", () => {
  it("says who, what, how many and until when", () => {
    const line = assignmentSummary(assignmentDraft(input()));
    expect(line).toContain("Priya Shah assigned to Aarav Sharma");
    expect(line).toContain("Maths AA HL");
    expect(line).toContain("4 sessions at INR 2500.00");
    expect(line).toContain("INR 10000.00");
    expect(line).toContain("2026-04-15");
  });

  it("says so plainly when there is no price to state", () => {
    const line = assignmentSummary(assignmentDraft(input({ tutor: { ...tutor, hourlyRate: null } })));
    expect(line).toContain("an unpriced package");
  });
});
