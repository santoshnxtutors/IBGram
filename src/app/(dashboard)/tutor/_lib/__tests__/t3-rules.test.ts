import { describe, expect, it } from "vitest";

import { toMoney, toStored } from "@/lib/money/decimal";
import { quoteCancellation } from "@/lib/sessions/cancellation";

import {
  attendanceChange,
  buildParentReport,
  describeBulkPlan,
  ownedSessionWhere,
  payEffect,
  planBulkAttendance,
  type ReportSession,
} from "../t3-rules";

const RATE = toMoney(800);

describe("ownedSessionWhere — a tutor only ever sees their own rows", () => {
  it("puts the signed-in tutor in the where, beside the id", () => {
    expect(ownedSessionWhere("tutor_me", "sess_1")).toEqual({ id: "sess_1", tutorId: "tutor_me" });
  });

  it("never returns a where without a tutor on it", () => {
    const where = ownedSessionWhere("  tutor_me  ", "sess_1");
    expect(Object.keys(where).sort()).toEqual(["id", "tutorId"]);
    expect(where.tutorId).toBe("tutor_me");
  });

  it("refuses to build an unscoped query when nobody is signed in", () => {
    expect(() => ownedSessionWhere("", "sess_1")).toThrow(/unscoped/i);
    expect(() => ownedSessionWhere("   ", "sess_1")).toThrow(/unscoped/i);
  });

  it("refuses a blank class id rather than matching the tutor's first class", () => {
    expect(() => ownedSessionWhere("tutor_me", "")).toThrow(/class id/i);
  });
});

describe("attendanceChange — the delta that makes a double tap free", () => {
  const nobody = { tutor: null, student: null };

  it("consumes a session and pays in full on a first mark", () => {
    const change = attendanceChange({ tutor: "present", student: "present", prior: nobody, rate: RATE });
    expect(change.consumeDelta).toBe(1);
    expect(toStored(change.earningsDelta)).toBe("800.00");
    expect(change.isCorrection).toBe(false);
    expect(change.noop).toBe(false);
    expect(change.outcome.sessionStatus).toBe("completed");
  });

  it("changes NOTHING on the second identical tap", () => {
    const change = attendanceChange({
      tutor: "present",
      student: "present",
      prior: { tutor: "present", student: "present" },
      rate: RATE,
    });
    expect(change.consumeDelta).toBe(0);
    expect(toStored(change.earningsDelta)).toBe("0.00");
    expect(change.noop).toBe(true);
    expect(change.isCorrection).toBe(true);
  });

  it("takes the session and the pay back when a mark is corrected to excused", () => {
    const change = attendanceChange({
      tutor: "present",
      student: "excused",
      prior: { tutor: "present", student: "present" },
      rate: RATE,
    });
    expect(change.consumeDelta).toBe(-1);
    expect(toStored(change.earningsDelta)).toBe("-800.00");
    expect(change.noop).toBe(false);
  });

  it("is not a no-op when the money is unchanged but the record is not", () => {
    // Present -> absent pays and consumes identically under the default
    // policy, so the deltas are both zero. The class is still a no-show rather
    // than a completed lesson, and calling that "nothing changed" would hide a
    // correction the family can see on their statement.
    const change = attendanceChange({
      tutor: "present",
      student: "absent",
      prior: { tutor: "present", student: "present" },
      rate: RATE,
    });
    expect(change.consumeDelta).toBe(0);
    expect(toStored(change.earningsDelta)).toBe("0.00");
    expect(change.outcome.sessionStatus).toBe("no_show");
    expect(change.noop).toBe(false);
  });

  it("un-earns everything when the tutor says they could not attend", () => {
    const change = attendanceChange({
      tutor: "absent",
      student: "present",
      prior: { tutor: "present", student: "present" },
      rate: RATE,
    });
    expect(change.consumeDelta).toBe(-1);
    expect(toStored(change.earningsDelta)).toBe("-800.00");
    expect(change.outcome.sessionStatus).toBe("cancelled");
    expect(change.outcome.notifyParent).toBe(true);
  });

  it("stays idempotent for a tutor with no login account", () => {
    // No `User` row means no tutor Attendance row, so the prior tutor status
    // is not recorded anywhere. Assuming the submitted one keeps a re-mark
    // free; without that assumption the second tap would consume a second
    // session from the family's package.
    const change = attendanceChange({
      tutor: "present",
      student: "present",
      prior: { tutor: null, student: "present" },
      rate: RATE,
      tutorHasAccount: false,
    });
    expect(change.consumeDelta).toBe(0);
    expect(toStored(change.earningsDelta)).toBe("0.00");
    expect(change.noop).toBe(true);
  });

  it("treats a half-recorded mark as no prior mark at all", () => {
    const change = attendanceChange({
      tutor: "present",
      student: "present",
      prior: { tutor: "present", student: null },
      rate: RATE,
      tutorHasAccount: true,
    });
    expect(change.isCorrection).toBe(false);
    expect(change.consumeDelta).toBe(1);
  });
});

