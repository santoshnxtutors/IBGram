"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";

import { AccessDeniedError, isMissingTableError, requireConfirmed } from "../_lib/access";
import { AuditRequiredError, mutateAs } from "../_lib/audit";
import { inTerritory } from "../_lib/record-scope";

/**
 * Granting, extending and revoking Teacher Pro by hand.
 *
 * Two actions, not three. "Extend" is not a separate write: a grant with a
 * later end date IS the extension, and the one guard below — a new end date may
 * never be EARLIER than the one already on the row — is what makes that safe.
 * Two near-identical actions would have meant maintaining that guard twice, and
 * the second copy is where it gets forgotten.
 *
 * ## Why a paid term is extended rather than overwritten
 *
 * The obvious implementation sets `source = "granted"` on whatever row it
 * finds. On a tutor who actually pays us that erases the only record that they
 * do — `source` is what makes "how many tutors pay" one query rather than an
 * inference — and strands `externalRef`, so the next gateway webhook has no row
 * to find. So a live paid term is extended in place, `source` untouched, which
 * is the same decision `extendByEarnedMonth` makes in the contract for the same
 * reason: a tutor who earned or was given a month gets it ADDED to what they
 * bought, never swapped for it.
 *
 * ## Why every path needs a sentence
 *
 * `requireConfirmed` holds an 8-character floor and `mutate()` writes the
 * reason verbatim onto the audit row. A comped plan with no stated reason is
 * indistinguishable from a bug in the billing code, and the person who has to
 * tell those two apart is reading this in six months with no other context.
 *
 * There is no OTP step anywhere in this product — it was cut from scope. The
 * typed reason plus an explicit confirm IS the step-up, exactly as it is for a
 * refund on /admin/approvals.
 */

/**
 * Not exported: a `"use server"` module may export async functions and nothing
 * else. `SubscriptionsDesk` declares the identical shape and the two match
 * structurally.
 */
type Result = { ok: true; message: string } | { ok: false; error: string };

const PATH = "/admin/subscriptions";

/**
 * Next signals control flow by throwing an Error carrying a `digest`, and
 * `requireCapability` calls `notFound()`. Read here so a capability refusal
 * becomes a sentence in the dialog instead of `NEXT_HTTP_ERROR_FALLBACK;404`;
 * any other digest is a `redirect()` and has to keep travelling.
 */
