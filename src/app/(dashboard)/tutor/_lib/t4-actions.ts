"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { formatMoney, toMoney } from "@/lib/money/decimal";

import { currentTutor, isMissingSchema, sessionIdFromTxn } from "./t4-data";

/**
 * The two things a tutor writes from the T4 surfaces: a dispute on a ledger
 * row, and their payout preferences.
 *
 * `"use server"` means this file may export async functions and NOTHING else —
 * no constant, no type, no schema. The zod schemas below are module locals for
 * exactly that reason, and the result type lives in `t4-data.ts` where a
 * client component can `import type` it.
 *
 * Nothing throws. A thrown server action reaches the browser as an opaque
 * digest, and "did my dispute about my pay actually send?" is not a question a
 * tutor should have to answer by reloading the page.
 *
 * Every tutor id comes from the SESSION. Nothing here takes an id from a form
 * field and trusts it: the row id is checked against the signed-in tutor's own
 * rows before a thread is opened about it.
 */

/**
 * Every rule carries its own message.
 *
 * The bundled zod renders "Invalid input" for any rule without one, which
 * tells somebody querying their pay nothing at all about what to change.
 */
const disputeSchema = z.object({
  rowId: z
    .string({ message: "Which line are you querying?" })
    .trim()
    .min(1, "Which line are you querying?")
    .max(200, "That line reference is too long to be one of ours."),
  summary: z
    .string({ message: "Say what looks wrong." })
    .trim()
    .min(1, "Say what looks wrong.")
    .max(300, "Keep the summary under 300 characters — the detail goes in the thread."),
  detail: z
    .string({ message: "Add a little detail." })
    .trim()
    .min(15, "Write at least 15 characters. Finance needs to know what you expected to see.")
    .max(4000, "Keep this under 4,000 characters."),
});

const preferencesSchema = z.object({
  method: z.enum(["bank", "upi"], { message: "Pick bank transfer or UPI." }),
  minimum: z
    .string({ message: "A minimum must be a number." })
    .trim()
    .max(14, "That minimum is larger than any payout we make.")
    // Checked as TEXT, then handed to `toMoney`. `parseFloat` here would be a
    // float in the money path, which is the one thing this lane does not do.
    .refine((value) => value === "" || /^\d+(\.\d{1,2})?$/.test(value), "Write the minimum as a number, like 2000 or 2000.50."),
  upiId: z
    .string({ message: "UPI id must be text." })
    .trim()
    .max(80, "Keep the UPI id under 80 characters.")
    .refine((value) => value === "" || /^[\w.\-]{2,64}@[A-Za-z]{2,32}$/.test(value), "A UPI id looks like name@bank."),
});

function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}

