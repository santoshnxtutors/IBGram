import "server-only";

import { prisma } from "@/lib/db";
import { isMissingSchema } from "@/lib/student/payments";
import { CheckoutError } from "@/lib/student/checkout";
import { quoteAllPlans } from "@/lib/booking/plans";
import { formatMoney } from "@/lib/money/decimal";
import { convertPrice } from "@/lib/booking/currency-rates";

/**
 * What this tutor costs, for the public profile.
 *
 * ## Why this loader exists at all
 *
 * `getPublicTutorsFromDb()` maps `Tutor.hourlyRate` into a display string
 * (`"₹2500/hr"`) and throws the number away. A price cannot be derived from
 * that string without parsing a symbol back out of it, and a parser is how a
 * ₹2,500 tutor becomes a ₹2 tutor. So the raw `Decimal` is read here, once,
 * `.toString()`d at the boundary, and handed to `quoteAllPlans()` — the only
 * thing in the product allowed to decide what to charge.
 *
 * ## Why everything leaves formatted
 *
 * The profile is a client component (demo modal, WhatsApp, back button) and
 * `@/lib/student/checkout` is `server-only`, so `plans.ts` cannot cross the
 * boundary. The quote is therefore resolved here and the cards leave as plain
 * display strings. Nothing downstream multiplies, divides or re-parses them.
 *
 * ## Why a tutor can come back unbookable
 *
 * `hourlyRate` is nullable, and a tutor without one has no price — not a price
 * of zero, and not the platform average. `bookable: false` is the honest
 * answer, and the page renders a sentence instead of a button. A "Free" plan
 * card for a misconfigured tutor would be clicked.
 */

export type PlanCard = {
  /** Becomes `?plan=` on the checkout link. */
  id: string;
  name: string;
  summary: string;
  sessions: number;
  validDays: number;
  /** Formatted. What the parent pays for the whole plan. */
  total: string;
  /**
   * The same figure unformatted, at the currency's scale. Only for
   * `schema.org/Offer`, which wants a bare number and a separate currency —
   * never for arithmetic and never rendered.
   */
  totalAmount: string;
  /** Formatted. What one lesson works out at ON THIS PLAN, after any discount. */
  perSession: string;
  /** Formatted, or null when the plan carries no discount. */
  saving: string | null;
  /** The discount's own wording, straight off the quote line. */
  savingLabel: string | null;
};

export type TutorPricing = {
  /** True only when `quoteAllPlans` produced cards. Gates the paid CTA. */
  bookable: boolean;
  plans: PlanCard[];
  /** Formatted hourly rate, or null. Shown as the anchor above the cards. */
  hourlyRate: string | null;
  /** ISO code the plans are priced in, for `schema.org/Offer`. Null when unbookable. */
  currency: string | null;
  /**
   * One sentence a parent reads where the prices would have been. Null when
   * the tutor is bookable.
   */
  unavailableReason: string | null;
  /**
   * The same prices in US dollars, for the "See in $" switch. Converted on the
   * server from the stored rate (the conversion checkout uses with `cur=USD`),
   * so the dollar figure shown is the one charged. Null when the tutor already
   * charges in USD or no rate is stored.
   */
  usd: { hourlyRate: string; plans: Record<string, { total: string; perSession: string }> } | null;
};

const NOT_PRICED =
  "This tutor has not set a lesson rate yet, so they cannot be booked and paid for online. A free demo is still available, and we will confirm pricing with you after it.";

function unbookable(reason: string): TutorPricing {
  return { bookable: false, plans: [], hourlyRate: null, currency: null, unavailableReason: reason, usd: null };
}

export async function loadTutorPricing(tutorId: string, startsAt: Date): Promise<TutorPricing> {
  if (!tutorId) return unbookable(NOT_PRICED);

  let row: { hourlyRate: unknown; currency: string } | null;
  try {
    row = await prisma.tutor.findUnique({
      where: { id: tutorId },
      select: { hourlyRate: true, currency: true },
    });
  } catch (error) {
    // A column the migration has not added yet must not 500 a page a parent is
    // reading. By code only — a dead database keeps throwing.
    if (!isMissingSchema(error)) throw error;
    return unbookable(
      "Online booking is not switched on for this profile yet. A free demo is still available.",
    );
  }

  if (!row || row.hourlyRate == null) return unbookable(NOT_PRICED);

  // Decimal -> string once, here. Never Number().
  const hourlyRate = String(row.hourlyRate);
  const currency = row.currency;

  let quotes;
  try {
    quotes = quoteAllPlans({ hourlyRate, currency }, startsAt);
  } catch (error) {
    // `CheckoutError` is a refused quote — a rate of zero, an absurd rate, a
    // currency that is not a currency. Operator wording, so the parent gets
    // the plain sentence instead.
    if (!(error instanceof CheckoutError)) throw error;
    return unbookable(NOT_PRICED);
  }

  if (quotes.length === 0) return unbookable(NOT_PRICED);

  return {
    bookable: true,
    hourlyRate: formatMoney(hourlyRate, currency),
    currency,
    unavailableReason: null,
    usd: await inDollars(hourlyRate, currency, quotes),
    plans: quotes.map(({ plan, quote, perSession }) => {
      const applied = quote.applied[0] ?? null;
      return {
        id: plan.id,
        name: plan.name,
        summary: plan.summary,
        sessions: plan.sessions,
        validDays: plan.validDays,
        total: formatMoney(quote.total, quote.currency),
        totalAmount: quote.total,
        perSession: formatMoney(perSession, quote.currency),
        saving: applied ? formatMoney(applied.amount, quote.currency) : null,
        savingLabel: applied ? applied.label : null,
      };
    }),
  };
}

/** Every figure on the panel in USD, or null if any one cannot be converted. */
async function inDollars(
  hourlyRate: string,
  currency: string,
  quotes: ReturnType<typeof quoteAllPlans>,
): Promise<TutorPricing["usd"]> {
  if (currency === "USD") return null;
  const usd = (amount: string) => convertPrice({ amount, from: currency, to: "USD" });
  const [rate, ...rest] = await Promise.all([
    usd(hourlyRate),
    ...quotes.flatMap(({ quote, perSession }) => [usd(quote.total), usd(perSession)]),
  ]);
  if (!rate || rest.some((value) => !value)) return null;

  const plans: Record<string, { total: string; perSession: string }> = {};
  quotes.forEach(({ plan }, index) => {
    plans[plan.id] = {
      total: formatMoney(rest[index * 2]!.amount, "USD"),
      perSession: formatMoney(rest[index * 2 + 1]!.amount, "USD"),
    };
  });
  return { hourlyRate: formatMoney(rate.amount, "USD"), plans };
}
