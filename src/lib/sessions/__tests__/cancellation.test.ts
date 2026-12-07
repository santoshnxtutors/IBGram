import { describe, expect, it } from "vitest";

import { DEFAULT_POLICY, policyProblem, quoteCancellation } from "../cancellation";

/**
 * Inside the window waives, outside charges, and **the figure shown matches
 * the figure charged**.
 *
 * The plan names all three. The third is the one that decides the shape of the
 * code: a quote and a charge computed by two different functions will drift,
 * and the first person to notice is a parent reading a statement that
 * disagrees with the dialog they clicked through.
 *
 * So there is one function, it is pure, and `now` is a parameter — a figure
 * that changes because a clock ticked between the dialog opening and the
 * button being pressed is the same bug wearing a different hat.
 */

/** A class on 4 March at 16:30 IST. */
const CLASS_AT = new Date("2026-03-04T11:00:00.000Z");
const VALUE = "1000.00";

const hoursBefore = (hours: number) => new Date(CLASS_AT.getTime() - hours * 3_600_000);

describe("inside the notice period", () => {
  it("waives the fee entirely", () => {
    const quote = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: VALUE,
      now: hoursBefore(48),
      reason: "student",
    });

    expect(quote.waived).toBe(true);
    expect(quote.fee.toFixed(2)).toBe("0.00");
    expect(quote.consumesSession).toBe(false);
  });

  it("waives at EXACTLY the window, not one second inside it", () => {
    // Charging somebody who cancelled precisely 24 hours ahead reads as a
    // trick, and it is the boundary every policy argument lands on.
    const exact = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: VALUE,
      now: hoursBefore(24),
      reason: "student",
    });

    expect(exact.waived).toBe(true);
    expect(exact.fee.toFixed(2)).toBe("0.00");
  });

  it("charges one minute inside the window", () => {
    const late = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: VALUE,
      now: new Date(hoursBefore(24).getTime() + 60_000),
      reason: "student",
    });

    expect(late.waived).toBe(false);
    expect(late.fee.toFixed(2)).toBe("500.00");
  });
});

describe("outside the notice period", () => {
  it("charges the late percentage", () => {
    const quote = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: VALUE,
      now: hoursBefore(2),
      reason: "student",
    });

    expect(quote.waived).toBe(false);
    expect(quote.fee.toFixed(2)).toBe("500.00");
    expect(quote.consumesSession).toBe(true);
  });

  it("charges after the class has already started", () => {
    const quote = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: VALUE,
      now: new Date(CLASS_AT.getTime() + 10 * 60_000),
      reason: "student",
    });

    expect(quote.fee.toFixed(2)).toBe("500.00");
    expect(quote.hoursBefore).toBeLessThan(0);
    expect(quote.explanation).toMatch(/already started/i);
  });

  it("charges the full no-show percentage when nobody cancelled at all", () => {
    const quote = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: VALUE,
      now: new Date(CLASS_AT.getTime() + 3_600_000),
      reason: "no-show",
    });

    expect(quote.fee.toFixed(2)).toBe("1000.00");
    expect(quote.consumesSession).toBe(true);
  });
});

describe("who cancelled matters more than when", () => {
  it("never charges the family when the TUTOR cancels, however late", () => {
    /**
     * Checked before the window, deliberately. The notice period measures how
     * much warning the FAMILY gave — charging a parent because the tutor
     * pulled out two hours beforehand would be indefensible, and a policy
     * table that could express it is one somebody will eventually
     * misconfigure.
     */
    const quote = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: VALUE,
      now: new Date(CLASS_AT.getTime() - 60_000),
      reason: "tutor",
    });

    expect(quote.fee.toFixed(2)).toBe("0.00");
    expect(quote.consumesSession).toBe(false);
    expect(quote.waived).toBe(true);
  });

  it("never charges when operations cancels", () => {
    const quote = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: VALUE,
      now: new Date(CLASS_AT.getTime() - 60_000),
      reason: "operations",
    });

    expect(quote.fee.toFixed(2)).toBe("0.00");
    expect(quote.consumesSession).toBe(false);
  });
});

describe("the figure shown is the figure charged", () => {
  it("returns the same fee for the same inputs, every time", () => {
    const input = {
      scheduledAt: CLASS_AT,
      sessionValue: VALUE,
      now: hoursBefore(2),
      reason: "student" as const,
    };

    const shown = quoteCancellation(input);
    const charged = quoteCancellation(input);

    expect(charged.fee.toFixed(2)).toBe(shown.fee.toFixed(2));
    expect(charged.consumesSession).toBe(shown.consumesSession);
    expect(charged.explanation).toBe(shown.explanation);
  });

  it("does not move because a clock ticked between the quote and the charge", () => {
    /**
     * `now` is a parameter so the caller can pass ONE instant to both the
     * dialog and the write. If this ever reads `new Date()` internally, a
     * cancellation at 14:59:59 could be quoted free and charged late.
     */
    const at = hoursBefore(24.001);

    const shown = quoteCancellation({ scheduledAt: CLASS_AT, sessionValue: VALUE, now: at, reason: "student" });
    // A second passes in the real world; the recorded instant does not change.
    const charged = quoteCancellation({ scheduledAt: CLASS_AT, sessionValue: VALUE, now: at, reason: "student" });

    expect(shown.waived).toBe(true);
    expect(charged.waived).toBe(true);
  });
});

