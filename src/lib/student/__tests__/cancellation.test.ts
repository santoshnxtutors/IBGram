import { describe, expect, it } from "vitest";

import {
  CancellationPolicyError,
  type CancellationOutcome,
  cancellationOutcome,
  formatMinor,
  minorFromAmount,
  policyProblem,
  type StudentCancellationPolicy,
} from "../cancellation";

/**
 * The spec studentplan.md §S2 names: **"the fee shown equals the fee charged,
 * inside and outside the window."**
 *
 * The bug has a shape. The dialog says "no charge", the student taps confirm,
 * the server recomputes the fee with its own clock and its own copy of the
 * policy, and ₹500 lands on the next invoice. Nobody writes that deliberately
 * — it falls out of two places being able to work out a fee.
 *
 * So the central test here is not "the fee is 500 for these inputs". It is
 * that the amount named in the sentence a student reads is the SAME NUMBER as
 * the one that reaches the ledger, for every branch of the function. That is
 * what `quotedAmount` below extracts and asserts.
 */

const POLICY: StudentCancellationPolicy = {
  freeHours: 24,
  lateFeePercent: 50,
  sessionValueMinor: 150_000, // ₹1,500.00
  currency: "INR",
  consumesSession: true,
};

/** 4 March 2026, 16:30 IST. */
const CLASS_AT = new Date("2026-03-04T11:00:00.000Z");

const hoursBefore = (hours: number): Date => new Date(CLASS_AT.getTime() - hours * 3_600_000);

/**
 * Pull the money figure back OUT of the sentence the student reads.
 *
 * Parsing the prose is the point: it is the only way to assert that the
 * rendered words and the charged integer are the same fact. A test that read
 * `outcome.feeMinor` twice would prove nothing at all.
 */
function quotedAmount(outcome: CancellationOutcome): number {
  const amounts = [...outcome.reason.matchAll(/(?:₹|[A-Z]{3}\s)([\d,]+\.\d{2})/g)].map((match) =>
    minorFromAmount(match[1]!.replace(/,/g, "")),
  );
  expect(
    amounts.length,
    `the sentence must name exactly one amount, got: ${outcome.reason}`,
  ).toBe(1);
  return amounts[0]!;
}

describe("the fee shown equals the fee charged", () => {
  it("holds across the whole input matrix, on both sides of the window", () => {
    const cases = [
      { hours: 72, label: "three days ahead" },
      { hours: 25, label: "just outside" },
      { hours: 24, label: "exactly at the edge" },
      { hours: 23.999, label: "a whisker inside" },
      { hours: 6, label: "same day" },
      { hours: 0, label: "as it starts" },
      { hours: -2, label: "two hours after it started" },
    ] as const;

    for (const action of ["cancel", "reschedule"] as const) {
      for (const percent of [0, 50, 100, 33]) {
        for (const probe of cases) {
          const outcome = cancellationOutcome({
            startsAt: CLASS_AT,
            now: hoursBefore(probe.hours),
            policy: { ...POLICY, lateFeePercent: percent },
            action,
          });

          expect(
            quotedAmount(outcome),
            `${action} ${probe.label} at ${percent}%: the sentence and the charge disagree`,
          ).toBe(outcome.feeMinor);

          // And the formatted label is the same number a third time, since it
          // is what the button and the receipt both print.
          expect(outcome.feeLabel).toBe(formatMinor(outcome.feeMinor, "INR"));
        }
      }
    }
  });

  it("never claims a waiver while carrying a charge", () => {
    for (const hours of [48, 24, 23, 1, -1]) {
      const outcome = cancellationOutcome({
        startsAt: CLASS_AT,
        now: hoursBefore(hours),
        policy: POLICY,
      });
      // `waived` drives whether the dialog shows a warning at all. A waived
      // outcome with a non-zero fee is the silent version of the bug.
      expect(outcome.waived).toBe(outcome.feeMinor === 0);
    }
  });

  it("gives the same answer twice for the same captured instant", () => {
    // Why `now` is a parameter: the dialog opening at 14:59:59.999 and the
    // button being pressed at 15:00:00.001 must not straddle the edge.
    const captured = hoursBefore(24);
    const shown = cancellationOutcome({ startsAt: CLASS_AT, now: captured, policy: POLICY });
    const charged = cancellationOutcome({ startsAt: CLASS_AT, now: captured, policy: POLICY });

    expect(charged).toEqual(shown);
  });
});

