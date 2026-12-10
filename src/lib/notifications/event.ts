import "server-only";

import type { Prisma, StaffLevel } from "@prisma/client";

import { prisma } from "@/lib/db";
import { PARENT_ROLES, normaliseRole } from "@/lib/student/family";

import { sendGuardedEmail } from "./send";
import { loadTemplate, renderTemplate, templateKeyForEvent, type TemplateVariables } from "./templates";
import { effectiveChannels, eventDefinition, isAudience, type Priority } from "./types";

/**
 * Something happened; who hears about it.
 *
 * `recordEvent` writes the fact. `dispatchEvent` turns the fact into
 * notifications, by reading `NotificationRule` rows rather than by running
 * code — which is the whole point of §5.3: adding a notification stops being a
 * deploy.
 *
 * `dispatchEvent` cannot throw. It is called from inside somebody else's
 * write — a payment captured, a demo confirmed — and that write must survive a
 * broken rule, an unmigrated table, or an SMTP outage. Failures come back in
 * `error` for the caller to log, exactly as `src/lib/notify` does it.
 */

/* -------------------------------------------------------------------------- */
/* Recording                                                                  */
/* -------------------------------------------------------------------------- */

export type ActorType = "user" | "staff" | "system" | "webhook";

export type RecordEventInput = {
  /** Dotted, and one of the types in `./types`. */
  type: string;
  actorType: ActorType;
  actorId?: string | null;
  subjectType?: string | null;
  subjectId?: string | null;
  payload?: Prisma.InputJsonValue;
};

/**
 * Write one `EventLog` row.
 *
 * This one does throw, unlike `dispatchEvent`. It is the caller's own write —
 * they asked for the row and they want its id — so swallowing a failure here
 * would hand back a row that does not exist. Callers that cannot tolerate a
 * failure wrap it; callers inside a transaction want it to participate.
 */