describe("the arithmetic is exact", () => {
  it("does not drift on a value floating point gets wrong", () => {
    /**
     * 0.1 + 0.2 is 0.30000000000000004 in IEEE-754. A fee computed in floats
     * drifts from the fee charged, by fractions of a rupee per row, until a
     * statement stops balancing.
     */
    const quote = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: "0.30",
      now: hoursBefore(1),
      reason: "student",
    });

    expect(quote.fee.toFixed(2)).toBe("0.15");
  });

  it("rounds half up, to two places, like the rest of the ledger", () => {
    // 50% of 1234.57 is 617.285, which must round to 617.29 and not 617.28.
    const quote = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: "1234.57",
      now: hoursBefore(1),
      reason: "student",
    });

    expect(quote.fee.toFixed(2)).toBe("617.29");
  });

  it("handles a large package value without losing precision", () => {
    const quote = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: "999999.99",
      now: new Date(CLASS_AT.getTime() + 1000),
      reason: "no-show",
    });

    expect(quote.fee.toFixed(2)).toBe("999999.99");
  });
});

describe("a custom policy", () => {
  it("honours a different window and percentage", () => {
    const quote = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: VALUE,
      now: hoursBefore(5),
      reason: "student",
      policy: { freeHours: 4, lateFeePercent: 25, noShowFeePercent: 100, consumesSession: false },
    });

    expect(quote.waived).toBe(true);
  });

  it("can charge a fee WITHOUT consuming the session", () => {
    // Charging a fee and taking the session is a double punishment, and doing
    // it by accident is the kind of thing that reaches a review site.
    const quote = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: VALUE,
      now: hoursBefore(1),
      reason: "student",
      policy: { freeHours: 24, lateFeePercent: 50, noShowFeePercent: 100, consumesSession: false },
    });

    expect(quote.fee.toFixed(2)).toBe("500.00");
    expect(quote.consumesSession).toBe(false);
  });

  it("charges nothing when the late fee is zero", () => {
    const quote = quoteCancellation({
      scheduledAt: CLASS_AT,
      sessionValue: VALUE,
      now: hoursBefore(1),
      reason: "student",
      policy: { freeHours: 24, lateFeePercent: 0, noShowFeePercent: 0, consumesSession: true },
    });

    expect(quote.fee.toFixed(2)).toBe("0.00");
  });
});

describe("policyProblem", () => {
  it("accepts the default", () => {
    expect(policyProblem(DEFAULT_POLICY)).toBeNull();
  });

  it("refuses a percentage above 100, which would charge more than the class cost", () => {
    expect(
      policyProblem({ ...DEFAULT_POLICY, lateFeePercent: 150 }),
    ).toMatch(/between 0 and 100/);
    expect(
      policyProblem({ ...DEFAULT_POLICY, noShowFeePercent: -1 }),
    ).toMatch(/between 0 and 100/);
  });

  it("refuses an absurd notice period", () => {
    expect(policyProblem({ ...DEFAULT_POLICY, freeHours: -1 })).toMatch(/0 and 720/);
    expect(policyProblem({ ...DEFAULT_POLICY, freeHours: 10_000 })).toMatch(/0 and 720/);
  });

  it("refuses a non-finite value rather than producing NaN money", () => {
    expect(policyProblem({ ...DEFAULT_POLICY, lateFeePercent: Number.NaN })).not.toBeNull();
    expect(policyProblem({ ...DEFAULT_POLICY, freeHours: Number.POSITIVE_INFINITY })).not.toBeNull();
  });
});

describe("a class that carries no charge", () => {
  /**
   * A free demo is priced at 0.00. Quoting "50% is charged" to a family who is
   * charged nothing is a figure on screen that disagrees with the one charged —
   * the exact drift this file exists to prevent.
   */
  it("waives a late cancellation in words, not as a percentage of nothing", () => {
    const quote = quoteCancellation({ scheduledAt: CLASS_AT, sessionValue: "0.00", now: hoursBefore(2), reason: "student" });
    expect(quote.fee.toFixed(2)).toBe("0.00");
    expect(quote.waived).toBe(true);
    expect(quote.explanation).not.toMatch(/%/);
    expect(quote.explanation).toMatch(/no charge/);
  });

  it("does the same for a no-show", () => {
    const quote = quoteCancellation({ scheduledAt: CLASS_AT, sessionValue: "0.00", now: hoursBefore(-1), reason: "no-show" });
    expect(quote.fee.toFixed(2)).toBe("0.00");
    expect(quote.waived).toBe(true);
    expect(quote.explanation).not.toMatch(/%/);
  });

  it("still charges a priced class the policy's percentage", () => {
    const quote = quoteCancellation({ scheduledAt: CLASS_AT, sessionValue: VALUE, now: hoursBefore(2), reason: "student" });
    expect(quote.waived).toBe(false);
    expect(quote.explanation).toMatch(/%/);
  });
});