describe("the free-window boundary", () => {
  it("is free at EXACTLY the edge", () => {
    // `>=`, not `>`. A student who cancels at precisely 24 hours is inside the
    // notice period they were promised, and charging them reads as a trick.
    const outcome = cancellationOutcome({
      startsAt: CLASS_AT,
      now: hoursBefore(24),
      policy: POLICY,
    });

    expect(outcome.hoursBefore).toBe(24);
    expect(outcome.window).toBe("free");
    expect(outcome.feeMinor).toBe(0);
    expect(outcome.waived).toBe(true);
  });

  it("charges one millisecond inside the edge", () => {
    const outcome = cancellationOutcome({
      startsAt: CLASS_AT,
      now: new Date(CLASS_AT.getTime() - 24 * 3_600_000 + 1),
      policy: POLICY,
    });

    expect(outcome.window).toBe("late");
    expect(outcome.feeMinor).toBe(75_000); // 50% of ₹1,500.00
    expect(outcome.waived).toBe(false);
  });

  it("is still free one millisecond outside the edge", () => {
    const outcome = cancellationOutcome({
      startsAt: CLASS_AT,
      now: new Date(CLASS_AT.getTime() - 24 * 3_600_000 - 1),
      policy: POLICY,
    });

    expect(outcome.feeMinor).toBe(0);
    expect(outcome.window).toBe("free");
  });

  it("honours a zero-hour policy: free until the class starts", () => {
    const immediate = { ...POLICY, freeHours: 0 };

    expect(
      cancellationOutcome({ startsAt: CLASS_AT, now: CLASS_AT, policy: immediate }).window,
    ).toBe("free");
    expect(
      cancellationOutcome({
        startsAt: CLASS_AT,
        now: new Date(CLASS_AT.getTime() + 1),
        policy: immediate,
      }).window,
    ).toBe("started");
  });

  it("separates a class that has started from one merely inside the window", () => {
    const started = cancellationOutcome({
      startsAt: CLASS_AT,
      now: hoursBefore(-0.5),
      policy: POLICY,
    });

    expect(started.window).toBe("started");
    expect(started.hoursBefore).toBeLessThan(0);
    expect(started.reason).toContain("already started");
    // Still the late fee, not a different number invented for this branch.
    expect(started.feeMinor).toBe(75_000);
  });

  it("never prints a negative hour count in the sentence", () => {
    // `Math.floor(-0.5)` is -1, so an unclamped sentence read "you are giving
    // -1 hours", which is not a thing a dialog can say.
    const outcome = cancellationOutcome({
      startsAt: CLASS_AT,
      now: hoursBefore(0.5),
      policy: POLICY,
    });
    expect(outcome.reason).not.toMatch(/-\d+ hours/);
  });
});

describe("reschedule inside the free window", () => {
  it("charges nothing and says so", () => {
    const outcome = cancellationOutcome({
      startsAt: CLASS_AT,
      now: hoursBefore(48),
      policy: POLICY,
      action: "reschedule",
    });

    expect(outcome.feeMinor).toBe(0);
    expect(outcome.waived).toBe(true);
    expect(outcome.consumesSession).toBe(false);
    // "says so" is part of the requirement, not decoration: a free move with
    // no sentence confirming it is free is the state a student does not trust.
    expect(outcome.reason).toContain("free");
    expect(outcome.reason).toContain("₹0.00");
    expect(outcome.reason).toMatch(/moving this class/i);
  });

  it("charges the same as a cancellation once inside the window", () => {
    const now = hoursBefore(3);
    const moved = cancellationOutcome({
      startsAt: CLASS_AT,
      now,
      policy: POLICY,
      action: "reschedule",
    });
    const dropped = cancellationOutcome({ startsAt: CLASS_AT, now, policy: POLICY });

    // Same money, different words. A cheaper late reschedule would be a
    // separate product decision and is not in the plan.
    expect(moved.feeMinor).toBe(dropped.feeMinor);
    expect(moved.reason).not.toBe(dropped.reason);
  });

  it("defaults to cancelling when no action is given", () => {
    const outcome = cancellationOutcome({
      startsAt: CLASS_AT,
      now: hoursBefore(2),
      policy: POLICY,
    });
    expect(outcome.action).toBe("cancel");
    expect(outcome.reason).toMatch(/cancelling this class/i);
  });
});