describe("planBulkAttendance — one tap for a whole group", () => {
  const group = [
    { id: "a", studentName: "Aisha", status: "scheduled", currentStudentMark: null },
    { id: "b", studentName: "Ben", status: "scheduled", currentStudentMark: null },
    { id: "c", studentName: "Chi", status: "scheduled", currentStudentMark: "present" as const },
    { id: "d", studentName: "Dev", status: "rescheduled", currentStudentMark: null },
  ];

  it("marks only the students who are not already at that mark", () => {
    const plan = planBulkAttendance(group, "present");
    expect(plan.mark.map((row) => row.id)).toEqual(["a", "b"]);
    expect(plan.skip.map((row) => row.id).sort()).toEqual(["c", "d"]);
  });

  it("leaves a moved class alone and says why", () => {
    const plan = planBulkAttendance(group, "present");
    const moved = plan.skip.find((row) => row.id === "d");
    expect(moved?.reason).toMatch(/moved/i);
  });

  it("is idempotent: the second tap marks nobody", () => {
    const after = group.map((row) =>
      row.status === "rescheduled" ? row : { ...row, currentStudentMark: "present" as const },
    );
    expect(planBulkAttendance(after, "present").mark).toHaveLength(0);
  });

  it("still marks everybody when the mark is a different one", () => {
    expect(planBulkAttendance(group, "late").mark.map((row) => row.id)).toEqual(["a", "b", "c"]);
  });

  it("describes what one tap will do, before it is tapped", () => {
    expect(describeBulkPlan(planBulkAttendance(group, "present"), "present")).toBe(
      "Marks 2 students present; 2 left as they are.",
    );
    expect(describeBulkPlan(planBulkAttendance([], "present"), "present")).toBe("There is nobody to mark.");
  });
});

describe("payEffect — what cancelling costs the tutor, before they confirm", () => {
  const scheduledAt = new Date("2026-03-04T10:00:00.000Z");

  function quoteAt(hoursBefore: number, reason: "tutor" | "student") {
    return quoteCancellation({
      scheduledAt,
      sessionValue: RATE,
      now: new Date(scheduledAt.getTime() - hoursBefore * 3_600_000),
      reason,
    });
  }

  it("never shows the tutor being paid for a class that does not happen", () => {
    for (const reason of ["tutor", "student"] as const) {
      for (const hours of [48, 2]) {
        expect(payEffect({ quote: quoteAt(hours, reason), sessionValue: RATE, currency: "INR", reason }).tutorPay).toBe(
          "0.00",
        );
      }
    }
  });

  it("shows the family's fee as the quote's figure, never a second opinion", () => {
    const quote = quoteAt(2, "student");
    const effect = payEffect({ quote, sessionValue: RATE, currency: "INR", reason: "student" });
    expect(effect.familyFee).toBe("400.00");
    expect(toStored(quote.fee)).toBe(effect.familyFee);
    expect(effect.lines.some((line) => line.includes("INR 400.00"))).toBe(true);
  });

  it("charges nothing inside the free window and says so", () => {
    const effect = payEffect({ quote: quoteAt(48, "student"), sessionValue: RATE, currency: "INR", reason: "student" });
    expect(effect.familyFee).toBe("0.00");
    expect(effect.lines.some((line) => /not charged/i.test(line))).toBe(true);
  });

  it("tells a tutor the class nobody joined is worth more marked than cancelled", () => {
    const effect = payEffect({ quote: quoteAt(0.5, "student"), sessionValue: RATE, currency: "INR", reason: "student" });
    expect(effect.insteadOfMarking).toBe("800.00");
    expect(effect.lines.some((line) => /mark the class instead/i.test(line))).toBe(true);
  });

  it("does not offer that when the tutor is the one cancelling", () => {
    const effect = payEffect({ quote: quoteAt(0.5, "tutor"), sessionValue: RATE, currency: "INR", reason: "tutor" });
    expect(effect.lines.some((line) => /mark the class instead/i.test(line))).toBe(false);
    expect(effect.familyFee).toBe("0.00");
  });
});

