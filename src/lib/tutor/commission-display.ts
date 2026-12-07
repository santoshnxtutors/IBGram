import {
  commissionFor,
  type CommissionBreakdown,
  type CommissionContext,
  type CommissionRuleInput,
} from "@/lib/money/commission";
import { formatMoney, type Money } from "@/lib/money/decimal";

/**
 * Commission, stated plainly to the person it is taken from.
 *
 * Pure. No Prisma, no `server-only`.
 *
 * ## The whole point of this file
 *
 * **The rate shown to the tutor is the rate the engine applied.** Not a rate
 * recomputed for display, not "the tutor's usual rate", not a column cached on
 * a profile. If this file resolved the ladder a second time it could reach a
 * different rule from the one that priced the row — a city rule that has since
 * expired, a tutor rule added yesterday — and the tutor would be shown a
 * percentage that does not explain the figure next to it. That is a dispute
 * with no resolution, because both numbers are "correct".
 *
 * So the primitive here is `displayCommission(breakdown)`, which takes the
 * `CommissionBreakdown` the engine already produced and only renders it. It
 * cannot drift, because there is nothing left to drift. `commissionDisplayFor`
 * resolves and renders in one step for the case where no breakdown exists yet,
 * and it does so by calling `commissionFor` — the same door `buildPayout` and
 * the session ledger use.
 *
 * Note the field is `net`, not `tutorEarning`: `commissionFor` returns
 * `{gross, commission, net, percentage, flatFee, ruleId, source}` and this file
 * keeps those names rather than inventing a second vocabulary for the same
 * numbers.
 */

export type CommissionDisplay = {
  /** Null when no rule matched and the global default applied. */
  ruleId: string | null;
  gross: Money;
  commission: Money;
  /** What the tutor keeps. `net`, as the engine names it. */
  net: Money;
  percentage: Money;
  flatFee: Money;
  /** "20%" · "20% + ₹50.00" · "₹50.00" */
  rate: string;
  /** Where the rate came from, as the engine reported it: "city rule". */
  source: string;
  /** One sentence a tutor can read without asking anybody. */
  explanation: string;
};

/**
 * A percentage with no trailing noise: 20, not 20.00, and 17.5 kept as 17.5.
 *
 * Done on the Decimal, never by way of a number — `Number("17.5")` is harmless
 * today and is also exactly the habit that puts a float into a money path next
 * time somebody copies this line.
 */
function ratePercent(percentage: Money): string {
  return percentage.toDecimalPlaces(2).toString();
}

function rateLabel(percentage: Money, flatFee: Money, currency: string): string {
  const hasPercentage = !percentage.isZero();
  const hasFee = !flatFee.isZero();
  if (hasPercentage && hasFee) return `${ratePercent(percentage)}% + ${formatMoney(flatFee, currency)}`;
  if (hasFee) return formatMoney(flatFee, currency);
  // No percentage and no fee is a real, stateable arrangement — the tutor keeps
  // everything — and must not render as a blank cell.
  return `${ratePercent(percentage)}%`;
}

/**
 * Render a breakdown the engine already produced.
 *
 * The only function a surface should reach for when it has a priced row. It
 * does no arithmetic beyond formatting, which is what makes "the rate shown is
 * the rate applied" a property of the code rather than a thing to remember.
 */
export function displayCommission(
  breakdown: CommissionBreakdown,
  currency = "INR",
): CommissionDisplay {
  const rate = rateLabel(breakdown.percentage, breakdown.flatFee, currency);

  return {
    ruleId: breakdown.ruleId,
    gross: breakdown.gross,
    commission: breakdown.commission,
    net: breakdown.net,
    percentage: breakdown.percentage,
    flatFee: breakdown.flatFee,
    rate,
    source: breakdown.source,
    explanation:
      `IB Gram keeps ${rate} of ${formatMoney(breakdown.gross, currency)} — ` +
      `${formatMoney(breakdown.commission, currency)}. You keep ` +
      `${formatMoney(breakdown.net, currency)}. Rate from the ${breakdown.source}.`,
  };
}

/**
 * Resolve and render in one step, for a figure that has not been priced yet —
 * a quote on a proposal, say, where there is no ledger row to read.
 *
 * `context.on` is the date the earning happens, not today: a rate that starts
 * next month must not be quoted for a class this week.
 */
export function commissionDisplayFor(
  gross: Money | number | string,
  rules: readonly CommissionRuleInput[],
  context: CommissionContext,
  currency = "INR",
): CommissionDisplay {
  return displayCommission(commissionFor(gross, rules, context), currency);
}

/**
 * Did the tutor's cut change between two rows, and by how much?
 *
 * The question behind "why is this month less than last month" — which is
 * usually a rule change the tutor was never shown. Returns null when the rate
 * is the same, so a surface can render nothing rather than a reassurance
 * nobody asked for.
 */
export function rateChange(
  previous: CommissionDisplay,
  current: CommissionDisplay,
): { from: string; to: string; direction: "up" | "down"; sentence: string } | null {
  if (previous.percentage.equals(current.percentage) && previous.flatFee.equals(current.flatFee)) {
    return null;
  }

  // Compared on commission-per-unit, not on the percentage alone: a rule that
  // drops the percentage and adds a flat fee can take MORE while looking like a
  // cut, and that is the version a tutor notices three months later.
  const direction = current.percentage.greaterThan(previous.percentage) ||
    (current.percentage.equals(previous.percentage) && current.flatFee.greaterThan(previous.flatFee))
    ? "up"
    : "down";

  return {
    from: previous.rate,
    to: current.rate,
    direction,
    sentence:
      direction === "up"
        ? `Your commission went up from ${previous.rate} to ${current.rate} (${current.source}).`
        : `Your commission came down from ${previous.rate} to ${current.rate} (${current.source}).`,
  };
}

/**
 * The one rate a set of already-priced rows was charged, or null when the set
 * disagrees with itself.
 *
 * A period only HAS a rate when every line in it was priced the same way. A
 * rule that changed on the 15th leaves the month holding two, and whichever
 * one you pick to put in a sentence is wrong about the other half of the
 * lines. So this reports nothing rather than something it cannot stand behind.
 */
function soleRate(rows: readonly CommissionBreakdown[], currency: string): CommissionDisplay | null {
  const [first, ...rest] = rows;
  if (!first) return null;
  const mixed = rest.some(
    (row) => !row.percentage.equals(first.percentage) || !row.flatFee.equals(first.flatFee),
  );
  return mixed ? null : displayCommission(first, currency);
}

/**
 * `rateChange`, for two SETS of priced rows rather than two single figures.
 *
 * What a surface that groups earnings by month actually has in its hand: a
 * pile of rows per month, not one breakdown. Both sides are rendered from rows
 * the engine already priced, so the two rates named in the sentence are the
 * rates that produced the two totals the tutor is comparing — the ladder is
 * never resolved again here, because resolving it at render time could reach a
 * rule that priced neither month.
 */
export function rateChangeBetween(
  previous: readonly CommissionBreakdown[],
  current: readonly CommissionBreakdown[],
  currency = "INR",
): ReturnType<typeof rateChange> {
  const before = soleRate(previous, currency);
  const after = soleRate(current, currency);
  return before && after ? rateChange(before, after) : null;
}
