/**
 * The notification bell on student Home (S1): real `Notification` rows,
 * grouped, counted, deep-linked, mark-read.
 *
 * Pure. The rows arrive as an argument; `src/lib/student/notifications.db.ts`
 * is where a loader would go, and the only thing it is allowed to know is how
 * to fetch.
 *
 * ## Why grouping is not cosmetic
 *
 * `Notification` is written one row per event, which is correct — three
 * messages from a tutor are three facts and the inbox query wants all three.
 * A bell that renders them as three rows is a bell a student stops opening,
 * and the one row underneath that actually needed them ("your demo has no
 * time") is the one they stop seeing. So the bell collapses by kind and by
 * day: "3 messages from Priya", one row, three ids behind it.
 *
 * ## Why the href is validated and not just rendered
 *
 * `Notification.href` is written by whatever raised the notification, and
 * S1 is not the last phase that will write one. An href is a trust boundary:
 * `//evil.example` is a protocol-relative URL that leaves the site while
 * looking like a path, and a bell is exactly the surface you would attack to
 * get a student to click one. Only an internal absolute path survives; an
 * unknown kind lands on the notifications list rather than nowhere.
 */

import { inZone, safeZone } from "@/lib/sessions/timezone";
import { addCivilDays, viewerZone } from "@/lib/student/week";

/** The minimum of a `Notification` row this module reads. */
export type NotificationRow = {
  id: string;
  /** Dotted, matching the audit action: "message.new", "session.reminder". */
  kind: string;
  title: string;
  body?: string | null;
  /** `Notification.href`, if whatever raised it set one. */
  href?: string | null;
  /** "normal" | "urgent". Only urgent may break a digest. */
  priority?: string | null;
  subjectType?: string | null;
  subjectId?: string | null;
  readAt?: Date | string | null;
  createdAt: Date | string | number;
  /**
   * Who it is from, as a display name, when the loader can say.
   *
   * Not a column: `Notification` has `subjectType`/`subjectId` and no actor,
   * so the loader resolves the tutor's name from the thread. Absent is fine —
   * the group then reads "3 messages" instead of "3 messages from Priya",
   * which is less useful and still true.
   */
  actor?: string | null;
};

/**
 * Where the notifications list lives.
 *
 * §5 puts notifications inside Messages ("tutor threads · IBGram support ·
 * notifications") rather than on a route of their own, so this is the fallback
 * for a kind this module has never heard of: a real page, today, rather than a
 * 404 that only appears for notification kinds nobody has written yet. One
 * constant for S4 to repoint.
 */
export const NOTIFICATIONS_LIST_HREF = "/student/messages";

/**
 * Deep link per kind family, keyed on the part before the first dot.
 *
 * Keyed on the family so that adding "message.reply" beside "message.new"
 * needs no code change here — a new sub-kind of something already routed goes
 * to the right place by default, and only a genuinely new area needs a line.
 * Every path below exists today; the IA's eventual /student/classes is not
 * linked from here until S2 creates it.
 */
const HREF_BY_FAMILY: Record<string, string> = {
  message: "/student/messages",
  support: "/student/messages",
  session: "/student/schedule",
  class: "/student/schedule",
  homework: "/student/schedule",
  attendance: "/student/schedule",
  review: "/student/schedule",
  demo: "/student/tutors",
  proposal: "/student/tutors",
  tutor: "/student/tutors",
  payment: "/student/payments",
  invoice: "/student/payments",
  package: "/student/payments",
  refund: "/student/payments",
  profile: "/student/account",
  account: "/student/account",
  security: "/student/account",
};

/**
 * The noun a collapsed group uses, per kind family. Plural only: a group of
 * one keeps its own title, so the singular would never be read.
 */
const NOUN_BY_FAMILY: Record<string, string> = {
  message: "messages",
  support: "support replies",
  session: "class updates",
  class: "class updates",
  homework: "homework tasks",
  attendance: "attendance updates",
  review: "rating requests",
  demo: "demo updates",
  proposal: "proposals",
  tutor: "tutor updates",
  payment: "payment updates",
  invoice: "invoices",
  package: "package updates",
  refund: "refund updates",
};

const FALLBACK_NOUN = "updates";

const normKind = (kind: string | null | undefined): string => (kind ?? "").trim().toLowerCase();