function describe(caught: unknown): string {
  if (isMissingSchema(caught)) {
    return "This is not switched on yet — the database migration for it has not run. Nothing you typed was lost.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong. Nothing was sent.";
}

/**
 * Which record a ledger row id names, checked against this tutor's own rows.
 *
 * A row id is either a `Payment.id` (a tuition payment) or a ledger group id
 * of the form `sess_<sessionId>_d_<epoch>` (a package session delivery). Both
 * are looked up WITH the tutor id in the where clause, so an id copied from
 * somebody else's page resolves to nothing and the dispute is refused — the
 * row is not merely hidden, it does not exist for this caller.
 */
async function resolveRow(
  tutorId: string,
  rowId: string,
): Promise<{ contextType: string; contextId: string } | null> {
  const sessionId = sessionIdFromTxn(rowId);
  if (sessionId) {
    const session = await prisma.teachingSession.findFirst({
      where: { id: sessionId, tutorId },
      select: { id: true },
    });
    return session ? { contextType: "TeachingSession", contextId: session.id } : null;
  }

  const payment = await prisma.payment.findFirst({
    where: { id: rowId, tutorId, status: "paid" },
    select: { id: true },
  });
  if (payment) return { contextType: "Payment", contextId: payment.id };

  const payout = await prisma.payout.findFirst({
    where: { id: rowId, tutorId, status: { in: ["approved", "paid"] } },
    select: { id: true },
  });
  return payout ? { contextType: "Payout", contextId: payout.id } : null;
}

/**
 * Raise a query on one line of your own pay.
 *
 * Opens a `kind: "support"` thread on the Phase 7 stack — the same tables,
 * the same `Message` rows and the same `/tutor/messages` surface the tutor
 * already reads. There is no second messaging path here and there must not be:
 * a dispute that lands in its own inbox is a dispute nobody answers.
 *
 * The row is ATTACHED twice over, because each half fails differently:
 *
 *   - `contextType` / `contextId` point at the real record, so finance can
 *     open the session or the payment the thread is about;
 *   - the first message quotes the row's own figures as they were on screen,
 *     so the thread still says what was disputed if the record is later
 *     corrected — which is precisely the case somebody will need to read.
 *
 * One open dispute per row. A second attempt returns the first thread rather
 * than opening another: two threads about one line is how a tutor gets two
 * different answers.
 */
export async function raiseDisputeAction(_previous: unknown, formData: FormData) {
  const tutor = await currentTutor();
  if (!tutor) return { ok: false as const, error: "Sign in as a tutor to raise a query." };

  const parsed = disputeSchema.safeParse({
    rowId: formData.get("rowId"),
    summary: formData.get("summary"),
    detail: formData.get("detail"),
  });
  if (!parsed.success) return { ok: false as const, error: firstIssue(parsed.error) };

  // Quoted facts, straight from the hidden fields the row rendered. Text, not
  // arithmetic: nothing here is parsed back into a number.
  const quoted = ["earnedAt", "student", "subject", "gross", "commission", "net", "rate"]
    .map((field) => [field, String(formData.get(field) ?? "").trim()] as const)
    .filter(([, value]) => value.length > 0 && value.length <= 200);

  try {
    const row = await resolveRow(tutor.tutorId, parsed.data.rowId);
    if (!row) {
      return {
        ok: false as const,
        error: "We could not find that line on your account. Reload the page and try again.",
      };
    }

    const owner = await prisma.tutor.findFirst({
      where: { id: tutor.tutorId },
      select: { userId: true },
    });
    const userId = owner?.userId;
    if (!userId) {
      return { ok: false as const, error: "Your login is not linked to this tutor profile yet." };
    }

    // Scoped to this tutor's own participation, not to the row alone: a
    // student querying the same session must not hand the tutor a thread they
    // are not in.
    const existing = await prisma.thread.findFirst({
      where: {
        kind: "support",
        status: "active",
        contextType: row.contextType,
        contextId: row.contextId,
        participants: { some: { userId, leftAt: null } },
      },
      select: { id: true },
    });
    if (existing) {
      return {
        ok: true as const,
        message: "You already have a query open on this line — it is in your messages.",
        href: `/tutor/messages/?thread=${existing.id}`,
      };
    }

    const now = new Date();
    const body = [
      `Query on my earnings line ${parsed.data.rowId}.`,
      "",
      ...quoted.map(([field, value]) => `${field}: ${value}`),
      "",
      parsed.data.detail,
    ].join("\n");

    /**
     * One transaction. A thread with a participant and no message is the state
     * that produced an empty transcript on the support route before Phase 7
     * relaxed `Message.conversationId`, and it must not be reachable again
     * through a partial failure.
     */
    const thread = await prisma.$transaction(async (tx) => {
      const created = await tx.thread.create({
        data: {
          kind: "support",
          subject: `Earnings query — ${parsed.data.summary}`,
          status: "active",
          lastMessageAt: now,
          contextType: row.contextType,
          contextId: row.contextId,
          participants: { create: { userId, role: "tutor" } },
        },
        select: { id: true },
      });

      await tx.message.create({
        data: {
          threadId: created.id,
          // Null, and allowed to be: a support thread has no conversation
          // behind it. See the note on the model.
          conversationId: null,
          senderId: userId,
          kind: "text",
          body,
          createdAt: now,
        },
      });

      return created;
    });

    /**
     * Messages only. `/tutor/earnings` is deliberately NOT revalidated: nothing
     * on it reads threads, and re-rendering that force-dynamic page under its
     * loading boundary re-mounted this row's form, which threw away the
     * "Sent to finance" result — the tutor saw their query vanish with no
     * answer and sent it again.
     */
    revalidatePath("/tutor/messages");

    return {
      ok: true as const,
      message: "Sent to finance. The thread is in your messages.",
      // Trailing slash: the canonical URL, so the link is not a redirect.
      href: `/tutor/messages/?thread=${thread.id}`,
    };
  } catch (caught) {
    return { ok: false as const, error: describe(caught) };
  }
}

/**
 * Save how you want to be paid.
 *
 * ## Three fields, and what is deliberately not among them
 *
 * The bank account is NOT here. `TutorBankAccount` already holds it — the
 * number under AES-256-GCM, a mask and the IFSC in the clear — and
 * `/tutor/settings` collects it through `saveBankDetails`. A second form for
 * the same account would be a second place to get it wrong, and keeping a
 * plaintext copy of a number that is encrypted elsewhere defeats the
 * encryption entirely. This surface shows the mask and links there.
 *
 * Neither is a payout frequency. The run is monthly on `PAYOUT_DAY_OF_MONTH`
 * and nothing reads a per-tutor cadence, so the control would be a promise
 * with no mechanism behind it.
 *
 * Written with `$executeRaw` rather than through the Prisma client, because
 * these columns arrive in a migration that has NOT been applied: production is
 * the live database and the founder applies it. A missing column surfaces as
 * 42703 and is caught by code.
 */
export async function savePayoutPreferencesAction(_previous: unknown, formData: FormData) {
  const tutor = await currentTutor();
  if (!tutor) return { ok: false as const, error: "Sign in as a tutor to change your payout details." };

  const parsed = preferencesSchema.safeParse({
    method: formData.get("method"),
    minimum: formData.get("minimum") ?? "",
    upiId: formData.get("upiId") ?? "",
  });
  if (!parsed.success) return { ok: false as const, error: firstIssue(parsed.error) };

  const { method, minimum, upiId } = parsed.data;

  if (method === "upi" && upiId === "") {
    return { ok: false as const, error: "Give your UPI id, or pick bank transfer." };
  }

  try {
    // Decimal, never a float: the text passed the digits-only rule above and
    // `toMoney` is the only door into the money code.
    const threshold = minimum === "" ? null : toMoney(minimum).toFixed(2);

    await prisma.$executeRaw`
      UPDATE "Tutor" SET
        "payoutMethod" = ${method},
        "payoutMinimum" = ${threshold}::decimal,
        "payoutUpiId" = ${upiId === "" ? null : upiId}
      WHERE "id" = ${tutor.tutorId}
    `;

    revalidatePath("/tutor/payouts");

    return {
      ok: true as const,
      message:
        threshold === null
          ? "Saved. We will pay whatever is owed each period."
          : `Saved. We will hold a payout until it reaches ${formatMoney(toMoney(threshold), tutor.currency)}.`,
    };
  } catch (caught) {
    return { ok: false as const, error: describe(caught) };
  }
}
