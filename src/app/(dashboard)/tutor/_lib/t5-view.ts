/**
 * T5's pure helpers: the rules the students, messages, standing, reviews and
 * policy surfaces share.
 *
 * No `server-only`, no Prisma, no clock of its own — `now` is always a
 * parameter. That is what lets a `"use client"` composer and a server loader
 * import the same rule instead of keeping two copies that drift.
 *
 * The real isolation rule is `src/lib/tutor/roster-scope.ts` and it is NOT
 * re-implemented here. Everything below either feeds that module its input or
 * works on the `RosterEntry` it already scoped.
 */

import type { Tally } from "@/lib/tutors/quality-score";
import type { RosterEntry, RosterRelationship } from "@/lib/tutor/roster-scope";

/**
 * What every T5 action answers with.
 *
 * Lives here rather than beside the actions because a `"use server"` file may
 * export async functions and nothing else — a type exported from one is a
 * build failure twenty minutes into `next build`.
 */
export type T5Result = { ok: true; message: string } | { ok: false; error: string };

/* -------------------------------------------------------------------------- */
/* Parent contact consent                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The only `ConsentRecord.kind` values that let a tutor see a parent's phone
 * number and email.
 *
 * Deliberately NOT "data-processing" or "marketing". Those say the business
 * may process the record and may mail them; neither is an agreement to hand
 * contact details to a third party the parent never signed anything with —
 * and a tutor is a third party. Widening this list is a decision somebody
 * should have to make in a commit, which is why it is a constant and not a
 * filter written inline at the query.
 */
export const PARENT_CONTACT_CONSENT_KINDS = ["parent-contact", "parent-for-minor"] as const;

export type ConsentRow = {
  kind: string;
  granted: boolean;
  revokedAt?: Date | null;
  createdAt: Date;
};

/**
 * Has this parent agreed that their tutor may contact them?
 *
 * Their newest row of a recognised kind decides, as `consentState` in
 * src/lib/student/privacy.ts reads consent: a later refusal or withdrawal
 * cancels an earlier grant, and on an exact `createdAt` tie the row that
 * grants less wins. Both kinds answer this one question, so the newest of
 * either decides. The answer is yes only if that row is `granted === true`
 * (the boolean, not a truthy string — see the note in roster-scope on how a
 * strict rule becomes permissive) and carries no `revokedAt`. A withdrawn
 * consent is a row that still exists, so "a consent record exists" is not the
 * question.
 */
export function hasParentContactConsent(rows: readonly ConsentRow[] | null | undefined): boolean {
  const rank = (row: ConsentRow) => (row.granted !== true ? 0 : row.revokedAt ? 1 : 2);
  let latest: ConsentRow | null = null;
  for (const row of rows ?? []) {
    if (!(PARENT_CONTACT_CONSENT_KINDS as readonly string[]).includes(row.kind)) continue;
    const at = row.createdAt.getTime();
    // An unreadable date is not evidence of anything, as in `consentState`.
    if (Number.isNaN(at)) continue;
    if (!latest) {
      latest = row;
      continue;
    }
    const held = latest.createdAt.getTime();
    if (at > held || (at === held && rank(row) < rank(latest))) latest = row;
  }
  return latest?.granted === true && !latest.revokedAt;
}

export type ScopedConsentRow = ConsentRow & {
  userId: string | null;
  familyId: string | null;
  grantedByUserId?: string | null;
};

/**
 * May this tutor see the parent of THIS student? (Decision 6.)
 *
 * Only consent about this child counts: a row on the student's own account —
 * where a parent's "parent-for-minor" grant is written — or on their family.
 * A guardian's agreement recorded for another child, or with no family on it,
 * does not open this one. And a "parent-for-minor" grant counts only when a
 * parent or staff put it on record (`grantedByUserId`), never the student's
 * own tick, unless it was withdrawn: then it counts, as the withdrawal it is —
 * the rule `countsAsRecord` in src/lib/student/privacy.ts applies. Of what is
 * left, the newest row decides (`hasParentContactConsent`).
 *
 * Scope only: nothing here knows which parent a row is about. A caller asking
 * about one parent must hand in only that parent's rows first, plus the
 * refusals and withdrawals that name no guardian, as `loadParents` in
 * t5-data.ts does, or a co-parent's agreement would open their contact.
 */
