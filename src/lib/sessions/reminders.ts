import "server-only";

import { prisma } from "@/lib/db";
import { emailLayout } from "@/lib/mail";
import { sendGuardedEmail } from "@/lib/notifications/send";
import { effectiveChannels } from "@/lib/notifications/types";
import { notifyUsers } from "@/lib/notify/user";

import { inZone, isValidTimeZone } from "./timezone";

/**
 * One reminder to one person: an in-app notice, then an email if their
 * preference for `eventType` allows it.
 *
 * The in-app row is ALWAYS written, because it is the idempotency stamp:
 * `notifyUsers` dedups on (kind, subjectType, subjectId), and the email only
 * goes when that call actually created the row. So a second sweep over the
 * same class, or two overlapping ticks, sends nothing — and a person who
 * switched the email off still gets the bell notice, which is what "turn off
 * reminder emails" means.
 *
 * Email goes through `sendGuardedEmail`, so the volume ceilings, suppression
 * list and kill switch all apply. These events are not transactional.
 */

const SITE = (process.env.NEXT_PUBLIC_SITE_URL || "https://www.ibgram.com").replace(/\/$/, "");

/** Rules channels when the recipient has no preference row: both. */
const DEFAULT_CHANNELS = ["inapp", "email"] as const;

export type ReminderRecipient = {
  userId: string;
  email: string | null;
  name: string;
  /** IANA zone if we have one for this person; otherwise the time is shown in UTC. */
  zone: string | null;
  /** In-app link for this person's own dashboard. */
  href: string;
};

export type Reminder = {
  /** Notification kind AND the preference key, e.g. `class.reminder`. */
  eventType: string;
  subjectType: string;
  /** Dedup key: the row id plus the window, e.g. `abc@24h`. */
  subjectId: string;
  /** "Your class starts within the hour". */
  heading: string;
  subject: string;
  at: Date;
  joinUrl: string | null;
  priority: "normal" | "urgent";
};

/** The start time in the recipient's zone, or UTC labelled as such. Never an implied IST. */
export function reminderTime(at: Date, zone: string | null | undefined): string {
  if (zone && isValidTimeZone(zone)) return `${inZone(at, zone).label} (${zone})`;
  return `${inZone(at, "UTC").label} UTC`;
}

/** `/studio/x/` becomes a full URL for an email; a full Meet URL passes through. */
export function absoluteLink(link: string | null | undefined): string | null {
  if (!link) return null;
  return link.startsWith("/") ? `${SITE}${link}` : link;
}

export async function sendReminder(
  reminder: Reminder,
  to: ReminderRecipient,
): Promise<{ inapp: number; emailed: boolean }> {
  const when = reminderTime(reminder.at, to.zone);

  const raised = await notifyUsers(
    {
      kind: reminder.eventType,
      title: `${reminder.heading}: ${reminder.subject}`,
      body: when,
      href: to.href,
      priority: reminder.priority,
      subjectType: reminder.subjectType,
      subjectId: reminder.subjectId,
    },
    [to.userId],
  );
  // Already reminded (or the write failed): no email either, or a retry would mail twice.
  if (raised.created === 0 || !to.email) return { inapp: raised.created, emailed: false };

  let preference: string[] | undefined;
  try {
    const row = await prisma.notificationPreference.findUnique({
      where: { userId_eventType: { userId: to.userId, eventType: reminder.eventType } },
      select: { channels: true },
    });
    preference = row?.channels;
  } catch {
    // Cannot read the opt-out, so do not risk mailing somebody who opted out.
    return { inapp: raised.created, emailed: false };
  }

  const channels = effectiveChannels({
    ruleChannels: DEFAULT_CHANNELS,
    preferenceChannels: preference,
    priority: "normal",
  });
  if (!channels.includes("email")) return { inapp: raised.created, emailed: false };

  const sent = await sendGuardedEmail({
    eventType: reminder.eventType,
    to: to.email,
    ...reminderEmail(reminder, to.name, when),
  });
  return { inapp: raised.created, emailed: sent.ok };
}

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value: string) => value.replace(/[&<>"']/g, (ch) => ENTITIES[ch] ?? ch);

function reminderEmail(reminder: Reminder, name: string, when: string) {
  const first = name.split(" ")[0] || "there";
  const para = (html: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151;">${html}</p>`;

  const html = emailLayout(
    reminder.heading,
    para(`Hi ${escape(first)},`) +
      para(`<strong>${escape(reminder.subject)}</strong>, ${escape(when)}.`) +
      (reminder.joinUrl
        ? para(`<a href="${escape(reminder.joinUrl)}" style="color:#0f766e;font-weight:600;">Join the class</a>`)
        : ""),
  );

  const text = [
    `Hi ${first},`,
    "",
    `${reminder.subject}, ${when}.`,
    reminder.joinUrl ? `\nJoin: ${reminder.joinUrl}` : "",
    "",
    "- IB Gram",
  ].join("\n");

  return { subject: `${reminder.heading}: ${reminder.subject}`, html, text };
}
