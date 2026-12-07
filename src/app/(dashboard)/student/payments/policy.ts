import type { RefundPolicy } from "@/lib/student/checkout";

/**
 * The refund terms `refundEligibility()` is judged against.
 *
 * ## Why this is read from the environment and not typed in
 *
 * Nothing in the schema or in `src/lib` holds a refund policy — the only
 * `RefundPolicy` in the repo is the TYPE in `src/lib/student/checkout.ts`. So
 * there are three ways to put a refundable figure in front of a parent, and
 * two of them are wrong:
 *
 *   1. Invent one ("7 days, 10% administration charge"). That is a number a
 *      parent acts on and nobody has agreed to. It is the worst option and it
 *      is the easiest to write.
 *   2. Show no figure at all. That fails S5's "show how much is refundable
 *      and WHY", and leaves the student phoning to ask — the thing this page
 *      exists to stop.
 *   3. Read the terms from configuration, default to the NEUTRAL policy, and
 *      say on screen which of the two is in force.
 *
 * This is (3). The defaults are the identity policy — no deadline, no charge,
 * nothing held back — so an unconfigured environment quotes the plain value
 * of the unused sessions and nothing is fabricated in either direction. The
 * `configured` flag is what the page uses to word the sentence: agreed terms,
 * or a figure the team confirms on review.
 *
 * When the business settles its terms these move to a settings row and this
 * module reads that instead; the shape it returns does not change.
 */

const DEFAULTS: RefundPolicy = {
  windowDays: null,
  retainedPercent: 0,
  nonRefundableSessions: 0,
};

/** A whole number from the environment, or null when it is absent or junk. */
function wholeNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  // Refused rather than coerced: `Number("")` is 0 and `Number("7 days")` is
  // NaN, and either silently becoming a policy is how a typo in a deploy
  // variable turns into a quote. An unreadable value falls back to the
  // neutral default, which is visible on screen as "not agreed yet".
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * The terms in force, and whether anybody has actually set them.
 *
 * Server-side only by habit, not by import: it reads `process.env`, which is
 * empty in the browser, so the page resolves it once and passes the result
 * down as a prop rather than letting a client component read it and get the
 * neutral policy by accident.
 */
export function refundPolicy(): { policy: RefundPolicy; configured: boolean } {
  const windowDays = wholeNumber(process.env.STUDENT_REFUND_WINDOW_DAYS);
  const retainedPercent = wholeNumber(process.env.STUDENT_REFUND_RETAINED_PERCENT);
  const nonRefundableSessions = wholeNumber(process.env.STUDENT_REFUND_NONREFUNDABLE_SESSIONS);

  const configured =
    windowDays !== null || retainedPercent !== null || nonRefundableSessions !== null;

  return {
    configured,
    policy: {
      windowDays: windowDays ?? DEFAULTS.windowDays,
      retainedPercent: retainedPercent ?? DEFAULTS.retainedPercent,
      nonRefundableSessions: nonRefundableSessions ?? DEFAULTS.nonRefundableSessions,
    },
  };
}
