import { describe, expect, it } from "vitest";

import {
  DEFAULT_ATTENDANCE_POLICY,
  afterCommission,
  attendanceBand,
  isAttendanceStatus,
  isRunningLow,
  resolveAttendance,
  sessionsRemaining,
  sumEarnings,
} from "../attendance";
import { toMoney } from "@/lib/money/decimal";

/**
 * Marking attendance updates three things at once.
 *
 * The plan's "Done when" names them: sessions remaining, tutor earnings, and
 * the parent notification. They have to agree, which is why one function
 * decides all three — three call sites each deciding for themselves is three
 * chances to disagree, and the disagreement surfaces as a family charged for
 * a class their tutor missed.
 *
 * The combinations are the substance here. "Tutor present, student absent" is
 * a different outcome from "both absent", which is different again from
 * "tutor absent" — and each pays, consumes and notifies differently.
 */

const RATE = "800.00";

const mark = (tutor: string, student: string, policy = DEFAULT_ATTENDANCE_POLICY) =>
  resolveAttendance({
    tutor: tutor as never,
    student: student as never,
    tutorRate: RATE,
    policy,
  });

describe("both present", () => {
  it("consumes the session, pays the tutor in full, and does not bother the parent", () => {
    const outcome = mark("present", "present");

    expect(outcome.consumesSession).toBe(true);
    expect(outcome.tutorEarns.toFixed(2)).toBe("800.00");
    expect(outcome.notifyParent).toBe(false);
    expect(outcome.sessionStatus).toBe("completed");
  });

  it("treats LATE as attended, and records it", () => {
    /**
     * A student arriving ten minutes in has not had a free lesson — the tutor
     * taught the class. Lateness is a quality signal, not a refund, and a
     * system that discounts for it teaches families that turning up late is
     * cheaper than turning up.
     */
    const outcome = mark("present", "late");

    expect(outcome.consumesSession).toBe(true);
    expect(outcome.tutorEarns.toFixed(2)).toBe("800.00");
    expect(outcome.sessionStatus).toBe("completed");
    expect(outcome.explanation).toMatch(/late/i);
  });

  it("pays in full when the TUTOR was late", () => {
    const outcome = mark("late", "present");
    expect(outcome.tutorEarns.toFixed(2)).toBe("800.00");
    expect(outcome.sessionStatus).toBe("completed");
  });
});

describe("the tutor did not turn up", () => {
  it("charges the family nothing, pays the tutor nothing, and tells the family", () => {
    /**
     * Checked FIRST in the implementation and tested first here. A family must
     * never be charged for a class their tutor missed, and a decision table
     * that evaluates the student's status first will eventually be edited into
     * doing exactly that.
     */
    const outcome = mark("absent", "present");

    expect(outcome.consumesSession).toBe(false);
    expect(outcome.tutorEarns.toFixed(2)).toBe("0.00");
    expect(outcome.notifyParent).toBe(true);
    expect(outcome.parentMessage).toMatch(/not been charged/i);
    expect(outcome.sessionStatus).toBe("cancelled");
  });

  it("does the same even when the STUDENT was also absent", () => {
    // Nobody came. The family still must not pay: the tutor's absence is the
    // fact that decides it, whatever the student did.
    const outcome = mark("absent", "absent");

    expect(outcome.consumesSession).toBe(false);
    expect(outcome.tutorEarns.toFixed(2)).toBe("0.00");
  });

  it("treats an excused tutor the same for the family", () => {
    const outcome = mark("excused", "present");

    expect(outcome.consumesSession).toBe(false);
    expect(outcome.tutorEarns.toFixed(2)).toBe("0.00");
    expect(outcome.notifyParent).toBe(true);
  });
});

describe("the student did not turn up", () => {
  it("consumes the session, pays the tutor, and tells the parent", () => {
    // The tutor was there and the hour was held. The alternative is a family
    // that can no-show indefinitely at no cost while the tutor is unpaid for
    // time they reserved.
    const outcome = mark("present", "absent");

    expect(outcome.consumesSession).toBe(true);
    expect(outcome.tutorEarns.toFixed(2)).toBe("800.00");
    expect(outcome.notifyParent).toBe(true);
    expect(outcome.parentMessage).toMatch(/did not join/i);
    expect(outcome.sessionStatus).toBe("no_show");
  });

  it("honours a policy that does not consume the session", () => {
    const outcome = mark("present", "absent", {
      ...DEFAULT_ATTENDANCE_POLICY,
      absentStudentConsumesSession: false,
      absentStudentPaysTutor: false,
    });

    expect(outcome.consumesSession).toBe(false);
    expect(outcome.tutorEarns.toFixed(2)).toBe("0.00");
  });
});

