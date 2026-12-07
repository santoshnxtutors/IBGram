import { describe, expect, it } from "vitest";

import { attendanceChange } from "@/app/(dashboard)/tutor/_lib/t3-rules";
import {
  type AttendanceStatus,
  ATTENDANCE_STATUSES,
  afterCommission,
  resolveAttendance,
  sessionsRemaining,
} from "@/lib/sessions/attendance";
import { toMoney, zero } from "@/lib/money/decimal";

/**
 * teacherplan.md §7 Phase T3 names this file and asks it to prove that
 * *"marking updates the package balance, the tutor's pending earnings and the
 * parent notification, atomically; a correction by ops writes an audit row."*
 *
 * ## What this file does and does not cover, stated plainly
 *
 * The decision rules are already covered, and better located, elsewhere:
 * `src/lib/sessions/__tests__/attendance.test.ts` covers `resolveAttendance`
 * case by case, and `src/app/(dashboard)/tutor/_lib/__tests__/t3-rules.test.ts`
 * covers `attendanceChange` including corrections and double taps. Restating
 * either here would be a second copy to keep in step, not a second check.
 *
 * What NOTHING covered, and what this file is for, is the join between them —
 * the property the plan's sentence is actually asserting:
 *
 * > **Replaying a class's whole mark history incrementally must land on the
 * > same three numbers as computing them once from the final marks.**
 *
 * That is what "the three agree" means in practice. The package balance is
 * stored and moved by `consumeDelta`; the tutor's earnings are stored and
 * moved by `earningsDelta`; neither is recomputed from scratch on a
 * correction. So a delta that is wrong by one for a single transition does not
 * show up as a failing case — it shows up months later as a family whose
 * package is short by a session nobody can account for.
 *
 * Atomicity itself is a database property, enforced by the single
 * `prisma.$transaction` in `t3-actions.ts` (`applyMark`), and the audit row is
 * written inside it. Neither can be proven without a database, and this repo's
 * `DATABASE_URL` is production. They are verified by `e2e/tutor-attendance.spec.ts`
 * against a real server instead — a unit test that mocked Prisma would be
 * asserting that the mock was called, which proves nothing about atomicity.
 */

const RATE = toMoney("2500.00");

/** Every pair of marks, so no transition is reachable but untested. */
const ALL_PAIRS: Array<{ tutor: AttendanceStatus; student: AttendanceStatus }> = ATTENDANCE_STATUSES
  .flatMap((tutor) => ATTENDANCE_STATUSES.map((student) => ({ tutor, student })));

/**
 * Walk a class through a sequence of marks the way the action does: carry the
 * prior marks forward, apply each delta to a running balance.
 */
function replay(marks: ReadonlyArray<{ tutor: AttendanceStatus; student: AttendanceStatus }>) {
  let used = 0;
  let earned = zero();
  let prior: { tutor: AttendanceStatus | null; student: AttendanceStatus | null } = {
    tutor: null,
    student: null,
  };
  let corrections = 0;

  for (const mark of marks) {
    const change = attendanceChange({ ...mark, prior, rate: RATE });
    used += change.consumeDelta;
    earned = earned.plus(change.earningsDelta);
    if (change.isCorrection) corrections += 1;
    prior = { tutor: mark.tutor, student: mark.student };
  }

  return { used, earned, corrections };
}

/** The same class, decided once from its final marks. */
function fromScratch(final: { tutor: AttendanceStatus; student: AttendanceStatus }) {
  const outcome = resolveAttendance({ ...final, tutorRate: RATE });
  return { used: outcome.consumesSession ? 1 : 0, earned: outcome.tutorEarns };
}

