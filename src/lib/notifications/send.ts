import "server-only";

import { prisma } from "@/lib/db";
import { sendMailWithId } from "@/lib/mail";
import { escalationRecipients, raiseNotification } from "@/lib/notify";

import { EMAIL_KILL_SWITCH_KEY, GUARD_REFUSAL_STATUS, guard, type GuardRefusal } from "./types";

/**
 * The only way this codebase should send an email from now on.
 *
 * `sendMailWithId` still does the sending; this counts, records and refuses. Three
 * properties matter more than anything else in the file:
 *
 *   1. **The row is written before the attempt.** A crash mid-send — SMTP
 *      hanging, the process being recycled — otherwise leaves no trace at all,
 *      and "did we email them?" has no answer at the exact moment somebody is
 *      asking. Writing after the send is the common shape and it is wrong.
 *   2. **A refusal is recorded, never dropped.** A throttled or suppressed
 *      message is the single most useful row in the table when somebody
 *      reports not receiving an email: it says we tried, and why we stopped.
 *   3. **Nothing throws.** `sendMailWithId`'s existing contract is that a mail
 *      failure never rolls back the action that triggered it, because a signup
 *      that fails because the welcome email bounced is a worse bug than a
 *      missing welcome email. That contract is preserved here: every path
 *      returns a result.
 */

/* -------------------------------------------------------------------------- */
/* Shapes                                                                     */
/* -------------------------------------------------------------------------- */

export type GuardedEmailInput = {
  /** Matches `EventLog.type`. Decides whether the ceilings apply at all. */
  eventType: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  templateKey?: string | null;
  ruleId?: string | null;
  /**
   * The rule's `throttleMinutes`.
   *
   * Not in the plan's sketch of this signature, and passed in rather than
   * looked up for the same reason the counts are: the caller already has the
   * rule in hand, so looking it up again would be a query per recipient to
   * re-read a number we were just given. Defaults to 0 — no throttle.
   */
  throttleMinutes?: number;
};

export type GuardedSendResult =
  | { ok: true; messageId: string; status: "sent" }
  | {
      ok: false;
      /** Null only when even the `OutboundMessage` row could not be written. */
      messageId: string | null;
      /** The `OutboundMessage.status` this ended up with. */
      status: string;
      /** Null when the guard allowed it and the transport failed instead. */
      refusal: GuardRefusal | null;
      detail: string;
    };

/**
 * The statuses that mean "this message reached the provider".
 *
 * What the ceilings count. A bounce and a complaint count — SES charged this
 * account's reputation for both — while `throttled`, `suppressed`, `dry-run`
 * and `failed` do not, because nothing left the building. It also means the
 * `queued` row this function just wrote cannot count itself.
 */
export const SENT_STATUSES = ["sent", "bounced", "complained"] as const;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function describe(caught: unknown): string {
  return caught instanceof Error ? caught.message : "The send failed for an unknown reason.";
}

/* -------------------------------------------------------------------------- */
/* What the guard needs                                                      */
/* -------------------------------------------------------------------------- */

type Counts = {
  killSwitchOn: boolean;
  suppressed: boolean;
  sentToThisAddressLastHour: number;
  sentToThisAddressLastDay: number;
  sentGloballyLastHour: number;
  minutesSinceRuleLastSent: number | null;
};

/**
 * Is the kill switch on?
 *
 * Accepts `{ on: true }` (what the admin toggle writes, matching the
 * automation switch) and a bare `true`. Anything else reads as off, for the
 * reason `automationKilled` gives: a value this code did not write means
 * somebody edited the row by hand, and guessing their intent is how a typo in
 * psql halts transactional email.
 */
function killSwitchFromSetting(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return (value as Record<string, unknown>).on === true;
}

async function gatherCounts(address: string, ruleId: string | null): Promise<Counts> {
  const now = Date.now();
  const hourAgo = new Date(now - HOUR_MS);
  const dayAgo = new Date(now - DAY_MS);
  const status = { in: [...SENT_STATUSES] };

  const [hour, day, global, suppression, lastRuleSend, killRow] = await Promise.all([
    prisma.outboundMessage.count({
      where: { channel: "email", toRef: address, status, createdAt: { gte: hourAgo } },
    }),
    prisma.outboundMessage.count({
      where: { channel: "email", toRef: address, status, createdAt: { gte: dayAgo } },
    }),
    prisma.outboundMessage.count({ where: { channel: "email", status, createdAt: { gte: hourAgo } } }),
    prisma.emailSuppression.findFirst({ where: { address, releasedAt: null }, select: { id: true } }),
    ruleId
      ? prisma.outboundMessage.findFirst({
          where: { ruleId, channel: "email", toRef: address, status },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        })
      : Promise.resolve(null),
    prisma.siteSetting.findUnique({ where: { key: EMAIL_KILL_SWITCH_KEY }, select: { value: true } }),
  ]);

  return {
    killSwitchOn: killSwitchFromSetting(killRow?.value),
    suppressed: Boolean(suppression),
    sentToThisAddressLastHour: hour,
    sentToThisAddressLastDay: day,
    sentGloballyLastHour: global,
    minutesSinceRuleLastSent: lastRuleSend
      ? Math.floor((now - lastRuleSend.createdAt.getTime()) / 60_000)
      : null,
  };
}

