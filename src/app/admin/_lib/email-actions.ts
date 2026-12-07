"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import { sendMailRaw } from "@/lib/mail";
import { EMAIL_KILL_SWITCH_KEY } from "@/lib/notifications/types";

import { AccessDeniedError, isMissingTableError, requireCapability, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { looksLikeAddress, normaliseAddress, stripHtml } from "./email-centre";

/**
 * Resending a message, and managing the suppression list.
 *
 * Three rules govern this file.
 *
 * The first: **a resend is a new row, never a mutated one.** The log's whole
 * value is that it says what happened and when; overwriting the original
 * record's status would erase the bounce that caused somebody to ask for a
 * resend in the first place.
 *
 * The second: **the suppression list is not advice.** SES counts a send to a
 * known-bad address against this account's reputation, and reputation is what
 * put this project in the sandbox once already. So a resend to a suppressed
 * address is refused here rather than left to the operator's judgement, and
 * releasing a suppression takes a typed reason that lands on the audit row.
 *
 * The third, shared with `rule-actions.ts`: **nothing throws.** A thrown server
 * action reaches the browser as an opaque digest, so the person who just
 * pressed resend would not know whether an email went out.
 */

export type EmailActionResult = { ok: true; message: string } | { ok: false; error: string };

const PATH = "/admin/email-log";

/** The capability for this surface. */
const CAPABILITY = "integrations.manage" as const;

const MIGRATION_PENDING =
  "The email centre is not set up on this environment yet — the Phase 7 migration has not been run.";

function describe(caught: unknown): string {
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to change email delivery.";
  }
  if (caught instanceof AuditRequiredError) return caught.message;
  if (isMissingTableError(caught)) return MIGRATION_PENDING;
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/** Is non-transactional email halted? Unreadable or unrecognised reads as off. */
async function killSwitchOn(): Promise<boolean> {
  try {
    const row = await prisma.siteSetting.findUnique({
      where: { key: EMAIL_KILL_SWITCH_KEY },
      select: { value: true },
    });
    const value = row?.value;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    return (value as Record<string, unknown>).on === true;
  } catch {
    // Same judgement as `automationKilled`: reporting a halt nobody ordered is
    // worse than not reporting one, and this read cannot be the thing that
    // blocks a resend during a database blip.
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* Resend                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Send one logged message again.
 *
 * Four refusals before anything is sent, each for a stated reason:
 *
 *   - **in-app messages** have no address to resend to.
 *   - **dry-run rows** record what a rehearsing rule WOULD have sent. Sending
 *     one would deliver something that was deliberately not delivered, and the
 *     operator pressing the button is looking at a row that says "nobody
 *     received this".
 *   - **a suppressed address** stays suppressed. Release it first, as a
 *     separate, reasoned act.
 *   - **the kill switch** blocks this too. A manual resend during a halt is
 *     exactly the hole that makes a kill switch untrustworthy; the message
 *     names the switch and where to turn it off.
 *
 * The new row is written and audited in one transaction BEFORE the send, then
 * updated with the outcome. A crash between the two leaves a `queued` row,
 * which is a visible loose end rather than a silent send.
 */
export async function resendMessageAction(id: string): Promise<EmailActionResult> {
  try {
    const ctx = await requireCapability(CAPABILITY);
    if (!id) return { ok: false, error: "Which message?" };

    const original = await prisma.outboundMessage.findUnique({
      where: { id },
      select: {
        id: true,
        channel: true,
        templateKey: true,
        toRef: true,
        subject: true,
        body: true,
        status: true,
        ruleId: true,
      },
    });
    if (!original) return { ok: false, error: "That message is no longer in the log." };

    if (original.channel !== "email") {
      return { ok: false, error: "Only an email can be resent — an in-app notice has no address." };
    }
    if (original.status === "dry-run") {
      return {
        ok: false,
        error:
          "This row is a rehearsal: it records what a dry-run rule would have sent, and nobody received it. Take the rule live instead of sending its rehearsal.",
      };
    }

    const address = normaliseAddress(original.toRef);
    if (!looksLikeAddress(address)) {
      return { ok: false, error: `"${original.toRef}" is not an email address, so there is nowhere to resend it.` };
    }
    if (!original.body.trim()) {
      return { ok: false, error: "This row has no body stored, so there is nothing to resend." };
    }

    const suppressed = await prisma.emailSuppression.findFirst({
      where: { address, releasedAt: null },
      select: { reason: true },
    });
    if (suppressed) {
      return {
        ok: false,
        error: `${address} is suppressed (${suppressed.reason}). Release it below first — that is a decision worth recording on its own.`,
      };
    }

    if (await killSwitchOn()) {
      return {
        ok: false,
        error:
          "Email is halted by the kill switch. Turn it off in System → Notifications if this send is worth restarting delivery for.",
      };
    }

    const subject = original.subject?.trim() || "A message from IB Gram";
    const html = original.body;
    const text = stripHtml(original.body) || subject;

    const created = await mutateAs(ctx, {
      action: "email.resend",
      entityType: "OutboundMessage",
      entityId: original.id,
      metadata: {
        to: address,
        templateKey: original.templateKey,
        originalStatus: original.status,
        originalId: original.id,
      },
      run: (tx) =>
        tx.outboundMessage.create({
          data: {
            channel: "email",
            templateKey: original.templateKey,
            toRef: address,
            subject,
            body: original.body,
            status: "queued",
            ruleId: original.ruleId,
          },
          select: { id: true },
        }),
    });

    // Outside the transaction, on purpose: an SMTP round trip can take seconds
    // and the pool has a hundred connections for the whole site.
    // Raw on purpose: this surface already refuses a suppressed address and
    // already refuses while the kill switch is on (both above), and it writes
    // its own `OutboundMessage` row, so the guard would only duplicate the row.
    const sent = await sendMailRaw({ to: address, subject, html, text });

    await prisma.outboundMessage.update({
      where: { id: created.id },
      data: sent
        ? { status: "sent", sentAt: new Date() }
        : { status: "failed", error: "sendMailRaw returned false — check SMTP credentials and the server log" },
    });

    revalidatePath(PATH);
    return sent
      ? { ok: true, message: `Resent to ${address}. It is in the log as a new row.` }
      : {
          ok: false,
          error: `The send failed and is logged as failed. SMTP is either not configured on this environment or rejected the message.`,
        };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Suppression                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Add an address by hand.
 *
 * Reason is fixed to "manual" — the four reasons are a provenance, not a free
 * field, and "manual" is the only honest one for a row a person typed. A bounce
 * or a complaint is written by the SES notification handler, and letting this
 * form claim one would make the list unable to answer "did they complain, or
 * did we decide?".
 *
 * An address that is already suppressed and released is re-suppressed by
 * clearing `releasedAt` rather than by a second row: the column is unique, and
 * the history of the release stays readable on the audit trail.
 */
export async function addSuppressionAction(
  address: string,
  detail: string,
): Promise<EmailActionResult> {
  try {
    const ctx = await requireCapability(CAPABILITY);

    const clean = normaliseAddress(address ?? "");
    if (!clean) return { ok: false, error: "Which address?" };
    if (!looksLikeAddress(clean)) {
      return { ok: false, error: `"${address}" does not look like an email address.` };
    }

    const note = (detail ?? "").trim().slice(0, 300);
    const existing = await prisma.emailSuppression.findUnique({
      where: { address: clean },
      select: { id: true, reason: true, releasedAt: true },
    });
    if (existing && existing.releasedAt === null) {
      return { ok: true, message: `${clean} is already suppressed (${existing.reason}).` };
    }

    await mutateAs(ctx, {
      action: "email.suppress",
      entityType: "EmailSuppression",
      entityId: existing?.id,
      before: existing ?? undefined,
      metadata: { address: clean, detail: note || null, resuppressed: Boolean(existing) },
      run: (tx) =>
        tx.emailSuppression.upsert({
          where: { address: clean },
          update: { reason: "manual", detail: note || null, releasedAt: null, releasedById: null },
          create: { address: clean, reason: "manual", detail: note || null },
          select: { id: true },
        }),
    });

    revalidatePath(PATH);
    return { ok: true, message: `${clean} will not be emailed again until somebody releases it.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Lift a suppression.
 *
 * Consequential in a way that is easy to miss, so it takes a typed reason: the
 * list exists because a hard bounce or a complaint already happened, and
 * releasing one puts this account's sending reputation back in front of that
 * address. The row is kept and stamped rather than deleted, so a release is
 * visible on the list itself and not only in the audit trail.
 */
export async function releaseSuppressionAction(id: string, reason: string): Promise<EmailActionResult> {
  try {
    if (!id) return { ok: false, error: "Which address?" };
    const ctx = await requireConfirmed(CAPABILITY, reason ?? "");
    const trimmed = reason.trim();

    const existing = await prisma.emailSuppression.findUnique({
      where: { id },
      select: { id: true, address: true, reason: true, releasedAt: true },
    });
    if (!existing) return { ok: false, error: "That suppression no longer exists." };
    if (existing.releasedAt !== null) {
      return { ok: true, message: `${existing.address} was already released.` };
    }

    await mutateAs(ctx, {
      action: "email.suppression_released",
      entityType: "EmailSuppression",
      entityId: id,
      before: existing,
      reason: trimmed,
      metadata: { address: existing.address, suppressedBecause: existing.reason },
      run: (tx) =>
        tx.emailSuppression.update({
          where: { id },
          data: {
            releasedAt: new Date(),
            // `releasedById` has no foreign key, but the cutover owner's
            // `env:` id is not a user id either — storing the staff id keeps
            // the column meaningful for the accounts that have one.
            releasedById: ctx.staffId.startsWith("env:") ? null : ctx.staffId,
          },
          select: { id: true },
        }),
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message: `${existing.address} can be emailed again. It was suppressed because of a ${existing.reason}, so watch for a second bounce.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