describe("buildParentReport — the one payload that leaves the tutor's screens", () => {
  const week: ReportSession[] = [
    {
      date: "2026-03-02",
      subject: "Physics HL",
      studentMark: "present",
      topicsCovered: "Projectile motion",
      homework: "Past paper 2, questions 4-7",
      studentRating: 4,
    },
    {
      date: "2026-03-04",
      subject: "Physics HL",
      studentMark: "absent",
      topicsCovered: null,
      homework: null,
      studentRating: null,
    },
    {
      date: "2026-03-06",
      subject: "Physics HL",
      studentMark: "late",
      topicsCovered: "Circular motion",
      homework: null,
      studentRating: 5,
    },
  ];

  it("never carries the private note, even when one is smuggled onto the row", () => {
    // The type has no `privateNote` field, so this cast is the only way to put
    // one there at all — which is the point. The report is built from named
    // fields, so a wider row cannot widen the payload.
    const smuggled = week.map((session) => ({
      ...session,
      privateNote: "PARENT-MUST-NEVER-SEE-THIS",
    })) as ReportSession[];

    const report = buildParentReport({ studentName: "Aisha", from: "2026-03-02", to: "2026-03-08", sessions: smuggled });

    expect(report.body).not.toContain("PARENT-MUST-NEVER-SEE-THIS");
    expect(JSON.stringify(report)).not.toContain("PARENT-MUST-NEVER-SEE-THIS");
  });

  it("counts a late arrival as attended, because the class happened", () => {
    const report = buildParentReport({ studentName: "Aisha", from: "2026-03-02", to: "2026-03-08", sessions: week });
    expect(report.attendanceLine).toBe("Attended 2 of 3 classes.");
  });

  it("ignores classes nobody has marked yet rather than calling them absences", () => {
    const unmarked: ReportSession[] = [
      { date: "2026-03-09", subject: "Physics HL", studentMark: null, topicsCovered: null, homework: null, studentRating: null },
    ];
    const report = buildParentReport({ studentName: "Aisha", from: "2026-03-09", to: "2026-03-15", sessions: unmarked });
    expect(report.attendanceLine).toMatch(/no classes have been marked/i);
    expect(report.attendanceLine).not.toMatch(/attended/i);
  });

  it("lists the topics and the homework, and averages the ratings", () => {
    const report = buildParentReport({ studentName: "Aisha", from: "2026-03-02", to: "2026-03-08", sessions: week });
    expect(report.topics).toHaveLength(2);
    expect(report.homework).toEqual(["2026-03-02: Past paper 2, questions 4-7"]);
    expect(report.averageRating).toBe(4.5);
    expect(report.body).toContain("Projectile motion");
    expect(report.body).toContain("Past paper 2");
  });

  it("produces something sendable from an empty week rather than throwing", () => {
    const report = buildParentReport({ studentName: "Aisha", from: "2026-03-02", to: "2026-03-08", sessions: [] });
    expect(report.averageRating).toBeNull();
    expect(report.body).toContain("Aisha");
    expect(report.body.length).toBeGreaterThan(20);
  });
});