export function parentConsentFor(
  rows: readonly ScopedConsentRow[],
  scope: { studentId: string; familyId: string },
): boolean {
  return hasParentContactConsent(
    rows.filter(
      (row) =>
        (row.userId === scope.studentId || row.familyId === scope.familyId) &&
        !(row.kind === "parent-for-minor" && row.granted === true && !row.grantedByUserId?.trim() && !row.revokedAt),
    ),
  );
}

/* -------------------------------------------------------------------------- */
/* The roster's own measures                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Attendance kept as a tally, never a ratio.
 *
 * `{ n: 0, of: 0 }` is a student nobody has marked yet; `{ n: 0, of: 4 }` is a
 * student who missed four classes. Collapsing both to `0` is the exact mistake
 * `Tally` exists in quality-score to prevent, so the same shape is used here.
 *
 * "late" counts as attended. The student was in the room; lateness is the
 * tutor's punctuality measure, not the student's attendance one, and counting
 * a late arrival as an absence would make a roster disagree with the register.
 */
export function attendanceTrack(rows: ReadonlyArray<{ status: string }>): Tally {
  let n = 0;
  let of = 0;
  for (const row of rows) {
    const status = row.status.trim().toLowerCase();
    // "excused" is neither attended nor missed — it is a class that was
    // forgiven, and putting it in the denominator would punish a family for
    // the illness we told them to stay home for.
    if (status === "excused") continue;
    of += 1;
    if (status === "present" || status === "late") n += 1;
  }
  return { n, of };
}

/** "92%" from a tally, or null when there is nothing to measure. */
export function trackRatio(tally: Tally): number | null {
  const of = tally.of ?? 0;
  const n = tally.n ?? 0;
  if (of <= 0) return null;
  return Math.max(0, Math.min(1, n / of));
}

/**
 * Is this student still being taught?
 *
 * A future class OR sessions left on a package. Either one alone is enough:
 * a family between terms with four sessions in hand has not left, and a
 * family with a class on Thursday has not left even though their package ran
 * out and they are about to buy another.
 *
 * Everything else is "past", which `roster-scope` turns into read-only. The
 * safe direction: the cost of being wrong is a tutor who has to ask us to
 * re-open a record, not a tutor writing into a relationship that ended.
 */
export function relationshipFor(
  student: { nextSessionAt?: Date | null; sessionsRemaining?: number | null },
  now: number,
): RosterRelationship {
  const next = student.nextSessionAt ? student.nextSessionAt.getTime() : NaN;
  if (Number.isFinite(next) && next >= now) return "active";
  if ((student.sessionsRemaining ?? 0) > 0) return "active";
  return "past";
}

/**
 * The tutor's own mark for a student, on the 1-5 scale `LessonNote` uses.
 *
 * NOT rendered as an IB band. `LessonNote.studentRating` is 1-5 and the IB
 * band is 1-7; mapping one onto the other would invent two grades of
 * precision nobody measured and put them on a strip that reads as attainment.
 * So `RosterEntry.band` stays null until something actually records a band,
 * and this is shown beside it with its scale written out.
 */
export function averageMark(
  ratings: ReadonlyArray<number | null | undefined>,
): { value: number; count: number } | null {
  const real = ratings.filter((r): r is number => typeof r === "number" && Number.isFinite(r));
  if (real.length === 0) return null;
  const total = real.reduce((sum, r) => sum + r, 0);
  return { value: Math.round((total / real.length) * 10) / 10, count: real.length };
}

