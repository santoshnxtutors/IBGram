"use server";

/**
 * What the tutor keeps out of the rate they are typing.
 *
 * A `"use server"` file may export ONLY async functions, so the result type is
 * the house `T2Result` from `../_lib/t2-rules` and the helper below is not
 * exported.
 *
 * ## Why this is a server action and not arithmetic in the composer
 *
 * The answer depends on the commission ladder, and the ladder is rows in
 * `CommissionRule`. Shipping those rows to the browser would publish every
 * city's and every tutor's rate to every tutor, and `Money` is a
 * `Prisma.Decimal` — the browser is not where this repo does money.
 *
 * ## Why the context is built here and not taken from the form
 *
 * `resolveCommission` picks a rule off the context, so a single field that
 * differs from the one the payout run uses is a different rate on the same
 * money — and the surface that disagrees with the statement is the tutor's.
 * Every field below is the field `admin/_lib/payout-actions.ts` passes for a
 * tuition `Payment`, which is what this proposal's rate becomes if the family
 * accepts it. The tutor id comes from the session, never from the client: a
 * quote keyed on a tutor id typed into a request would price somebody else's
 * rule.
 *
 * Stated ceiling: a flat-fee rule is charged once per payment, and this quotes
 * it against ONE hour. A tutor paid for ten hours in one payment therefore
 * keeps a little more per hour than the sentence promises. Under-promising is
 * the safe direction, and no rule in the system carries a flat fee today.
 */

import { loadRules } from "@/app/admin/_lib/commission-admin";
import { prisma } from "@/lib/db";
import type { CommissionRuleInput } from "@/lib/money/commission";
import { MoneyError } from "@/lib/money/decimal";
import { commissionDisplayFor } from "@/lib/tutor/commission-display";

import { missingSchema, type T2Result } from "../_lib/t2-rules";
import { tutorContext } from "../_lib/t2-data";

/**
 * The city rung of the ladder, resolved the way the money does it.
 *
 * `priority` descending then slug ascending — identical to
 * `payout-actions.ts`'s own read and to `t4-data.ts`'s `cityFor`. The
 * tie-break is the whole point: a rate that depends on which location row
 * Postgres happened to return first is a rate the quote and the statement can
 * disagree about, and neither of them is wrong.
 *
 * ponytail: a third copy of a four-line query, because the two that exist are
 * both module-private and this file may not edit either. Export one of them
 * and delete this the next time that file is open.
 */
async function cityFor(tutorId: string): Promise<string | null> {
  const row = await prisma.tutorLocation.findFirst({
    where: { tutorId, isActive: true },
    orderBy: [{ priority: "desc" }, { citySlug: "asc" }],
    select: { citySlug: true },
  });
  return row?.citySlug ?? null;
}

/**
 * Price a rate the tutor has not sent yet.
 *
 * `classDate` is one of the `datetime-local` values from the composer — the
 * earliest time on offer — and it is read as the date the earning happens,
 * which is what decides which rule is in force. Quoting on today's rules
 * instead would promise this week's cut for a class after a rate change. Empty
 * means no slot has been picked yet, and then today is the honest guess.
 *
 * Nothing throws: a thrown server action reaches the browser as an opaque
 * digest, and this one runs while the tutor is mid-keystroke.
 */
export async function quoteRateAction(rate: string, classDate: string): Promise<T2Result> {
  const ctx = await tutorContext();
  if (!ctx) return { ok: false, error: "Sign in as a tutor to see what you keep." };

  const amount = rate.trim();
  if (!amount) return { ok: false, error: "Type your rate to see what you keep after commission." };

  // Parsed with the same bare `new Date(value)` `sendProposalAction` uses on
  // the same string, so the quote is priced on the instant that gets stored
  // rather than on a second reading of it. A value that is not a date at all
  // is refused rather than quietly falling back to today: this is a trust
  // boundary, and silently pricing the wrong day is worse than no quote.
  const picked = classDate.trim();
  const on = picked ? new Date(picked) : new Date();
  if (!Number.isFinite(on.getTime())) {
    return { ok: false, error: "That class time is not a real date, so the rate cannot be priced yet." };
  }

  let rules: CommissionRuleInput[] = [];
  let citySlug: string | null = null;
  try {
    [rules, citySlug] = await Promise.all([loadRules({ enabledOnly: true }), cityFor(ctx.tutorId)]);
  } catch (error) {
    // A table or column that is not there yet leaves the ladder at its
    // documented house default, which is exactly the answer the payout run
    // gets from the same empty list (`admin/_lib/payments.ts`). So the quote
    // still stands. Any OTHER read failure must not be answered with an
    // invented rate — by code, never by message text.
    if (!missingSchema(error)) {
      return { ok: false, error: "We could not read the commission rules just now. Your rate is still fine to send." };
    }
  }

  try {
    const display = commissionDisplayFor(amount, rules, {
      tutorId: ctx.tutorId,
      citySlug,
      // Null, as `payout-actions.ts` passes for a tuition payment: a
      // subject-scoped rule never prices tuition, so quoting against the
      // request's subject would promise a cut no statement applies.
      subject: null,
      appliesTo: "tuition",
      on,
    });
    // INR, because `sendProposalAction` writes the proposal with `'INR'`: the
    // quote has to be in the currency the row is stored in.
    return { ok: true, message: display.explanation };
  } catch (error) {
    // `toMoney` refuses anything that is not a finite amount, and most of what
    // a half-typed rate looks like is not. This is the ordinary path, not a
    // fault, so it reads as instructions rather than as an error.
    if (error instanceof MoneyError) {
      return { ok: false, error: "Type the rate as a number, like 1500, to see what you keep." };
    }
    return { ok: false, error: "That rate could not be priced. Your rate is still fine to send." };
  }
}