describe("an excused student", () => {
  it("neither consumes nor charges, by default", () => {
    /**
     * This is what makes "excused" different from "absent". Without the
     * distinction, staff must choose between recording a lie and imposing an
     * injustice on a family whose child was in hospital.
     */
    const outcome = mark("present", "excused");

    expect(outcome.consumesSession).toBe(false);
    expect(outcome.tutorEarns.toFixed(2)).toBe("0.00");
    expect(outcome.notifyParent).toBe(false);
    expect(outcome.sessionStatus).toBe("cancelled");
  });

  it("can be configured to pay the tutor anyway", () => {
    const outcome = mark("present", "excused", {
      ...DEFAULT_ATTENDANCE_POLICY,
      excusedPaysTutor: true,
    });

    expect(outcome.tutorEarns.toFixed(2)).toBe("800.00");
    expect(outcome.consumesSession).toBe(false);
  });
});

describe("the money is exact", () => {
  it("does not drift on a rate floating point gets wrong", () => {
    const outcome = resolveAttendance({
      tutor: "present",
      student: "present",
      tutorRate: "0.30",
    });
    expect(outcome.tutorEarns.toFixed(2)).toBe("0.30");
  });

  it("sums a statement without accumulating error", () => {
    // Ten classes at 0.10 is exactly 1.00. In floating point it is not.
    const outcomes = Array.from({ length: 10 }, () =>
      resolveAttendance({ tutor: "present", student: "present", tutorRate: "0.10" }),
    );
    expect(sumEarnings(outcomes).toFixed(2)).toBe("1.00");
  });

  it("applies commission exactly", () => {
    // 20% of 1234.57 is 246.914 → 246.91, leaving 987.66.
    expect(afterCommission(toMoney("1234.57"), 20).toFixed(2)).toBe("987.66");
  });

  it("leaves the full amount when commission is zero", () => {
    expect(afterCommission(toMoney("800.00"), 0).toFixed(2)).toBe("800.00");
  });
});

describe("what is left of the package", () => {
  it("counts down", () => {
    expect(sessionsRemaining({ sessionsTotal: 12, sessionsUsed: 5 })).toBe(7);
  });

  it("never goes negative, even when a class was taught on credit", () => {
    // `sessionsUsed` can legitimately exceed the total. "-2 sessions left" is
    // not something anybody can act on.
    expect(sessionsRemaining({ sessionsTotal: 10, sessionsUsed: 12 })).toBe(0);
  });

  it("warns AT the threshold, not below it", () => {
    // Warning at "2 left" gives a family two classes to decide in. Warning at
    // "1 left" gives them one.
    expect(isRunningLow({ sessionsTotal: 12, sessionsUsed: 10 })).toBe(true);
    expect(isRunningLow({ sessionsTotal: 12, sessionsUsed: 9 })).toBe(false);
  });

  it("does not warn about a package that is already finished", () => {
    // That is a different message — "renew" rather than "running low".
    expect(isRunningLow({ sessionsTotal: 12, sessionsUsed: 12 })).toBe(false);
  });
});

describe("attendance bands", () => {
  it("refuses to score a tutor with too few classes", () => {
    /**
     * One absence out of one class is not a 0% attender. It is a tutor nobody
     * has enough information about — and a score that cannot say so ranks them
     * below somebody genuinely worse.
     */
    expect(attendanceBand({ attended: 0, total: 1 })).toBeNull();
    expect(attendanceBand({ attended: 4, total: 4 })).toBeNull();
  });

  it("bands at the boundaries", () => {
    expect(attendanceBand({ attended: 95, total: 100 })!.band).toBe("excellent");
    expect(attendanceBand({ attended: 94, total: 100 })!.band).toBe("good");
    expect(attendanceBand({ attended: 85, total: 100 })!.band).toBe("good");
    expect(attendanceBand({ attended: 84, total: 100 })!.band).toBe("watch");
    expect(attendanceBand({ attended: 70, total: 100 })!.band).toBe("watch");
    expect(attendanceBand({ attended: 69, total: 100 })!.band).toBe("poor");
  });

  it("handles a zero total without dividing by it", () => {
    expect(attendanceBand({ attended: 0, total: 0 })).toBeNull();
  });
});

describe("status validation", () => {
  it("accepts the four real statuses and nothing else", () => {
    for (const status of ["present", "absent", "late", "excused"]) {
      expect(isAttendanceStatus(status)).toBe(true);
    }
    for (const junk of ["Present", "maybe", "", null, undefined, 1]) {
      expect(isAttendanceStatus(junk)).toBe(false);
    }
  });
});