/* -------------------------------------------------------------------------- */
/* The global cap alarm                                                       */
/* -------------------------------------------------------------------------- */

/** The hour the cap was crossed in, as the natural key of the alarm. */
const hourBucket = (): string => new Date().toISOString().slice(0, 13);

/**
 * Crossing the global cap raises an urgent staff notification.
 *
 * Because it almost never means "business is booming". It means something is
 * looping — a webhook retrying, a sweep re-firing the same rule — and the
 * useful response is for a human to look, not for the mail to vanish. The
 * guard queues rather than drops for the same reason.
 *
 * Keyed by the hour, so a loop sending ten thousand messages raises one notice
 * per hour rather than ten thousand: `raiseNotification` de-duplicates on
 * kind + subject, and a mailbomb in the staff inbox would be the same bug
 * wearing a different hat.
 */
async function raiseGlobalCapAlarm(detail: string): Promise<void> {
  try {
    const recipients = await escalationRecipients(null);
    const result = await raiseNotification(
      {
        kind: "email.global_cap",
        title: "The hourly email cap was reached",
        body: `${detail} Crossing the cap usually means something is looping — check the outbound log before raising it.`,
        href: "/admin/system/notifications",
        priority: "urgent",
        subjectType: "OutboundMessage",
        subjectId: hourBucket(),
      },
      recipients,
    );
    if (result.error) console.error(`[notifications] global cap alarm: ${result.error}`);
  } catch (caught) {
    console.error("[notifications] could not raise the global cap alarm:", caught);
  }
}

/* -------------------------------------------------------------------------- */
/* The send                                                                   */
/* -------------------------------------------------------------------------- */

async function stamp(id: string, data: Record<string, unknown>): Promise<void> {
  try {
    await prisma.outboundMessage.update({ where: { id }, data });
  } catch (caught) {
    // The send already happened or already did not. Losing the stamp is bad,
    // but throwing here would turn it into the caller's problem.
    console.error(`[notifications] could not stamp outbound message ${id}:`, caught);
  }
}

/**
 * Send one email, through the volume guard.
 *
 * The address is lower-cased before it is counted, compared against the
 * suppression list, or stored, because "A@b.com" and "a@b.com" are one inbox
 * and a ceiling that can be side-stepped by changing the case is not a
 * ceiling.
 */
export async function sendGuardedEmail(input: GuardedEmailInput): Promise<GuardedSendResult> {
  const address = input.to.trim().toLowerCase();
  let messageId: string | null = null;

  try {
    // First, and before anything can fail: the trace.
    const row = await prisma.outboundMessage.create({
      data: {
        channel: "email",
        templateKey: input.templateKey ?? null,
        toRef: address,
        subject: input.subject,
        body: input.text,
        status: "queued",
        ruleId: input.ruleId ?? null,
      },
      select: { id: true },
    });
    messageId = row.id;

    const counts = await gatherCounts(address, input.ruleId ?? null);
    const decision = guard({
      eventType: input.eventType,
      address,
      ruleThrottleMinutes: input.throttleMinutes ?? 0,
      ...counts,
    });

    if (!decision.allow) {
      const status = GUARD_REFUSAL_STATUS[decision.reason];
      await stamp(messageId, { status, error: decision.detail });
      if (decision.reason === "global-hourly") await raiseGlobalCapAlarm(decision.detail);
      return { ok: false, messageId, status, refusal: decision.reason, detail: decision.detail };
    }

    const delivered = await sendMailWithId({
      to: address,
      subject: input.subject,
      html: input.html,
      text: input.text,
    });

    if (!delivered.ok) {
      const detail = "The mail transport refused the message or is not configured.";
      await stamp(messageId, { status: "failed", error: detail });
      return { ok: false, messageId, status: "failed", refusal: null, detail };
    }

    /**
     * Record the provider's id alongside the send.
     *
     * This is what a bounce matches on. SES's notification carries the id of
     * the message that bounced, and `/api/webhooks/ses` uses it to stamp the
     * exact row. Without it the webhook can only match on the recipient's
     * address, which is ambiguous as soon as anybody has been emailed twice —
     * it has to guess at the newest `sent` row and can stamp a later message
     * that was in fact delivered.
     */
    await stamp(messageId, {
      status: "sent",
      sentAt: new Date(),
      ...(delivered.messageId ? { providerId: delivered.messageId } : {}),
    });
    return { ok: true, messageId, status: "sent" };
  } catch (caught) {
    const detail = describe(caught);
    console.error(`[notifications] could not send "${input.subject}" to ${address}:`, caught);
    if (messageId) await stamp(messageId, { status: "failed", error: detail });
    return { ok: false, messageId, status: "failed", refusal: null, detail };
  }
}