export async function recordEvent(input: RecordEventInput) {
  return prisma.eventLog.create({
    data: {
      type: input.type,
      actorType: input.actorType,
      actorId: input.actorId ?? null,
      subjectType: input.subjectType ?? null,
      subjectId: input.subjectId ?? null,
      payload: input.payload ?? {},
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Dispatch                                                                   */
/* -------------------------------------------------------------------------- */

/** Structurally an `EventLog` row, so `dispatchEvent(await recordEvent(…))` works. */
export type DispatchableEvent = {
  id?: string | null;
  type: string;
  subjectType?: string | null;
  subjectId?: string | null;
  payload?: unknown;
};

export type DispatchResult = {
  /** Enabled rules that matched the event type. */
  rules: number;
  /** Recipients resolved, after the cap. */
  recipients: number;
  /** In-app rows written. */
  inapp: number;
  /** Emails the guard allowed and the transport accepted. */
  emails: number;
  /**
   * Recipients whose channels include the digest.
   *
   * Counted, not queued. The weekly digest (`./digest.ts`) summarises a
   * person's week from their class rows; it does not replay the events counted
   * here. So somebody whose ONLY channel for this event is the digest hears
   * about this event nowhere, and this is how many of them there were.
   */
  digest: number;
  /** Rows written by a dry-run rule, which sends nothing. */
  dryRun: number;
  /** Recipients dropped by the per-dispatch cap. */
  capped: number;
  /**
   * WHICH recipients this send covered, when the cap bit.
   *
   * Not the same fact as `capped`, and the one the operator needs. "1,800 were
   * not emailed" is a number; "the 200 this rule has gone longest without
   * emailing, send again for the next 200" is something they can act on — and
   * it is only true because the selection rotates. Null when nothing was
   * capped.
   */
  cohort: string | null;
  /** Null on success. Never thrown. */
  error: string | null;
};

/**
 * How many people one dispatch may notify.
 *
 * A fan-out is resolved and sent inside the caller's request, so the cap is
 * also a time limit: 200 sequential sends is already longer than anybody
 * should wait. Crossing it is recorded as an `OutboundMessage` row rather than
 * silently truncated, because "only the first 200 students were told" is
 * indistinguishable from "it worked" otherwise.
 *
 * ponytail: a genuine all-students broadcast wants a queue, not a bigger
 * number here. Raising the cap would just move the timeout.
 */
export const DISPATCH_RECIPIENT_CAP = 200;

/**
 * How many candidates are loaded before the cap picks from them.
 *
 * `resolveAudience` used to take `DISPATCH_RECIPIENT_CAP + 1` ordered by
 * `createdAt: "asc"`, which had two consequences nobody wanted. The 201st row
 * existing was the only evidence of overflow, so a 2,000-person audience
 * reported "1 recipient not notified"; and the same 200 OLDEST accounts were
 * selected on every send, so the newest 1,800 could never receive a broadcast
 * email however many went out.
 *
 * Loading a pool and rotating within it fixes both. Ten times the cap, because
 * the rows are four small columns and the point is to see past the cap, not to
 * load the user table.
 *
 * ponytail: an audience larger than the pool rotates within its first 2,000
 * only. Fixing that properly means a queue rather than a bigger number here —
 * the same reason the cap itself is not raised, since it is a request-time
 * limit as much as a volume one.
 */
const AUDIENCE_POOL = DISPATCH_RECIPIENT_CAP * 10;

type Recipient = {
  userId: string | null;
  staffId: string | null;
  email: string;
  name: string;
};

type RuleRow = {
  id: string;
  eventType: string;
  audience: string;
  audienceRef: string;
  channels: string[];
  templateKey: string | null;
  throttleMinutes: number;
  dryRun: boolean;
};

const STAFF_LEVELS: readonly StaffLevel[] = ["owner", "lead", "manager", "operator", "viewer"];

const USER_SELECT = { id: true, email: true, firstName: true, lastName: true } as const;

type UserRow = { id: string; email: string; firstName: string | null; lastName: string | null };

function userRecipient(row: UserRow): Recipient {
  return {
    userId: row.id,
    staffId: null,
    email: row.email,
    name: [row.firstName, row.lastName].filter(Boolean).join(" ").trim() || row.email,
  };
}

function plainObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function describe(caught: unknown): string {
  return caught instanceof Error ? caught.message : "The dispatch failed for an unknown reason.";
}

/**
 * The users this event is about, when the payload names them.
 *
 * Without this, a rule for audience `student` on `demo.confirmed` resolves to
 * every student on the platform, and one confirmed demo emails the entire
 * user base. The audience then means "which of the named people", and a rule
 * whose audience does not match any of them correctly reaches nobody — the
 * tutor's rule picks up the tutor, the student's rule the student.
 *
 * An event with no named users keeps the broad meaning, which is what
 * `broadcast.sent` wants.
 */
function namedUserIds(payload: unknown): string[] {
  const bag = plainObject(payload);
  const out: string[] = [];

  for (const key of ["userId", "userIds", "recipientUserId", "recipientUserIds"]) {
    const value = bag[key];
    if (typeof value === "string" && value) out.push(value);
    else if (Array.isArray(value)) {
      for (const item of value) if (typeof item === "string" && item) out.push(item);
    }
  }
  return [...new Set(out)];
}

/**
 * People the caller has already told directly (`emailedUserIds`,
 * `notifiedUserIds`): a rule skips that channel for them, never anyone else.
 */
function alreadyTold(payload: unknown, key: "emailedUserIds" | "notifiedUserIds"): Set<unknown> {
  const value = plainObject(payload)[key];
  return new Set(Array.isArray(value) ? value : []);
}

/** A broadcast has no single link: each audience reads it on its own messages page. */
function broadcastHref(event: DispatchableEvent, audience: string): string | null {
  if (event.type !== "broadcast.sent" || !event.subjectId) return null;
  const id = event.subjectId;
  if (audience === "tutor") return `/tutor/messages/?c=${id}`;
  // A parent shares the student shell; `/parent/` does not list broadcasts.
  if (audience === "student" || audience === "parent") return `/student/messages/?c=${id}`;
  if (audience === "staff" || audience === "role") return `/admin/broadcasts/${id}`;
  return null;
}

/** Payload entries a template may substitute. Nested values are skipped. */
function payloadVariables(payload: unknown): TemplateVariables {
  const out: TemplateVariables = {};
  for (const [key, value] of Object.entries(plainObject(payload))) {
    if (typeof value === "string") out[key] = value;
    else if (typeof value === "number" || typeof value === "boolean") out[key] = String(value);
    else if (value instanceof Date) out[key] = value.toISOString();
  }
  return out;
}

function firstString(payload: unknown, names: readonly string[]): string | null {
  const bag = plainObject(payload);
  for (const name of names) {
    const value = bag[name];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

/**
 * Who a rule reaches.
 *
 * `student` / `tutor` come from `User.accountType`, `parent` from the family
 * tables, `staff` from active `StaffMember` rows, `role` from a staff level
 * and `user` from one id. Takes one more than the cap, so the caller can tell
 * "exactly at the cap" from "over it".
 */
async function resolveAudience(rule: RuleRow, named: string[]): Promise<Recipient[]> {
  const take = AUDIENCE_POOL;
  const narrow = named.length > 0;

  switch (rule.audience) {
    case "student":
    case "tutor": {
      const rows = await prisma.user.findMany({
        where: {
          accountType: rule.audience,
          deletedAt: null,
          ...(narrow ? { id: { in: named } } : {}),
        },
        orderBy: { createdAt: "asc" },
        take,
        select: USER_SELECT,
      });
      return rows.map(userRecipient);
    }

    case "parent": {
      // `role` is free text and an import writes "Parent", so it is read as
      // family.ts reads it. A parent has a row in each child's household and
      // is still one recipient.
      if (narrow) {
        // The people the event names: their rows, filtered here, so no
        // full-table groupBy. The pool is cut after the filter, or another
        // member's row could take a parent's place.
        // ponytail: this read grows with the payload's ids (a broadcast names
        // every recipient); move the role into the query if that gets large.
        const rows = await prisma.familyMember.findMany({
          where: { userId: { in: named }, leftAt: null },
          orderBy: { joinedAt: "asc" },
          select: { role: true, user: { select: { ...USER_SELECT, deletedAt: true } } },
        });
        const parents = rows.filter((row) => !row.user.deletedAt && PARENT_ROLES.includes(normaliseRole(row.role)));
        return [...new Map(parents.map((row) => [row.user.id, userRecipient(row.user)] as const)).values()].slice(0, take);
      }
      // Everybody: the pool is cut in the query, so the role is matched there.
      // Every stored spelling that reads as parent or guardian is asked for,
      // and people are read rather than rows, so each takes one place.
      const spellings = (await prisma.familyMember.groupBy({ by: ["role"] }))
        .map((row) => row.role)
        .filter((role) => PARENT_ROLES.includes(normaliseRole(role)));
      const rows = await prisma.user.findMany({
        where: { deletedAt: null, familyMemberships: { some: { role: { in: spellings }, leftAt: null } } },
        orderBy: { createdAt: "asc" },
        take,
        select: USER_SELECT,
      });
      return rows.map(userRecipient);
    }

    case "staff":
    case "role": {
      let level: StaffLevel | null = null;
      if (rule.audience === "role") {
        const ref = rule.audienceRef.trim() as StaffLevel;
        if (!STAFF_LEVELS.includes(ref)) {
          throw new Error(`rule ${rule.id} targets the staff level "${rule.audienceRef}", which does not exist`);
        }
        level = ref;
      }

      const rows = await prisma.staffMember.findMany({
        where: { status: "active", ...(level ? { level } : {}) },
        orderBy: { createdAt: "asc" },
        take,
        select: { id: true, user: { select: USER_SELECT } },
      });
      return rows.map((row) => ({ ...userRecipient(row.user), staffId: row.id }));
    }

    case "user": {
      const id = rule.audienceRef.trim();
      if (!id) throw new Error(`rule ${rule.id} targets one person but names nobody`);
      const row = await prisma.user.findFirst({ where: { id, deletedAt: null }, select: USER_SELECT });
      return row ? [userRecipient(row)] : [];
    }

    default:
      throw new Error(`rule ${rule.id} has the unknown audience "${rule.audience}"`);
  }
}

/**
 * The audience, reordered so the cap covers the people it has covered least.
 *
 * The cap has to drop somebody; which somebody is the whole question. Ordered
 * by signup date — what this did before — a 2,000-student broadcast emailed
 * the 200 oldest accounts, and the next broadcast emailed the same 200, so the
 * 1,800 newest could never receive one however many were sent. That is not a
 * cap, it is a permanent exclusion with a cap's name on it.
 *
 * "Least recently tried" rather than "least recently sent to" on purpose: a
 * `throttled` or `suppressed` row still means we spent a slot on them, and
 * counting only successes would park every suppressed address at the front of
 * the queue forever, where it would consume the cap on every single send.
 *
 * Best effort. If the query fails the original order stands — a worse rotation
 * is better than a dispatch that does not happen.
 */
async function byLeastRecentlyTried(ruleId: string, recipients: Recipient[]): Promise<Recipient[]> {
  const key = (recipient: Recipient) => recipient.email.trim().toLowerCase();

  try {
    const rows = await prisma.outboundMessage.groupBy({
      by: ["toRef"],
      where: { ruleId, channel: "email", toRef: { in: [...new Set(recipients.map(key))] } },
      _max: { createdAt: true },
    });

    const tried = new Map<string, number>();
    for (const row of rows) tried.set(row.toRef, row._max.createdAt?.getTime() ?? 0);

    return recipients
      .map((recipient, index) => ({ recipient, index, at: tried.get(key(recipient)) }))
      .sort((a, b) => {
        // Never tried first, keeping the audience query's own order among
        // them so the result is stable rather than whatever the sort does.
        if (a.at === undefined || b.at === undefined) {
          if (a.at === b.at) return a.index - b.index;
          return a.at === undefined ? -1 : 1;
        }
        return a.at - b.at || a.index - b.index;
      })
      .map((entry) => entry.recipient);
  } catch (caught) {
    console.error(`[notifications] could not rotate the audience for rule ${ruleId}:`, caught);
    return recipients;
  }
}

/** Which cohort this send covered, in a sentence the operator can act on. */
function describeCohort(rule: RuleRow, resolved: number, covered: number): string {
  // `resolved` stops at the pool, so past that we can only say "at least".
  const size = resolved === AUDIENCE_POOL ? `at least ${resolved}` : `${resolved}`;
  return `Audience "${rule.audience}" is ${size} people; this send emailed the ${covered} of them this rule has gone longest without trying. Send it again to reach the next ${Math.min(covered, resolved - covered)} — the selection rotates, so a repeat covers different people rather than the same ones.`;
}

/**
 * The recipients' own preferences for this event, by user id.
 *
 * A `Map` because the absent/present-empty distinction is load-bearing:
 * `get` returns `undefined` for somebody with no row, which
 * `effectiveChannels` reads as "follow the rule", and an empty array for
 * somebody who turned everything off, which it reads as an opt-out. Collapsing
 * those two would re-enable email for every person who had switched it off.
 */
async function loadPreferences(eventType: string, recipients: Recipient[]): Promise<Map<string, string[]>> {
  const userIds = recipients.map((r) => r.userId).filter((id): id is string => Boolean(id));
  const prefs = new Map<string, string[]>();
  if (userIds.length === 0) return prefs;

  const rows = await prisma.notificationPreference.findMany({
    where: { userId: { in: userIds }, eventType },
    select: { userId: true, channels: true },
  });
  for (const row of rows) prefs.set(row.userId, row.channels);
  return prefs;
}

/**
 * Turn an event into notifications and emails.
 *
 * Never throws. Returns what it did, and what went wrong if anything did.
 */
export async function dispatchEvent(event: DispatchableEvent): Promise<DispatchResult> {
  const result: DispatchResult = {
    rules: 0,
    recipients: 0,
    inapp: 0,
    emails: 0,
    digest: 0,
    dryRun: 0,
    capped: 0,
    cohort: null,
    error: null,
  };
  const errors: string[] = [];
  const cohorts: string[] = [];

  try {
    const definition = eventDefinition(event.type);
    const priority: Priority = definition?.urgent ? "urgent" : "normal";
    const label = definition?.label ?? event.type;
    const named = namedUserIds(event.payload);
    const basePayload = payloadVariables(event.payload);
    const emailed = alreadyTold(event.payload, "emailedUserIds");
    const notified = alreadyTold(event.payload, "notifiedUserIds");

    const rules: RuleRow[] = await prisma.notificationRule.findMany({
      where: { eventType: event.type, enabled: true },
      orderBy: { audience: "asc" },
      select: {
        id: true,
        eventType: true,
        audience: true,
        audienceRef: true,
        channels: true,
        templateKey: true,
        throttleMinutes: true,
        dryRun: true,
      },
    });

    for (const rule of rules) {
      // Per rule as well as overall: one rule with a bad audience must not
      // cost the other rules their delivery.
      try {
        if (!isAudience(rule.audience)) {
          throw new Error(`rule ${rule.id} has the unknown audience "${rule.audience}"`);
        }
        result.rules += 1;
        if (rule.channels.length === 0) continue; // a placeholder row — the matrix's dash

        const resolved = await resolveAudience(rule, named);
        // Only when it matters: rotating costs a query, and the overwhelming
        // majority of dispatches resolve to a handful of people.
        const ordered =
          resolved.length > DISPATCH_RECIPIENT_CAP ? await byLeastRecentlyTried(rule.id, resolved) : resolved;
        const recipients = ordered.slice(0, DISPATCH_RECIPIENT_CAP);
        if (ordered.length > DISPATCH_RECIPIENT_CAP) {
          result.capped += ordered.length - recipients.length;
          const cohort = describeCohort(rule, ordered.length, recipients.length);
          cohorts.push(cohort);
          await recordCapHit(rule, event, ordered.length, cohort);
        }
        if (recipients.length === 0) continue;
        result.recipients += recipients.length;

        const prefs = await loadPreferences(event.type, recipients);
        const templateKey = rule.templateKey?.trim() || templateKeyForEvent(event.type);
        const templateRow = await loadTemplate(templateKey);

        const notifications: Prisma.NotificationCreateManyInput[] = [];
        const dryRunRows: Prisma.OutboundMessageCreateManyInput[] = [];

        for (const recipient of recipients) {
          const channels = effectiveChannels({
            ruleChannels: rule.channels,
            preferenceChannels: recipient.userId ? prefs.get(recipient.userId) : undefined,
            priority,
          });
          if (channels.length === 0) continue;
          if (channels.includes("digest")) result.digest += 1;

          const wantsEmail = channels.includes("email") && !emailed.has(recipient.userId);
          // A staff digest is the week's unread in-app rows (`sweepStaffDigest`),
          // so a digest-only staff recipient still gets the row it collects.
          const wantsInapp =
            !notified.has(recipient.userId) &&
            (channels.includes("inapp") || (channels.includes("digest") && Boolean(recipient.staffId)));
          if (!wantsEmail && !wantsInapp) continue;

          const rendered = await renderTemplate(
            templateKey,
            {
              heading: label,
              ...basePayload,
              name: recipient.name,
              recipientName: recipient.name,
              customerName: recipient.name,
              email: recipient.email,
            },
            templateRow,
          );
          const title = rendered?.subject.trim() || label;

          if (rule.dryRun) {
            // Log what it WOULD do. No notification rows either: a rule being
            // watched for a day must not fill anybody's inbox in the meantime.
            if (wantsEmail) {
              dryRunRows.push({
                channel: "email",
                templateKey,
                toRef: recipient.email.trim().toLowerCase(),
                subject: title,
                body: rendered?.text ?? "",
                status: "dry-run",
                ruleId: rule.id,
              });
            }
            if (wantsInapp) {
              dryRunRows.push({
                channel: "inapp",
                templateKey,
                toRef: recipient.staffId ?? recipient.userId ?? "",
                subject: title,
                body: "",
                status: "dry-run",
                ruleId: rule.id,
              });
            }
            continue;
          }

          if (wantsInapp && (recipient.staffId || recipient.userId)) {
            notifications.push({
              // Exactly one of the two, enforced by a check constraint: a
              // staff member has both ids and the staff inbox is the right one.
              ...(recipient.staffId ? { staffId: recipient.staffId } : { userId: recipient.userId }),
              kind: event.type,
              title,
              body: firstString(event.payload, ["body", "message", "detail"]),
              href: firstString(event.payload, ["href", "url"]) ?? broadcastHref(event, rule.audience),
              priority,
              subjectType: event.subjectType ?? null,
              subjectId: event.subjectId ?? null,
            });
          }

          if (wantsEmail) {
            if (!rendered) {
              errors.push(`rule ${rule.id}: no body for template "${templateKey}"`);
            } else {
              const sent = await sendGuardedEmail({
                eventType: event.type,
                to: recipient.email,
                subject: rendered.subject,
                html: rendered.html,
                text: rendered.text,
                templateKey,
                ruleId: rule.id,
                throttleMinutes: rule.throttleMinutes,
              });
              if (sent.ok) result.emails += 1;
            }
          }
        }

        if (dryRunRows.length > 0) {
          await prisma.outboundMessage.createMany({ data: dryRunRows });
          result.dryRun += dryRunRows.length;
        }
        if (notifications.length > 0) {
          const written = await prisma.notification.createMany({ data: notifications });
          result.inapp += written.count;
        }
      } catch (caught) {
        errors.push(describe(caught));
      }
    }
  } catch (caught) {
    errors.push(describe(caught));
  }

  result.cohort = cohorts.length > 0 ? cohorts.join(" ") : null;
  result.error = errors.length > 0 ? errors.join("; ") : null;
  if (result.error) console.error(`[notifications] dispatching ${event.type}: ${result.error}`);
  return result;
}

/**
 * Record that a fan-out was capped.
 *
 * As an `OutboundMessage` row, because that table is already the answer to
 * "what did we send, and what became of it" — and a send that did not happen
 * because the list was too long belongs in the same place as one the guard
 * throttled. Best effort: failing to record the cap must not fail the dispatch
 * that was otherwise working.
 */
async function recordCapHit(
  rule: RuleRow,
  event: DispatchableEvent,
  resolved: number,
  cohort: string,
): Promise<void> {
  try {
    await prisma.outboundMessage.create({
      data: {
        channel: "inapp",
        toRef: `rule:${rule.id}`,
        subject: `${event.type} fan-out capped`,
        body: "",
        status: "throttled",
        ruleId: rule.id,
        error: `the cap is ${DISPATCH_RECIPIENT_CAP}, so ${resolved - DISPATCH_RECIPIENT_CAP} were not notified. ${cohort}`,
      },
      select: { id: true },
    });
  } catch (caught) {
    console.error(`[notifications] could not record the cap hit for rule ${rule.id}:`, caught);
  }
}