export function kindFamily(kind: string | null | undefined): string {
  const [family = ""] = normKind(kind).split(".");
  return family;
}

/**
 * An internal absolute path, or null.
 *
 * Rejects `//host` and `/\host`, which browsers resolve as off-site, and
 * anything that is not a path at all — which covers `javascript:` and
 * `https://` without needing to enumerate schemes.
 */
function internalHref(href: string | null | undefined): string | null {
  const value = href?.trim();
  if (!value) return null;
  if (!value.startsWith("/")) return null;
  if (value.startsWith("//") || value.startsWith("/\\")) return null;
  // A path containing whitespace or a control character was not written by
  // anything here; refusing it is cheaper than deciding how to encode it.
  if (/[\s\u0000-\u001f]/.test(value)) return null;
  return value;
}

/**
 * Where this notification goes.
 *
 * The row's own href wins when it is a usable internal path, because it is the
 * only thing that can be specific ("this thread", "this invoice"). The family
 * default is the fallback, and the notifications list is the fallback's
 * fallback — never an empty href, which renders as a link that does nothing.
 */
export function notificationHref(row: Pick<NotificationRow, "kind" | "href">): string {
  return internalHref(row.href) ?? HREF_BY_FAMILY[kindFamily(row.kind)] ?? NOTIFICATIONS_LIST_HREF;
}

const toMs = (value: Date | string | number): number => {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return Date.parse(value);
};

/**
 * Unread rows.
 *
 * `readAt` present means read, whatever it says. An unparseable timestamp is a
 * data problem; treating it as unread would make the badge count a row the
 * student has already dealt with, and it would never clear.
 */
export function unreadCount(rows: readonly Pick<NotificationRow, "readAt">[]): number {
  return rows.filter((row) => !row.readAt).length;
}

export type NotificationGroup = {
  /** Stable across renders of the same data: kind + local day + actor. */
  id: string;
  kind: string;
  family: string;
  /** Every row this one stands for, newest first. Feed these to `markReadPatch`. */
  ids: string[];
  /** The row's own title when it is alone, "3 messages from Priya" when it is not. */
  title: string;
  /** Only when the group is a single row — there is no honest body for three. */
  body: string | null;
  href: string;
  count: number;
  unread: number;
  /** The newest instant in the group, ms. */
  at: number;
  /** Who it is from, when the loader could say. Already inside `title`. */
  actor: string | null;
  /** 2026-03-04, in the viewer's zone. */
  date: string;
  /** "Today" | "Yesterday" | "Mon, 3 Mar" | "Mon, 3 Mar 2025" */
  dayLabel: string;
  urgent: boolean;
};

/**
 * "Today" / "Yesterday" / a date, in the viewer's zone.
 *
 * Yesterday is computed by comparing civil dates, never by subtracting 24
 * hours: on the day the clocks change, 24 hours before "now" is still today in
 * half the world's zones. The year appears only when it is not the current
 * local year, so a notification from last December cannot read as this one.
 */
function dayLabel(date: string, today: string, yesterday: string, zone: string, at: number): string {
  if (date === today) return "Today";
  if (date === yesterday) return "Yesterday";

  const sameYear = date.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(at);
}

/**
 * The bell's rows: grouped by kind, day and sender, newest first.
 *
 * Rows with an unparseable `createdAt` are dropped. `inZone` throws a
 * RangeError on an invalid Date, and one bad row must not take the bell — and
 * with it Home — down with it.
 *
 * Throws on a non-finite `now`, for the same reason `weekStrip` does: every
 * label below is relative to it, and "Yesterday" computed from 1970 is a lie
 * rather than a gap.
 */