/* -------------------------------------------------------------------------- */
/* Broadcast                                                                  */
/* -------------------------------------------------------------------------- */

export type BroadcastFilter = "all" | "active" | "subject";

export type BroadcastDraft = {
  subject: string;
  body: string;
  filter: BroadcastFilter;
  /** Only read when `filter` is "subject". */
  subjectName?: string | null;
};

export const BROADCAST_MIN_BODY = 20;
/** The same ceiling as one chat message (`MESSAGE_MAX` in src/lib/chat/service.ts): a broadcast lands as one in each thread. */
export const BROADCAST_MAX_BODY = 4000;
export const BROADCAST_MAX_RECIPIENTS = 200;

/**
 * Who a broadcast goes to, chosen from rows `rosterFor()` already scoped.
 *
 * The input is `RosterEntry[]`, which carries no `tutorId` and cannot be
 * produced from another tutor's rows — so this function has no way to widen
 * the audience even if it wanted to. That is the point of taking the scoped
 * type rather than the raw one: the isolation is in the shape, not in a filter
 * the caller has to remember.
 *
 * A past student is excluded from every filter except an explicit "all".
 */
export function broadcastRecipients(
  entries: readonly RosterEntry[],
  draft: Pick<BroadcastDraft, "filter" | "subjectName">,
): RosterEntry[] {
  if (draft.filter === "active") return entries.filter((e) => e.status === "active");
  if (draft.filter === "subject") {
    const want = (draft.subjectName ?? "").trim().toLowerCase();
    if (!want) return [];
    return entries.filter((e) => e.status === "active" && (e.subject ?? "").trim().toLowerCase() === want);
  }
  return [...entries];
}

/**
 * What is wrong with this broadcast, in the sender's own words.
 *
 * Every message written out in full rather than left to a schema default: a
 * broadcast is the one form here that cannot be resent to unsay, and "Invalid
 * input" at the moment somebody is about to message forty families is useless.
 */