describe("the session and the fee are separate penalties", () => {
  it("does not consume the session inside the free window", () => {
    expect(
      cancellationOutcome({ startsAt: CLASS_AT, now: hoursBefore(48), policy: POLICY })
        .consumesSession,
    ).toBe(false);
  });

  it("consumes it on a late cancellation when the policy says so", () => {
    expect(
      cancellationOutcome({ startsAt: CLASS_AT, now: hoursBefore(2), policy: POLICY })
        .consumesSession,
    ).toBe(true);

    expect(
      cancellationOutcome({
        startsAt: CLASS_AT,
        now: hoursBefore(2),
        policy: { ...POLICY, consumesSession: false },
      }).consumesSession,
    ).toBe(false);
  });

  it("takes neither when the late fee is zero", () => {
    // A business that set the late fee to 0 has decided late cancellations are
    // free. Taking the session anyway is the same charge under another name.
    const free = { ...POLICY, lateFeePercent: 0, consumesSession: true };
    const outcome = cancellationOutcome({ startsAt: CLASS_AT, now: hoursBefore(2), policy: free });

    expect(outcome.feeMinor).toBe(0);
    expect(outcome.waived).toBe(true);
    expect(outcome.consumesSession).toBe(false);
  });
});

describe("the fee is integer arithmetic, not float", () => {
  it("computes an odd percentage of an odd value exactly", () => {
    // 33% of ₹1,999.99. In floats this is 659.9967 and rounds by luck; in
    // minor units it is Math.round(199999 * 33 / 100) = 66000 exactly.
    const outcome = cancellationOutcome({
      startsAt: CLASS_AT,
      now: hoursBefore(1),
      policy: { ...POLICY, sessionValueMinor: 199_999, lateFeePercent: 33 },
    });

    expect(outcome.feeMinor).toBe(66_000);
    expect(Number.isInteger(outcome.feeMinor)).toBe(true);
    expect(outcome.feeLabel).toBe("₹660.00");
  });

  it("rounds a half-paisa up, matching the ledger's ROUND_HALF_UP", () => {
    // 50% of 1 paisa is half a paisa. Rounded up, not truncated, so the
    // family's statement and the tutor's payout agree on the same paisa.
    expect(
      cancellationOutcome({
        startsAt: CLASS_AT,
        now: hoursBefore(1),
        policy: { ...POLICY, sessionValueMinor: 1, lateFeePercent: 50 },
      }).feeMinor,
    ).toBe(1);
  });

  it("charges the full value at 100%", () => {
    expect(
      cancellationOutcome({
        startsAt: CLASS_AT,
        now: hoursBefore(1),
        policy: { ...POLICY, lateFeePercent: 100 },
      }).feeMinor,
    ).toBe(150_000);
  });
});

describe("minorFromAmount — the one conversion from Prisma's Decimal", () => {
  it("reads the shapes Decimal.toString() actually produces", () => {
    expect(minorFromAmount("1500.00")).toBe(150_000);
    expect(minorFromAmount("1500")).toBe(150_000);
    expect(minorFromAmount("1500.5")).toBe(150_050);
    expect(minorFromAmount("0.07")).toBe(7);
    expect(minorFromAmount("0")).toBe(0);
    expect(minorFromAmount("-125.50")).toBe(-12_550);
    expect(minorFromAmount("  42.25  ")).toBe(4_225);
  });

  it("keeps the precision parseFloat would have lost", () => {
    // 0.1 + 0.2 is 0.30000000000000004 in IEEE-754. Here the three values are
    // 10, 20 and 30 and the addition is exact, which is the whole reason this
    // module counts paise rather than rupees.
    expect(minorFromAmount("0.10") + minorFromAmount("0.20")).toBe(minorFromAmount("0.30"));
  });

  it("rounds a third decimal place half away from zero", () => {
    expect(minorFromAmount("1.075")).toBe(108);
    expect(minorFromAmount("1.074")).toBe(107);
    expect(minorFromAmount("1.0749999")).toBe(107);
    expect(minorFromAmount("-1.075")).toBe(-108);
    // Carrying all the way through the rupee.
    expect(minorFromAmount("1.996")).toBe(200);
    expect(minorFromAmount("9.999")).toBe(1_000);
  });

  it("throws rather than guessing at something it cannot read", () => {
    // NEVER FABRICATE: a value this cannot parse must not become a
    // plausible-looking number, because that number is what gets charged. An
    // error means "we could not price this", which is recoverable.
    for (const bad of ["", "   ", "₹1500", "1,500.00", "1.5e3", "abc", "1.2.3", "NaN", "--5"]) {
      expect(() => minorFromAmount(bad), `should reject ${JSON.stringify(bad)}`).toThrow(
        CancellationPolicyError,
      );
    }
  });
});