function describe(caught: unknown): string {
  const digest =
    typeof caught === "object" && caught !== null && typeof (caught as { digest?: unknown }).digest === "string"
      ? (caught as { digest: string }).digest
      : null;
  if (digest) {
    if (!digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) throw caught;
    return "You do not have access to change tutor plans.";
  }
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to change tutor plans.";
  }
  if (isMissingTableError(caught)) {
    return "The subscription table is not on this environment yet — the teacher/005 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/** A `YYYY-MM-DD` from `<input type="date">`, as the last instant of that day. */
function endOfDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  // The whole of the chosen day belongs to the tutor: "ends 30 November" that
  // expired at midnight on the 30th would be short by a day, every time.
  const parsed = new Date(`${value}T23:59:59.999Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** What we select of the current row — exactly what the guards below read. */
const ROW = {
  id: true,
  plan: true,
  status: true,
  source: true,
  currentPeriodEnd: true,
  grantNote: true,
  externalRef: true,
} as const;

/**
 * Give a tutor Teacher Pro, or push the end of what they already have further
 * out. One write either way.
 *
 * `endsOn` is optional and blank means "does not expire" — an open-ended
 * operations grant, which the schema allows as a null `currentPeriodEnd`. It is
 * NOT optional on a live paid term, where blank would wipe the date the tutor
 * paid up to.
 */
export async function grantProAction(form: FormData): Promise<Result> {
  try {
    const tutorId = String(form.get("tutorId") ?? "").trim();
    const reason = String(form.get("reason") ?? "");
    const endsOnRaw = String(form.get("endsOn") ?? "").trim();
    if (!tutorId) return { ok: false, error: "Which tutor?" };

    let endsOn: Date | null = null;
    if (endsOnRaw) {
      endsOn = endOfDay(endsOnRaw);
      if (!endsOn) return { ok: false, error: "That end date is not a real date. Use the date picker." };
    }

    // The capability and the reason, before anything is read or written.
    const ctx = await requireConfirmed("tutors.plan", reason);

    const now = new Date();
    if (endsOn && endsOn.getTime() <= now.getTime()) {
      return {
        ok: false,
        error: "That date has already passed, so the grant would give them nothing. Pick a later date, or use Revoke.",
      };
    }

    const tutor = await prisma.tutor.findUnique({
      where: { id: tutorId },
      select: { id: true, displayName: true, deletedAt: true },
    });
    if (!tutor || tutor.deletedAt || !(await inTerritory(ctx, "tutor", tutorId))) {
      return { ok: false, error: "That tutor no longer exists." };
    }

    const existing = await prisma.tutorSubscription.findUnique({
      where: { tutorId },
      select: ROW,
    });

    /**
     * A new end date may never be earlier than the one on the row.
     *
     * Silently shortening is the one mistake here that cannot be noticed: the
     * tutor keeps Pro, nobody is told anything, and the plan simply stops
     * working weeks before it was meant to. Correcting a date that was typed
     * wrong goes Revoke then grant again — two audit rows, which is the right
     * trail for "we changed our mind about what we promised".
     */
    const currentEnd = existing?.currentPeriodEnd ?? null;
    if (currentEnd && endsOn && endsOn.getTime() <= currentEnd.getTime()) {
      return {
        ok: false,
        error:
          `Their plan already runs to ${dayOf(currentEnd)}, so that date would shorten it. ` +
          "Pick a later date, or revoke it and grant again if the current date is wrong.",
      };
    }

    // A live paid term: extend it, never overwrite it. See the module note.
    const extendingPaid =
      existing !== null && existing.source === "paid" && existing.plan === "pro" && existing.status !== "expired";

    if (extendingPaid && !endsOn) {
      return {
        ok: false,
        error:
          "This tutor is on a paid term, so an end date is required — leaving it blank would wipe the date they paid up to. " +
          "Pick the new end date you want their term to run to.",
      };
    }

    const data = extendingPaid
      ? {
          // `source`, `interval`, `priceAmount` and `externalRef` are left
          // exactly as they are: they describe a sale, and this is not one.
          status: "active",
          currentPeriodEnd: endsOn,
          cancelAtPeriodEnd: false,
          cancelledAt: null,
          cancelReason: null,
          grantedById: ctx.staffId,
          grantNote: reason.trim(),
        }
      : {
          plan: "pro",
          status: "active",
          source: "granted",
          currentPeriodStart: now,
          currentPeriodEnd: endsOn,
          // A tutor who cancelled and is being comped must not still read as
          // cancelled on their own plan page.
          cancelAtPeriodEnd: false,
          cancelledAt: null,
          cancelReason: null,
          grantedById: ctx.staffId,
          grantNote: reason.trim(),
        };

    await mutateAs(ctx, {
      // Recorded against the Tutor, so the grant shows up on their 360° record
      // beside everything else that happened to them.
      action: extendingPaid ? "tutor.plan.extend" : "tutor.plan.grant",
      entityType: "Tutor",
      entityId: tutorId,
      reason,
      before: existing
        ? {
            plan: existing.plan,
            status: existing.status,
            source: existing.source,
            currentPeriodEnd: existing.currentPeriodEnd,
            grantNote: existing.grantNote,
          }
        : { plan: "free", status: null, source: null, currentPeriodEnd: null, grantNote: null },
      after: {
        plan: extendingPaid ? existing!.plan : "pro",
        status: "active",
        source: extendingPaid ? existing!.source : "granted",
        currentPeriodEnd: endsOn,
        grantNote: reason.trim(),
      },
      metadata: { tutorName: tutor.displayName, endsOn: endsOn ? endsOn.toISOString() : null },
      run: (tx) =>
        tx.tutorSubscription.upsert({
          where: { tutorId },
          create: {
            tutorId,
            plan: "pro",
            status: "active",
            source: "granted",
            currentPeriodStart: now,
            currentPeriodEnd: endsOn,
            grantedById: ctx.staffId,
            grantNote: reason.trim(),
          },
          update: data,
          select: { id: true },
        }),
    });

    revalidatePath(PATH);

    const until = endsOn ? `until ${dayOf(endsOn)}` : "with no end date";
    return {
      ok: true,
      message: extendingPaid
        ? `${tutor.displayName}'s paid term now runs to ${dayOf(endsOn!)}. Their plan still reads as paid, which is what it is.`
        : `${tutor.displayName} has Teacher Pro ${until}. Your reason is on their record and in the audit trail.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Take Teacher Pro away now.
 *
 * Immediate rather than at the end of the period: this is operations undoing
 * something operations did, not a tutor cancelling. A tutor who cancels keeps
 * what they paid for — that is `cancelAtPeriodEnd`, which the tutor's own plan
 * page sets, and it is a different action with a different meaning.
 *
 * `source` is deliberately left alone. It records how they came to have the
 * plan, which stays true after it ends, and overwriting it would lose the one
 * fact that tells a comped plan from a sale.
 */
export async function revokeProAction(form: FormData): Promise<Result> {
  try {
    const tutorId = String(form.get("tutorId") ?? "").trim();
    const reason = String(form.get("reason") ?? "");
    if (!tutorId) return { ok: false, error: "Which tutor?" };

    const ctx = await requireConfirmed("tutors.plan", reason);
    if (!(await inTerritory(ctx, "tutor", tutorId))) return { ok: false, error: "That tutor no longer exists." };

    const existing = await prisma.tutorSubscription.findUnique({
      where: { tutorId },
      select: { ...ROW, tutor: { select: { displayName: true } } },
    });
    if (!existing) {
      return { ok: false, error: "That tutor has no subscription row, so there is nothing to revoke." };
    }
    if (existing.plan === "free" && existing.status === "expired") {
      return { ok: true, message: "Already revoked — nothing changed." };
    }

    const now = new Date();
    await mutateAs(ctx, {
      action: "tutor.plan.revoke",
      entityType: "Tutor",
      entityId: tutorId,
      reason,
      before: { plan: existing.plan, status: existing.status, currentPeriodEnd: existing.currentPeriodEnd },
      after: { plan: "free", status: "expired", currentPeriodEnd: now },
      metadata: {
        source: existing.source,
        // Worth keeping: revoking a plan the gateway is still billing for is a
        // support call waiting to happen, and this is the only trace of it.
        hadGatewayRef: Boolean(existing.externalRef),
      },
      run: (tx) =>
        tx.tutorSubscription.update({
          where: { tutorId },
          data: {
            // Both, on purpose. `entitlementOf` fails closed on either one, and
            // a row that says "free" but "active" reads as a bug to the next
            // person who looks at it.
            plan: "free",
            status: "expired",
            currentPeriodEnd: now,
            cancelAtPeriodEnd: false,
            cancelledAt: now,
            cancelReason: reason.trim(),
          },
          select: { id: true },
        }),
    });

    revalidatePath(PATH);

    const warning = existing.externalRef
      ? " Their card is still on file at the gateway — cancel the gateway subscription too, or they will be charged again."
      : "";
    return {
      ok: true,
      message: `${existing.tutor.displayName} is back on the free plan. This refunds nothing.${warning}`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