export function groupNotifications(
  rows: readonly NotificationRow[],
  now: number | Date,
  timeZone: string = viewerZone(),
): NotificationGroup[] {
  const nowMs = toMs(now);
  if (!Number.isFinite(nowMs)) {
    throw new RangeError("groupNotifications: `now` must be a finite instant");
  }

  const zone = safeZone(timeZone);
  const today = inZone(new Date(nowMs), zone).date;
  /**
   * One CALENDAR day back, not 24 hours back.
   *
   * The day the clocks go back is 25 hours long, so at 23:30 on it `now` minus
   * 86,400,000ms is still the same civil date — "yesterday" would equal
   * "today" and every genuinely-yesterday row would fall through to a date
   * label. Counting civil days has no such day.
   */
  const yesterday = addCivilDays(today, -1) ?? "";

  type Draft = {
    group: NotificationGroup;
    rows: { id: string; at: number; read: boolean }[];
  };
  const drafts = new Map<string, Draft>();

  for (const row of rows) {
    const at = toMs(row.createdAt);
    if (!Number.isFinite(at)) continue;

    const kind = normKind(row.kind);
    const date = inZone(new Date(at), zone).date;
    const actor = row.actor?.trim() || null;
    /**
     * The sender, for the key only.
     *
     * Falls back to subjectType:subjectId so two tutors' messages stay apart
     * even when the loader could not resolve names — collapsing them into "3
     * messages" would be wrong about who is waiting. With neither, the key is
     * kind + day, which is the intended collapse for notifications that have
     * no sender at all (a broadcast, a payment reminder).
     */
    const actorKey =
      actor ?? (row.subjectId ? `${row.subjectType ?? ""}:${row.subjectId}` : "");
    const key = `${kind}|${date}|${actorKey}`;

    const draft = drafts.get(key);
    if (!draft) {
      drafts.set(key, {
        group: {
          id: key,
          kind,
          family: kindFamily(kind),
          ids: [],
          title: row.title,
          body: row.body?.trim() || null,
          href: notificationHref(row),
          count: 0,
          unread: 0,
          at,
          actor,
          date,
          dayLabel: dayLabel(date, today, yesterday, zone, at),
          urgent: false,
        },
        rows: [],
      });
    }

    const entry = drafts.get(key)!;
    entry.rows.push({ id: row.id, at, read: Boolean(row.readAt) });
    if (normKind(row.priority) === "urgent") entry.group.urgent = true;

    /**
     * The newest row in the group owns the instant and the href.
     *
     * Not the title or the body: a group of one still has the only row's, and
     * a group of more than one has neither (see the collapse below). The href
     * matters though — rows arrive in whatever order the query returned, and
     * the oldest message in a thread is not where the student wants to land.
     */
    if (at > entry.group.at) {
      entry.group.at = at;
      entry.group.href = notificationHref(row);
    }
    // Any row in the group can supply the name: the newest one may be the one
    // the loader failed to resolve, and "3 messages" when a sibling row knows
    // it is Priya is a worse row for no reason.
    if (actor && !entry.group.actor) entry.group.actor = actor;
  }

  const groups: NotificationGroup[] = [];
  for (const { group, rows: members } of drafts.values()) {
    members.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    group.ids = members.map((member) => member.id);
    group.count = members.length;
    group.unread = members.filter((member) => !member.read).length;

    if (group.count > 1) {
      const noun = NOUN_BY_FAMILY[group.family] ?? FALLBACK_NOUN;
      group.title = group.actor
        ? `${group.count} ${noun} from ${group.actor}`
        : `${group.count} ${noun}`;
      // No body: there is no single body that describes three rows, and the
      // newest one's body reads as if it were the only one.
      group.body = null;
    }

    groups.push(group);
  }

  // Newest first; the id breaks ties so two groups at the same instant do not
  // swap places between renders.
  return groups.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

export type MarkReadPatch = {
  /** Deduplicated, first-seen order preserved. */
  ids: string[];
  /** ISO 8601, so it survives a server-action boundary unchanged. */
  readAt: string;
};

/**
 * The patch a mark-read action applies: `{ ids, readAt }`.
 *
 * Deduplicated because a group's ids and the "mark all read" button can
 * overlap, and an id passed twice is a second UPDATE for no reason. Blank ids
 * are dropped — an `updateMany` with `id: { in: [""] }` matches nothing but
 * reads in the logs like a bug.
 *
 * `now` is a parameter, so the digest job and the page agree on the timestamp
 * and a test can assert it.
 */
export function markReadPatch(ids: readonly string[], now: number | Date): MarkReadPatch {
  const at = toMs(now);
  if (!Number.isFinite(at)) {
    throw new RangeError("markReadPatch: `now` must be a finite instant");
  }

  const seen = new Set<string>();
  const clean: string[] = [];
  for (const id of ids) {
    const value = typeof id === "string" ? id.trim() : "";
    if (!value || seen.has(value)) continue;
    seen.add(value);
    clean.push(value);
  }

  return { ids: clean, readAt: new Date(at).toISOString() };
}