describe("the package balance and the tutor's pay cannot drift apart", () => {
  it.each(ALL_PAIRS)(
    "a first mark of tutor=$tutor student=$student lands where a fresh calculation would",
    (mark) => {
      const walked = replay([mark]);
      const direct = fromScratch(mark);

      expect(walked.used).toBe(direct.used);
      expect(walked.earned.toString()).toBe(direct.earned.toString());
    },
  );

  it.each(ALL_PAIRS)(
    "correcting TO tutor=$tutor student=$student from every other mark still lands there",
    (final) => {
      /**
       * The real failure mode. A delta is only ever exercised as "from this
       * state to that one", so a single wrong transition hides behind every
       * other passing case — and it surfaces as a package short by a session
       * that nobody can reconstruct.
       */
      for (const first of ALL_PAIRS) {
        const walked = replay([first, final]);
        const direct = fromScratch(final);

        expect(
          walked.used,
          `${first.tutor}/${first.student} -> ${final.tutor}/${final.student} consumed ${walked.used}`,
        ).toBe(direct.used);
        expect(
          walked.earned.toString(),
          `${first.tutor}/${first.student} -> ${final.tutor}/${final.student} earned ${walked.earned}`,
        ).toBe(direct.earned.toString());
      }
    },
  );

  it("survives a long correction chain without accumulating error", () => {
    // Ops correcting a mark four times is rare but not impossible, and each
    // step is a Decimal subtraction. Float arithmetic would drift here.
    const chain: Array<{ tutor: AttendanceStatus; student: AttendanceStatus }> = [
      { tutor: "present", student: "present" },
      { tutor: "present", student: "absent" },
      { tutor: "absent", student: "absent" },
      { tutor: "present", student: "excused" },
      { tutor: "present", student: "late" },
    ];

    const walked = replay(chain);
    const direct = fromScratch(chain.at(-1)!);

    expect(walked.used).toBe(direct.used);
    expect(walked.earned.toString()).toBe(direct.earned.toString());
    expect(walked.corrections).toBe(chain.length - 1);
  });

  it("never leaves the family's package negative, however the marks move", () => {
    // `sessionsRemaining` clamps, but the stored `sessionsUsed` must not go
    // below zero either — a correction that un-consumes a session the family
    // never consumed would hand them a free class.
    for (const first of ALL_PAIRS) {
      for (const second of ALL_PAIRS) {
        const walked = replay([first, second]);
        expect(walked.used).toBeGreaterThanOrEqual(0);
        expect(walked.used).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("the parent notification agrees with what was charged", () => {
  it("never tells a family they were not charged while consuming their session", () => {
    /**
     * The one contradiction a family would actually notice, and the one that
     * turns into a refund conversation. The message and the balance are
     * decided by the same function, so this asserts they cannot be edited
     * apart.
     */
    for (const mark of ALL_PAIRS) {
      const outcome = resolveAttendance({ ...mark, tutorRate: RATE });
      if (outcome.parentMessage?.includes("have not been charged")) {
        expect(outcome.consumesSession, `${mark.tutor}/${mark.student}`).toBe(false);
      }
      if (outcome.parentMessage?.includes("has been used")) {
        expect(outcome.consumesSession, `${mark.tutor}/${mark.student}`).toBe(true);
      }
    }
  });

  it("always tells the family when the tutor was the one who did not turn up", () => {
    for (const student of ATTENDANCE_STATUSES) {
      for (const tutor of ["absent", "excused"] as const) {
        const outcome = resolveAttendance({ tutor, student, tutorRate: RATE });
        expect(outcome.notifyParent, `tutor=${tutor} student=${student}`).toBe(true);
        expect(outcome.consumesSession).toBe(false);
        expect(outcome.tutorEarns.isZero()).toBe(true);
      }
    }
  });

  it("does not notify a family about an ordinary class they attended", () => {
    const outcome = resolveAttendance({ tutor: "present", student: "present", tutorRate: RATE });
    expect(outcome.notifyParent).toBe(false);
    expect(outcome.parentMessage).toBeNull();
  });
});

describe("what the tutor is actually paid", () => {
  it("applies commission to the delta, not to a recomputed gross", () => {
    // The ledger stores net. If a correction recomputed gross and re-applied
    // commission, a corrected class would be charged commission twice.
    const first = attendanceChange({
      tutor: "present",
      student: "present",
      prior: { tutor: null, student: null },
      rate: RATE,
    });
    const corrected = attendanceChange({
      tutor: "absent",
      student: "present",
      prior: { tutor: "present", student: "present" },
      rate: RATE,
    });

    const net = afterCommission(first.outcome.tutorEarns, 20);
    const netBack = afterCommission(corrected.earningsDelta.negated(), 20);

    // Un-earning the class takes back exactly what was earned, net of the same
    // commission — the tutor is not left owing a fee for a class that was
    // struck off.
    expect(netBack.toString()).toBe(net.toString());
  });

  it("leaves nothing owed after a mark is fully reversed", () => {
    const walked = replay([
      { tutor: "present", student: "present" },
      { tutor: "absent", student: "present" },
    ]);
    expect(walked.earned.isZero()).toBe(true);
    expect(walked.used).toBe(0);
  });

  it("keeps the package arithmetic honest against a real package row", () => {
    const pkg = { sessionsTotal: 10, sessionsUsed: 3 };
    const change = attendanceChange({
      tutor: "present",
      student: "present",
      prior: { tutor: null, student: null },
      rate: RATE,
    });

    const after = { ...pkg, sessionsUsed: pkg.sessionsUsed + change.consumeDelta };
    expect(sessionsRemaining(after)).toBe(6);
  });
});