describe("formatMinor", () => {
  it("always shows two decimal places", () => {
    expect(formatMinor(0, "INR")).toBe("₹0.00");
    expect(formatMinor(7, "INR")).toBe("₹0.07");
    expect(formatMinor(150_000, "INR")).toBe("₹1,500.00");
    expect(formatMinor(-12_550, "INR")).toBe("-₹125.50");
  });

  it("names a currency it has no symbol for, rather than assuming rupees", () => {
    // An overseas family paying in dirhams must not read a rupee sign. It is
    // the same number with a different meaning.
    expect(formatMinor(45_000, "AED")).toBe("AED 450.00");
  });

  it("groups in the Indian system, which is where most of the money is", () => {
    expect(formatMinor(1_200_000, "INR")).toBe("₹12,000.00");
    expect(formatMinor(10_000_000, "INR")).toBe("₹1,00,000.00");
  });

  it("round-trips through minorFromAmount", () => {
    for (const minor of [0, 1, 99, 100, 150_000, 199_999]) {
      const text = formatMinor(minor, "AED").replace("AED ", "").replace(/,/g, "");
      expect(minorFromAmount(text)).toBe(minor);
    }
  });
});

describe("a misconfigured policy is refused, not applied", () => {
  it("names the problem for each bad field", () => {
    expect(policyProblem(POLICY)).toBeNull();
    expect(policyProblem({ ...POLICY, freeHours: -1 })).toMatch(/notice period/);
    expect(policyProblem({ ...POLICY, freeHours: 721 })).toMatch(/notice period/);
    expect(policyProblem({ ...POLICY, freeHours: Number.NaN })).toMatch(/notice period/);
    expect(policyProblem({ ...POLICY, lateFeePercent: 250 })).toMatch(/percentage/);
    expect(policyProblem({ ...POLICY, lateFeePercent: -5 })).toMatch(/percentage/);
    expect(policyProblem({ ...POLICY, sessionValueMinor: -1 })).toMatch(/cannot be negative/);
    expect(policyProblem({ ...POLICY, sessionValueMinor: 10.5 })).toMatch(/whole number/);
  });

  it("throws instead of silently falling back to a default", () => {
    // A fee computed under terms nobody agreed to is worse than a failed
    // dialog. 250% of a class would charge a family two and a half times.
    expect(() =>
      cancellationOutcome({
        startsAt: CLASS_AT,
        now: hoursBefore(1),
        policy: { ...POLICY, lateFeePercent: 250 },
      }),
    ).toThrow(CancellationPolicyError);
  });

  it("rejects an unusable instant", () => {
    expect(() =>
      cancellationOutcome({ startsAt: new Date("nope"), now: CLASS_AT, policy: POLICY }),
    ).toThrow(CancellationPolicyError);
    expect(() =>
      cancellationOutcome({ startsAt: CLASS_AT, now: Number.NaN, policy: POLICY }),
    ).toThrow(CancellationPolicyError);
  });

  it("accepts millisecond numbers as well as Dates", () => {
    const fromDates = cancellationOutcome({
      startsAt: CLASS_AT,
      now: hoursBefore(2),
      policy: POLICY,
    });
    const fromNumbers = cancellationOutcome({
      startsAt: CLASS_AT.getTime(),
      now: hoursBefore(2).getTime(),
      policy: POLICY,
    });

    expect(fromNumbers).toEqual(fromDates);
  });
});

describe("the note stored on the session", () => {
  // Staff without money access read `cancellationNote`, and at a 50% fee the
  // amount is half the class value. The amount lives in `cancellationFee`.
  const MONEY = /[₹$€£]|\b[A-Z]{3}\s?\d|\d[\d,]*\.\d{2}/;

  it("names no amount in any window, and otherwise says what the dialog said", () => {
    const windows = new Set<string>();

    for (const action of ["cancel", "reschedule"] as const) {
      for (const percent of [0, 33, 50, 100]) {
        for (const currency of ["INR", "AED"]) {
          for (const hours of [72, 24, 6, 0.5, -2]) {
            const outcome = cancellationOutcome({
              startsAt: CLASS_AT,
              now: hoursBefore(hours),
              policy: { ...POLICY, lateFeePercent: percent, currency },
              action,
            });
            windows.add(outcome.window);

            expect(outcome.note, `${action} ${hours}h at ${percent}% in ${currency}`).not.toMatch(MONEY);
            if (outcome.window === "free") {
              expect(outcome.note).toMatch(/is free: you are giving \d+ hours' notice/);
              expect(outcome.note).toContain("Nothing is charged");
            } else {
              // The dialog's sentence, short of the amount.
              expect(outcome.reason).toBe(`${outcome.note.slice(0, -1)}: ${outcome.feeLabel}.`);
            }
          }
        }
      }
    }

    expect([...windows].sort()).toEqual(["free", "late", "started"]);
  });
});