export function broadcastProblem(draft: BroadcastDraft, recipientCount: number): string | null {
  if (!draft.subject.trim()) return "Give the message a subject — it is the line your students see first.";
  if (draft.subject.trim().length > 120) {
    return `That subject is ${draft.subject.trim().length} characters. Keep it under 120 so it is readable on a phone.`;
  }
  if (draft.body.trim().length < BROADCAST_MIN_BODY) {
    return `Write at least ${BROADCAST_MIN_BODY} characters. A one-word broadcast to every student reads as a mistake.`;
  }
  if (draft.body.trim().length > BROADCAST_MAX_BODY) {
    return `That message is ${draft.body.trim().length.toLocaleString("en-IN")} characters. Keep it under ${BROADCAST_MAX_BODY.toLocaleString("en-IN")} — longer belongs in a file in your library.`;
  }
  if (draft.filter === "subject" && !(draft.subjectName ?? "").trim()) {
    return "Pick the subject this goes to, or switch the filter back to everyone.";
  }
  if (recipientCount === 0) return "Nobody matches that filter, so there is nothing to send.";
  if (recipientCount > BROADCAST_MAX_RECIPIENTS) {
    return `${recipientCount} recipients is over the ${BROADCAST_MAX_RECIPIENTS} the volume guard will email in one go. Narrow the filter.`;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Support response window                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The window operations is held to, taken from the SLA the inbox already
 * sorts by rather than from a number invented for this sentence.
 *
 * `SLA_DUE_MINUTES` is not imported here on purpose: `src/lib/threads/types`
 * is fine in a client bundle, but the sentence has to survive that constant
 * moving, and a surface quoting a different number from the one the inbox
 * escalates on is how a promise becomes a lie. The caller passes it in.
 */
export function supportWindowSentence(dueMinutes: number): string {
  const hours = Math.max(1, Math.round(dueMinutes / 60));
  return `Operations answers inside ${hours} working hours. If nobody has replied by then it escalates automatically — you do not have to chase it.`;
}

/* -------------------------------------------------------------------------- */
/* Notifications                                                              */
/* -------------------------------------------------------------------------- */

export type NotificationRow = {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  href: string | null;
  priority: string;
  readAt: Date | null;
  createdAt: Date;
  /** Who caused it ("Priya Menon"), when the writer recorded one. */
  actorName?: string | null;
};

export type NotificationGroup = {
  /** The dotted prefix: "demo", "class", "payout". */
  key: string;
  label: string;
  unread: number;
  items: NotificationRow[];
};

/**
 * Grouped by what the notification is ABOUT, not by the day it arrived.
 *
 * A bell that lists forty rows newest-first is a bell nobody opens twice. The
 * question a tutor has at 8am is "is there anything about my classes", and a
 * date grouping answers a question nobody asked. `kind` is dotted and stable
 * (`class.cancelled`, `payout.paid`), so its prefix is already the grouping.
 *
 * `labels` comes from the caller so the catalogue in
 * `src/lib/notifications/types` stays the one source of the human names.
 */
export function groupNotifications(
  rows: readonly NotificationRow[],
  labels: Readonly<Record<string, string>> = {},
): NotificationGroup[] {
  const groups = new Map<string, NotificationGroup>();

  for (const row of rows) {
    const key = row.kind.split(".")[0] || "other";
    const group =
      groups.get(key) ??
      { key, label: labels[key] ?? key.charAt(0).toUpperCase() + key.slice(1), unread: 0, items: [] };
    group.items.push(row);
    if (!row.readAt) group.unread += 1;
    groups.set(key, group);
  }

  // Unread first, then most recent activity. A group with something unread in
  // it is the only reason the bell is lit, so it has to be the first thing
  // under the thumb.
  return [...groups.values()].sort(
    (a, b) =>
      b.unread - a.unread ||
      (b.items[0]?.createdAt.getTime() ?? 0) - (a.items[0]?.createdAt.getTime() ?? 0) ||
      a.label.localeCompare(b.label),
  );
}

/* -------------------------------------------------------------------------- */
/* The weekly digest                                                          */
/* -------------------------------------------------------------------------- */

export type DigestInput = {
  classesTaught: number;
  classesCancelled: number;
  /** Already formatted by the server from a Decimal. Never a number here. */
  earnedDisplay: string | null;
  newRequests: number;
  /** Things with the tutor's name on them: unmarked registers, unread asks. */
  needsYou: ReadonlyArray<{ label: string; href: string; count: number }>;
};

export type DigestLine = { text: string; href?: string; tone: "fact" | "action" };

/**
 * Last week in five lines or fewer.
 *
 * Facts first, then the things that need the tutor — in that order, because a
 * digest that opens with a demand is one they stop opening. A zero week says
 * so in a sentence rather than printing "0 classes, 0 cancelled, ₹0": a column
 * of noughts reads as a broken report, and the one thing it must not do is
 * make a tutor think the platform lost their week.
 */
export function weeklyDigest(input: DigestInput): DigestLine[] {
  const lines: DigestLine[] = [];

  if (input.classesTaught === 0 && input.classesCancelled === 0) {
    lines.push({ text: "You taught no classes in the last seven days.", tone: "fact" });
  } else {
    lines.push({
      text: `${input.classesTaught} ${input.classesTaught === 1 ? "class" : "classes"} taught.`,
      tone: "fact",
    });
    if (input.classesCancelled > 0) {
      lines.push({
        text: `${input.classesCancelled} cancelled or missed.`,
        href: "/tutor/schedule",
        tone: "fact",
      });
    }
  }

  if (input.earnedDisplay) {
    lines.push({ text: `${input.earnedDisplay} earned.`, href: "/tutor/earnings", tone: "fact" });
  }

  if (input.newRequests > 0) {
    lines.push({
      text: `${input.newRequests} new ${input.newRequests === 1 ? "request" : "requests"} came in.`,
      href: "/tutor/schedule",
      tone: "fact",
    });
  }

  for (const item of input.needsYou) {
    if (item.count > 0) lines.push({ text: `${item.count} ${item.label}`, href: item.href, tone: "action" });
  }

  return lines;
}

/* -------------------------------------------------------------------------- */
/* Standing: ranking                                                          */
/* -------------------------------------------------------------------------- */

/**
 * "4th of 31 Physics tutors in Gurgaon" — or an honest refusal.
 *
 * A rank out of a handful of people is noise dressed as a league table: in a
 * pool of three, one review moves a tutor from first to last. So below
 * `MIN_RANK_PEERS` the position is not shown at all and the sentence says why,
 * rather than showing a number the tutor would then try to improve.
 */
export const MIN_RANK_PEERS = 5;

export function rankSentence(position: number, peers: number, scope: string): string {
  if (peers < MIN_RANK_PEERS) {
    return `Too few other ${scope} tutors to rank against yet — a position out of ${peers} would move on a single review.`;
  }
  const ordinal = ordinalOf(position);
  const top = Math.round((position / peers) * 100);
  return `${ordinal} of ${peers} ${scope} tutors — top ${Math.max(1, top)}%.`;
}

function ordinalOf(n: number): string {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  const suffix = { 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th";
  return `${n}${suffix}`;
}

/* -------------------------------------------------------------------------- */
/* The standing panel                                                         */
/* -------------------------------------------------------------------------- */

/**
 * One measure as `loadStanding()` computes it.
 *
 * Declared structurally rather than imported from `t5-data.ts`, which opens
 * with `server-only` — importing it here would make this module unloadable
 * from a client component and defeat the whole point of the file.
 */
export type StandingMeasureRow = {
  key: string;
  label: string;
  band: number | null;
  track: number | null;
  display: string;
  nextAction: string;
};

/** What `StandingPanel` renders. Mirrors `StandingMeasure` in the component. */
export type StandingPanelMeasure =
  | { id: string; kind: "band"; label: string; band: number | null; display?: string; note?: string }
  | {
      id: string;
      kind: "track";
      label: string;
      value: number | null;
      max?: number;
      display?: string;
      tone?: "ok" | "warn";
      note?: string;
    };

/**
 * The lib's measure is the rule; the panel's measure is the drawing.
 *
 * Quality is the only thing that earns the 7-segment band strip — a strip is
 * a lossy way to show "92%", and three of them side by side would read as
 * four bands when only one of them is one.
 *
 * ## Why this lives here and not in `standing/page.tsx`
 *
 * It used to live there, and `/tutor` could not reach it — so Today drew its
 * own Quality band as `Math.round((rating / 5) * 7)`, a proxy from the review
 * average, while `/tutor/standing` showed the real scored band from
 * `loadQualityInputs`. Two surfaces, two answers, about the number that
 * decides how much work a tutor is offered.
 *
 * That is the same defect the pay strip had, and it is worse here: a tutor
 * who sees "Band 5" on their home page and "Band 3" on their standing page
 * does not conclude that one of them is an approximation. They conclude the
 * platform is marking them down and nobody will say why.
 */
export function toStandingPanelMeasures(
  measures: readonly StandingMeasureRow[],
): StandingPanelMeasure[] {
  return measures.map((measure) =>
    measure.key === "quality"
      ? {
          id: measure.key,
          kind: "band" as const,
          label: measure.label,
          band: measure.band,
          display: measure.display,
          note: measure.nextAction,
        }
      : {
          id: measure.key,
          kind: "track" as const,
          label: measure.label,
          value: measure.track,
          max: 1,
          display: measure.display,
          tone: (measure.track ?? 1) < 0.6 ? ("warn" as const) : ("ok" as const),
          note: measure.nextAction,
        },
  );
}
