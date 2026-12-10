import "server-only";

import { prisma } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db-errors";
import { add, type Money, multiply, toMoney, toStored, zero } from "@/lib/money/decimal";
import { normaliseRole } from "@/lib/student/family";
import { countsAsRecord, type ConsentKind } from "@/lib/student/privacy";

import { can, canSeeContactDetails, isMissingTableError } from "./access";
import { familiesForUser, grantorNames, type FamilyMemberView, type FamilyView } from "./families";
import { maskEmail, maskName, maskPhone } from "./masking";
import { redactMoney } from "./money-fields";
import { withViewers, type ActivityRow, type MaskedValue, type Section } from "./tutor-360";

/**
 * One student, from every table that knows anything about them.
 *
 * Same two rules as the tutor record, for the same reasons:
 *
 *   1. **Every section loads on its own.** The queries fan out from one
 *      `Promise.all`, so the slowest costs its own latency rather than the sum.
 *      Only the identity row is awaited first, because almost everything here
 *      keys off the *login account* (`User.id`) rather than the StudentProfile.
 *   2. **A broken section is a broken panel, not a broken page.** Each loader
 *      resolves to an error marker instead of rejecting, so a record that would
 *      otherwise 500 because the Family tables are not migrated yet shows ten
 *      panels and one apology.
 *
 * The `Section` envelope is imported from `tutor-360.ts` rather than redefined:
 * both records render the same panels, and two envelopes that drifted would
 * mean a panel component that works on one page and not the other.
 *
 * PII leaves here masked. The real phone and email are included only when
 * `canSeeContactDetails()` says this viewer reads contact details directly, so
 * for everyone else the unmasked value is not sitting in the page source.
 */

export type { Section } from "./tutor-360";
export { isSectionError } from "./tutor-360";

/**
 * Run one section's queries and never reject.
 *
 * Local rather than imported because `tutor-360.ts` keeps its copy private;
 * duplicating fifteen lines beats widening someone else's module's API from
 * here, which is the kind of edit that collides in review.
 */
async function section<T>(label: string, load: () => Promise<T>): Promise<Section<T>> {
  try {
    return { ok: true, data: await load() };
  } catch (error) {
    if (isMissingTableError(error)) {
      return {
        ok: false,
        pending: true,
        // Not "the Phase 3 migration": this helper now wraps sections from
        // three different phases, and naming one of them sent an operator
        // looking for the wrong migration.
        error: `${label} is not available on this environment yet — its migration has not been run.`,
      };
    }
    return {
      ok: false,
      pending: false,
      error: error instanceof Error ? error.message : `${label} could not be loaded.`,
    };
  }
}

function masked(
  kind: "email" | "phone" | "name",
  value: string | null | undefined,
  showContact: boolean,
): MaskedValue {
  const raw = value?.trim() || null;
  const mask = kind === "email" ? maskEmail(raw) : kind === "phone" ? maskPhone(raw) : maskName(raw);
  return { masked: mask, value: showContact ? raw : null };
}

function personLabel(user: {
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
} | null): string {
  if (!user) return "Deleted account";
  return [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.username || "Unnamed";
}

/* -------------------------------------------------------------------------- */
/* Section payloads                                                           */
/* -------------------------------------------------------------------------- */

export type StudentProfileSection = {
  /** False when the account has no StudentProfile row — a bare signup. */
  present: boolean;
  phone: MaskedValue;
  parentName: MaskedValue;
  curriculum: string | null;
  grade: string | null;
  school: string | null;
  subjects: string[];
  city: string | null;
  learningModes: string[];
  goals: string | null;
  status: string;
  updatedAt: Date | null;
};

export type FamiliesSection = {
  families: FamilyView[];
  /** Current parents and guardians across every family this student is in. */
  parents: Array<{ label: string; role: string; isPrimary: boolean; familyName: string; userId: string }>;
  payer: { label: string; familyName: string } | null;
};

export type DemoRow = {
  id: string;
  source: "request" | "booking";
  subject: string;
  tutor: string;
  tutorHref: string | null;
  at: Date;
  status: string;
  notes: string | null;
};

export type DemosSection = {
  rows: DemoRow[];
  total: number;
  byStatus: Array<{ status: string; count: number }>;
  nextAt: Date | null;
};

export type SessionRow = {
  id: string;
  /**
   * Where the row came from: a class on the register (`TeachingSession`), a
   * demo booking that was scheduled or delivered, or a meet card a tutor sent
   * in the thread. Tagged so the panel can say which — a meet card is what was
   * arranged, a class is what the register says happened.
   */
  source: "class" | "demo" | "meet";
  tutor: string;
  /** The tutor's record, when the row names a Tutor (classes only). */
  tutorHref: string | null;
  subject: string | null;
  startsAt: Date;
  minutes: number | null;
  status: string;
  hasLink: boolean;
  /** This student's own mark on the register: present | absent | late | excused. Null when unmarked or not a class. */
  attendance: string | null;
};

export type SessionsSection = {
  rows: SessionRow[];
  delivered: number;
  scheduled: number;
  cancelled: number;
  lastAt: Date | null;
  /**
   * True when the class register (`TeachingSession` + `Attendance`) was read.
   * False only on a database where that migration has not run, in which case
   * the rows are demo bookings and meet cards alone and the panel says so.
   */
  ledgerTracked: boolean;
};

export type PaymentRow = {
  id: string;
  orderId: string;
  status: string;
  /**
   * A fixed-scale string ("12000.00"), never a number.
   *
   * These amounts were `Number(String(decimal))` and were then summed with
   * `+`. Floats cannot hold a decimal exactly — `0.1 + 0.2` is
   * `0.30000000000000004` — so every total on this record drifted by
   * fractions of a paisa and the drift grew with the row count. Nothing
   * failed; the number was simply a little wrong, which on a money panel is
   * worse than an error.
   */
  amount: string;
  currency: string;
  tutorName: string | null;
  note: string | null;
  paidAt: Date | null;
  createdAt: Date;
};

export type PaymentsSection = {
  /**
   * False when the viewer does not hold `money.view`.
   *
   * `money.view` gated /admin/payments while this record rendered the same
   * amounts one route over, behind `people.view` — which every operator holds.
   * A capability enforced on one page and not on the page beside it is not a
   * capability. The rows are not merely hidden in the markup: the query does
   * not run, so the figures never reach the server component at all.
   */
  visible: boolean;
  rows: PaymentRow[];
  currency: string;
  /** Fixed-scale strings, summed with Decimal. See `PaymentRow.amount`. */
  paidTotal: string;
  pendingTotal: string;
  /**
   * Whether `pendingTotal` is above zero.
   *
   * Decided here rather than in the page, because the page would have to do
   * arithmetic on the total to find out — and arithmetic on money is exactly
   * what this module exists to keep in one place.
   */
  hasPending: boolean;
  /**
   * Currencies present in `rows` that the totals above deliberately exclude.
   * Empty in the ordinary case. A panel that prints a total must say when it
   * is not the whole story.
   */
  otherCurrencies: string[];
  byStatus: Array<{ status: string; count: number; amount: string }>;
  lastPaidAt: Date | null;
  /**
   * How these rows were found.
   *
   * `Payment.studentId` is set by the checkout and by the admin's manual
   * payment action, so a current payment is matched by the account LINK. It
   * was never set by the live checkout before Phase 5, so the address is still
   * tried as a fallback — otherwise every payment taken before that fix would
   * disappear from the record it belongs to.
   *
   * A parent who paid from their own address still will not appear unless the
   * payment carries the link, and `unlinkedCount` says how much of the history
   * is resting on the fallback.
   */
  matchedBy: "link-or-email";
  matchedEmail: MaskedValue;
  /**
   * Rows found only by the email fallback, i.e. with no `studentId`.
   *
   * Above zero means part of this history predates the link and is matched on
   * text — which is exactly the history a changed email address would lose.
   */
  unlinkedCount: number;
};

export type PackageRow = {
  id: string;
  subject: string | null;
  curriculum: string | null;
  sessionsTotal: number;
  sessionsUsed: number;
  /** Fixed-scale strings. Counts are numbers; money never is. */
  ratePerSession: string;
  value: string;
  remainingValue: string;
  currency: string;
  status: string;
  startsAt: Date;
  expiresAt: Date | null;
  transferredToId: string | null;
  tutorName: string | null;
};

export type PackagesSection = {
  /** False without `money.view`: a package carries a rate and a value. */
  visible: boolean;
  rows: PackageRow[];
  sessionsRemaining: number;
  /** Money still owed in service, as a fixed-scale string. */
  liability: string;
  currency: string;
  /** Currencies present in `rows` that `liability` excludes. */
  otherCurrencies: string[];
};

export type ThreadRow = {
  id: string;
  status: string;
  permanent: boolean;
  tutor: string;
  messageCount: number;
  unreadFromTutor: number;
  lastMessageAt: Date | null;
  createdAt: Date;
};

export type ThreadsSection = {
  rows: ThreadRow[];
  total: number;
  active: number;
};

export type ReviewRow = {
  id: string;
  tutorName: string;
  tutorId: string;
  rating: number;
  quote: string;
  status: string;
  createdAt: Date;
};

export type ReviewsSection = {
  rows: ReviewRow[];
  /**
   * TutorReview stores a free-text `authorName` and has no student foreign
   * key, so these are matched on the display name. True here means "found by
   * name, not by id" — a namesake can appear and a review left under a
   * different spelling will not.
   */
  matchedByName: true;
  searchedFor: string;
};

export type ConsentRow = {
  id: string;
  kind: string;
  granted: boolean;
  statement: string;
  createdAt: Date;
  revokedAt: Date | null;
  /** The "Given" cell, as checkout reads the row: see `consentGiven`. */
  given: string;
};

/**
 * "Yes" only for a grant the checkout gate counts (`countsAsRecord`), with who
 * gave it; for a parent's agreement it ignores, why. Judged as given, because
 * a withdrawal has its own column. `grantor` is `grantorNames`' label.
 */
function consentGiven(
  row: { kind: string; granted: boolean; statement: string; createdAt: Date; grantedByUserId: string | null; confirmedAt: Date | null },
  grantor: string | null,
  byEmail: boolean,
  at: number,
): string {
  const by = grantor ? `, by ${grantor}` : "";
  if (!row.granted) return `Refused${by}`;
  // Any kind but "parent-for-minor" counts whoever wrote it.
  if (countsAsRecord({ ...row, revokedAt: null }, row.kind as ConsentKind, at)) return `Yes${by}`;
  if (!byEmail) return "No. The student's own tick, which a linked parent or the office has to confirm.";
  return row.confirmedAt
    ? "No. A guardian confirmed the student's email request, which does not clear a paid booking; a linked parent or the office has to give it."
    : "No. Requested by the student by email and not yet confirmed by a parent; a linked parent or the office has to give it.";
}

export type { ActivityRow };

export type AuditRow = {
  id: string;
  action: string;
  actor: string;
  reason: string | null;
  createdAt: Date;
  changedFields: string[];
};

export type Student360 = {
  /** StudentProfile id, or null when the account has no profile row. */
  profileId: string | null;
  userId: string;
  name: string;
  /** The two name columns as stored, for the edit form; `name` is the display label. */
  firstName: string | null;
  lastName: string | null;
  /** When a 30-day deletion window ends, or null when none is scheduled. */
  deletionScheduledFor: Date | null;
  username: string;
  email: MaskedValue;
  accountStatus: string;
  accountType: string | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  deletedAt: Date | null;
  /** True when the viewer reads contact details directly, so panels can skip reveal controls. */
  showContact: boolean;

  profile: Section<StudentProfileSection>;
  families: Section<FamiliesSection>;
  demos: Section<DemosSection>;
  sessions: Section<SessionsSection>;
  payments: Section<PaymentsSection>;
  /**
   * What the student has bought but not yet consumed.
   *
   * The record claimed "no Package model exists" until Phase 5 built one, and
   * then kept claiming it. A package is the other half of a payment: the cash
   * arrived, the service has not been delivered, and the difference is a
   * liability the business owes this student. A money panel that shows only
   * what was received overstates the position.
   */
  packages: Section<PackagesSection>;
  threads: Section<ThreadsSection>;
  reviews: Section<ReviewsSection>;
  consents: Section<ConsentRow[]>;
  activity: Section<ActivityRow[]>;
  audit: Section<{ rows: AuditRow[]; total: number }>;
};

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Sum a set of rows whose amounts are fixed-scale strings.
 *
 * Replaces `decimalToNumber` + `+`. `toMoney` refuses NaN and Infinity rather
 * than quietly contributing zero, which is what the old helper did — a
 * malformed amount silently lowered the total instead of failing.
 */
/**
 * One row's amount, as an exact Decimal.
 *
 * `Payment.amount` is non-nullable, so a null here means "no data for this
 * row" rather than a real figure — zero, which is what the old helper did and
 * what keeps one malformed row from blanking a student's whole payment
 * history behind a section error.
 *
 * Anything else malformed still throws. `decimalToNumber` used to swallow it:
 * a garbage amount became `0` and quietly LOWERED a total that the panel then
 * printed as fact. A total that is wrong without saying so is worse than a
 * panel that admits it could not be built.
 */
function amountOf(value: unknown): Money {
  return value === null || value === undefined ? zero() : toMoney(value);
}

function sumAmounts(rows: Array<{ amount: string }>): Money {
  return rows.reduce((total, row) => add(total, toMoney(row.amount)), zero());
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => String(entry).trim()).filter(Boolean);
}

/** Which columns an audit row actually changed, for a one-line summary. */
function changedFields(before: unknown, after: unknown): string[] {
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === "object" && !Array.isArray(value);
  if (!isRecord(after)) return [];
  if (!isRecord(before)) return Object.keys(after).slice(0, 12);
  // Object.hasOwn, not `before[key]`: an audit payload is JSON out of the
  // database, and a key called "__proto__" would otherwise read
  // Object.prototype and compare as unchanged.
  return Object.keys(after)
    .filter((key) => {
      const had = Object.hasOwn(before, key) ? before[key] : undefined;
      return JSON.stringify(had) !== JSON.stringify(after[key]);
    })
    .slice(0, 12);
}

function reasonOf(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const reason = (metadata as { reason?: unknown }).reason;
  return typeof reason === "string" && reason.trim() ? reason.trim() : null;
}

/**
 * Who made a change, when the User row behind it is gone.
 *
 * `mutate()` writes `actorUsername` onto every audit row's metadata precisely
 * so the trail survives the actor being deleted or renamed, and the `actorId`
 * foreign key is `onDelete: SetNull`.
 */
function actorUsernameOf(metadata: unknown): string {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return "Unknown";
  const username = (metadata as { actorUsername?: unknown }).actorUsername;
  return typeof username === "string" && username.trim() ? username.trim() : "Unknown";
}

/**
 * `consent.record` is written in the transaction that creates its consent row,
 * and Prisma stamps both `createdAt`s from one clock, seconds apart at most.
 */
const SAME_WRITE_MS = 60_000;

/**
 * Where one family's changes are filed, for a member's trail: on the family, on
 * another member's row, on another member's account with the family in the
 * metadata, or on one of the family's consents (families.ts, the student's
 * account page, admin/families/actions.ts). Every branch names entityId, so an
 * AuditLog index finds the rows and the JSON filter only narrows them: the
 * filter alone is a scan of the whole table. The person's own rows are read by
 * their own ids.
 *
 * A current member sees the household's whole trail, rejoined or not, as a
 * student who joined later does. Someone who left sees it up to the day they
 * last left, and none of the household's business after.
 */
function familyTrail(
  family: {
    id: string;
    members: Array<{ id: string; userId: string; leftAt: Date | null }>;
    consents: Array<{ id: string; createdAt: Date }>;
  },
  userId: string,
) {
  const spells = family.members.filter((member) => member.userId === userId);
  if (spells.length === 0) return [];
  const leftAt = spells.some((member) => !member.leftAt)
    ? null
    : new Date(Math.max(...spells.map((member) => member.leftAt?.getTime() ?? 0)));
  const until = leftAt ? { createdAt: { lte: leftAt } } : {};
  const others = family.members.filter((member) => member.userId !== userId);
  const consents = family.consents.filter((consent) => !leftAt || consent.createdAt <= leftAt);
  const inFamily = { metadata: { path: ["familyId"], equals: family.id } };
  return [
    { entityType: "Family", entityId: family.id, ...until },
    ...(others.length > 0
      ? [
          { entityType: "FamilyMember", entityId: { in: others.map((member) => member.id) }, ...until },
          { entityId: { in: [...new Set(others.map((member) => member.userId))] }, ...inFamily, ...until },
        ]
      : []),
    ...(consents.length > 0
      ? [{ entityType: "ConsentRecord", entityId: { in: consents.map((consent) => consent.id) }, ...until }]
      : []),
    // ponytail: families.ts files consent.record on its consent now, found by
    // the id above. Rows written before that have no entityId, so they are
    // matched by time to their consent, on the (entityType, entityId,
    // createdAt) index: one branch per consent. Backfilling their entityId
    // (a migration) retires this.
    ...consents.map((consent) => {
      const at = consent.createdAt.getTime();
      const end = new Date(at + SAME_WRITE_MS);
      return {
        entityType: "ConsentRecord",
        entityId: null,
        createdAt: { gte: new Date(at - SAME_WRITE_MS), lte: leftAt && leftAt < end ? leftAt : end },
        ...inFamily,
      };
    }),
  ];
}

/** A meet card's payload: `{ link, startsAt, minutes }` on Message.meta. */
function meetCard(meta: unknown): { startsAt: Date | null; minutes: number | null; link: boolean } {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
    return { startsAt: null, minutes: null, link: false };
  }
  const record = meta as Record<string, unknown>;
  const rawStart = Object.hasOwn(record, "startsAt") ? record.startsAt : null;
  const startsAt =
    typeof rawStart === "string" || typeof rawStart === "number" ? new Date(rawStart) : null;
  const rawMinutes = Object.hasOwn(record, "minutes") ? Number(record.minutes) : NaN;
  return {
    startsAt: startsAt && !Number.isNaN(startsAt.getTime()) ? startsAt : null,
    minutes: Number.isFinite(rawMinutes) ? rawMinutes : null,
    link: Boolean(Object.hasOwn(record, "link") && record.link),
  };
}

function tally(values: readonly string[]): Array<{ status: string; count: number }> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()]
    .map(([status, count]) => ({ status, count }))
    .sort((a, b) => b.count - a.count);
}

/* -------------------------------------------------------------------------- */
/* The loader                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The whole record for one student, by StudentProfile id or by User id.
 *
 * Both are accepted because the ledger lists StudentProfile rows while almost
 * every related table keys off the login account — and a link built from
 * whichever id the caller happened to hold should not 404.
 *
 * A soft-deleted account is loaded rather than hidden: the point of a recovery
 * window is that somebody can still look at what is about to be lost.
 *
 * `now` is a parameter so nothing here reads the clock during a render.
 */
export async function loadStudent360(
  idOrUserId: string,
  now: Date = new Date(),
): Promise<Student360 | null> {
  const id = idOrUserId?.trim();
  if (!id) return null;

  // The identity row on its own. Every relation below is a separate query, so
  // one failing include cannot take the other ten sections with it — which is
  // exactly what a single `findUnique({ include: ... })` would do.
  const profileRow = await prisma.studentProfile.findFirst({
    where: { OR: [{ id }, { userId: id }] },
    select: {
      id: true,
      userId: true,
      phone: true,
      parentName: true,
      curriculum: true,
      grade: true,
      school: true,
      subjects: true,
      city: true,
      learningModes: true,
      goals: true,
      status: true,
      updatedAt: true,
    },
  });

  const userId = profileRow?.userId ?? id;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      username: true,
      firstName: true,
      lastName: true,
      status: true,
      accountType: true,
      lastLoginAt: true,
      createdAt: true,
      deletedAt: true,
    },
  });

  // No profile AND no account is a 404. A profile without an account should be
  // impossible (the relation is required), so it is treated the same.
  if (!user) return null;

  // Phase14's column, read on its own so a database without it still renders the record.
  const deletionScheduledFor = await prisma.user
    .findUnique({ where: { id: userId }, select: { deletionScheduledFor: true } })
    .then((row) => row?.deletionScheduledFor ?? null)
    .catch((error: unknown) => {
      if (isMissingColumnError(error)) return null;
      throw error;
    });

  const showContact = await canSeeContactDetails();
  // Money is its own capability, enforced on /admin/payments. This record
  // rendered the same amounts behind `people.view` alone.
  const showMoney = await can("money.view");
  const name = personLabel(user);
  const email = user.email;

  const [
    families,
    demos,
    sessions,
    payments,
    packages,
    threads,
    reviews,
    consents,
    activity,
    audit,
  ] = await Promise.all([
    section("Families", async (): Promise<FamiliesSection> => {
      /**
       * Masked before it leaves this module, not after.
       *
       * `familiesForUser` returns a `FamilyView` whose members carry the real
       * name and the real email address — see families.ts, where `label` is
       * `personLabel(member.user)` and `email` is the column itself. Returning
       * that view wholesale put the student's actual address into the page
       * source for a viewer who does not hold the reveal capability, two fields
       * away from an `email` this same record had correctly masked. The reveal
       * log is what makes masking mean anything, and a value nobody had to
       * reveal leaves no trace at all.
       *
       * Masked here rather than in `families.ts` on purpose: that module's other
       * callers render the family console itself, which is gated on
       * `people.view` for a different audience.
       */
      const list = await familiesForUser(userId, now);
      const maskMember = (member: FamilyMemberView): FamilyMemberView => ({
        ...member,
        label: showContact ? member.label : maskName(member.label),
        email: showContact ? member.email : maskEmail(member.email),
      });
      const families = list.map((family) => ({
        ...family,
        // Every roster, `former` included: a guardian who left the family is
        // still a real person with a real address, and the ledger renders that
        // list too. Masking three of the four would have been the same bug.
        members: family.members.map(maskMember),
        current: family.current.map(maskMember),
        former: family.former.map(maskMember),
        payer: family.payer ? maskMember(family.payer) : family.payer,
      }));

      const parents = families.flatMap((family) =>
        family.current
          .filter((member) => normaliseRole(member.role) !== "student" && member.userId !== userId)
          .map((member) => ({
            label: member.label,
            role: member.role,
            isPrimary: member.isPrimary,
            familyName: family.name,
            userId: member.userId,
          })),
      );
      const paying = families.find((family) => family.payer);
      return {
        families,
        parents,
        payer: paying?.payer ? { label: paying.payer.label, familyName: paying.name } : null,
      };
    }),

    section("Demos", async (): Promise<DemosSection> => {
      const [requests, bookings] = await Promise.all([
        prisma.demoRequest.findMany({
          where: { studentId: userId },
          orderBy: [{ preferredAt: "desc" }],
          take: 50,
          select: {
            id: true,
            subject: true,
            preferredAt: true,
            status: true,
            notes: true,
            tutor: { select: { id: true, displayName: true, slug: true } },
          },
        }),
        prisma.demoBooking.findMany({
          where: { studentId: userId },
          orderBy: [{ scheduledAt: "desc" }],
          take: 50,
          select: {
            id: true,
            subject: true,
            scheduledAt: true,
            status: true,
            notes: true,
            meetLink: true,
            tutor: { select: { id: true, firstName: true, lastName: true, username: true } },
          },
        }),
      ]);

      const rows: DemoRow[] = [
        ...requests.map((row) => ({
          id: row.id,
          source: "request" as const,
          subject: row.subject,
          tutor: row.tutor?.displayName ?? "Unknown tutor",
          tutorHref: row.tutor ? `/admin/tutors/${row.tutor.id}` : null,
          at: row.preferredAt,
          status: row.status,
          notes: row.notes,
        })),
        ...bookings.map((row) => ({
          id: row.id,
          source: "booking" as const,
          subject: row.subject,
          tutor: personLabel(row.tutor),
          tutorHref: null,
          at: row.scheduledAt,
          status: row.status,
          notes: row.notes,
        })),
      ].sort((a, b) => b.at.getTime() - a.at.getTime());

      const future = rows
        .filter((row) => row.at.getTime() > now.getTime() && row.status !== "cancelled")
        .map((row) => row.at.getTime());

      return {
        rows: rows.slice(0, 60),
        total: rows.length,
        byStatus: tally(rows.map((row) => row.status)),
        nextAt: future.length > 0 ? new Date(Math.min(...future)) : null,
      };
    }),

    section("Sessions", async (): Promise<SessionsSection> => {
      const [classes, bookings, meets] = await Promise.all([
        // The register: one row per lesson, with this student's attendance
        // mark. Caught on its own so an unmigrated register leaves the demo
        // and meet-card rows standing instead of failing the whole panel.
        prisma.teachingSession
          .findMany({
            where: { studentId: userId },
            orderBy: [{ scheduledAt: "desc" }],
            take: 60,
            select: {
              id: true,
              bookingId: true,
              subject: true,
              scheduledAt: true,
              durationMinutes: true,
              status: true,
              meetLink: true,
              tutor: { select: { id: true, displayName: true } },
              attendance: { where: { userId }, select: { status: true }, take: 1 },
            },
          })
          .catch((error: unknown) => {
            if (isMissingTableError(error)) return null;
            throw error;
          }),
        prisma.demoBooking.findMany({
          where: { studentId: userId, status: { in: ["confirmed", "completed", "cancelled"] } },
          orderBy: [{ scheduledAt: "desc" }],
          take: 60,
          select: {
            id: true,
            subject: true,
            scheduledAt: true,
            status: true,
            meetLink: true,
            tutor: { select: { firstName: true, lastName: true, username: true } },
          },
        }),
        // Meet cards are the only record of a class arranged inside a thread:
        // the tutor sends one with { link, startsAt, minutes } on Message.meta.
        prisma.message.findMany({
          where: {
            kind: "meet",
            deletedAt: null,
            conversation: { studentId: userId },
          },
          orderBy: [{ createdAt: "desc" }],
          take: 60,
          select: {
            id: true,
            meta: true,
            createdAt: true,
            conversation: {
              select: { tutor: { select: { firstName: true, lastName: true, username: true } } },
            },
          },
        }),
      ]);

      // A booking that became a class is the class now; listing both would
      // count one lesson twice.
      const becameClass = new Set((classes ?? []).map((row) => row.bookingId).filter(Boolean));
      const rows: SessionRow[] = [
        ...(classes ?? []).map((row) => ({
          id: row.id,
          source: "class" as const,
          tutor: row.tutor.displayName,
          tutorHref: `/admin/tutors/${row.tutor.id}`,
          subject: row.subject,
          startsAt: row.scheduledAt,
          minutes: row.durationMinutes,
          status: row.status,
          hasLink: Boolean(row.meetLink),
          attendance: row.attendance[0]?.status ?? null,
        })),
        ...bookings
          .filter((row) => !becameClass.has(row.id))
          .map((row) => ({
            id: row.id,
            source: "demo" as const,
            tutor: personLabel(row.tutor),
            tutorHref: null,
            subject: row.subject,
            startsAt: row.scheduledAt,
            minutes: null,
            status: String(row.status),
            hasLink: Boolean(row.meetLink),
            attendance: null,
          })),
        ...meets.map((row) => {
          const card = meetCard(row.meta);
          return {
            id: row.id,
            source: "meet" as const,
            tutor: personLabel(row.conversation?.tutor ?? null),
            tutorHref: null,
            subject: null,
            // A malformed card falls back to when it was sent, so the row keeps
            // a position in the timeline instead of sorting to 1970.
            startsAt: card.startsAt ?? row.createdAt,
            minutes: card.minutes,
            status: card.startsAt && card.startsAt.getTime() > now.getTime() ? "scheduled" : "held",
            hasLink: card.link,
            attendance: null,
          };
        }),
      ].sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime());

      const delivered = rows.filter((row) => row.status === "completed" || row.status === "held").length;
      const scheduled = rows.filter(
        (row) => row.status === "scheduled" || row.status === "confirmed",
      ).length;

      return {
        rows: rows.slice(0, 60),
        delivered,
        scheduled,
        cancelled: rows.filter((row) => row.status === "cancelled").length,
        /**
         * The most recent session that has already STARTED.
         *
         * `rows` is ordered `startsAt desc`, so `rows[0]` is the NEXT session
         * whenever one is scheduled — a field called `lastAt` holding a date in
         * the future is the opposite of what its name promises, and the first
         * caller to render it would have shown tomorrow as the last lesson.
         */
        lastAt: rows.find((row) => row.startsAt <= now)?.startsAt ?? null,
        ledgerTracked: classes !== null,
      };
    }),

    section("Payments", async (): Promise<PaymentsSection> => {
      // Matched on the address, because Payment has no userId column. An
      // account with no email would otherwise match every row whose
      // customerEmail is empty, so that case returns nothing instead.
      //
      // `showMoney` short-circuits ahead of that: without `money.view` the
      // query does not run, so no amount reaches this process.
      const rows = showMoney
        ? await prisma.payment.findMany({
            /**
             * The link first, the address only as a fallback.
             *
             * `studentId` is indexed; the email match is a case-insensitive
             * text comparison. Matching on the link alone would hide every
             * payment taken before the checkout started setting it, and
             * matching on the address alone is what this column exists to
             * replace — so both, with `unlinkedCount` reporting how many
             * needed the fallback.
             *
             * No longer gated on the account having an email: a linked
             * payment is found without one.
             */
            where: {
              OR: [
                { studentId: userId },
                ...(email ? [{ customerEmail: { equals: email, mode: "insensitive" as const } }] : []),
              ],
            },
            orderBy: [{ createdAt: "desc" }],
            take: 100,
            select: {
              id: true,
              orderId: true,
              status: true,
              amount: true,
              currency: true,
              tutorName: true,
              note: true,
              paidAt: true,
              createdAt: true,
              // Not shown; counted, to report how much of the history is
              // resting on the email fallback.
              studentId: true,
            },
          })
        : [];

      const mapped: PaymentRow[] = rows.map((row) => ({
        id: row.id,
        orderId: row.orderId,
        status: String(row.status),
        amount: toStored(amountOf(row.amount)),
        currency: row.currency || "INR",
        tutorName: row.tutorName,
        note: row.note,
        paidAt: row.paidAt,
        createdAt: row.createdAt,
      }));

      // Chosen once, so the label and the arithmetic below cannot disagree.
      const currency = mapped[0]?.currency ?? "INR";

      const byStatus = new Map<string, { count: number; amount: Money }>();
      for (const row of mapped) {
        const entry = byStatus.get(row.status) ?? { count: 0, amount: zero() };
        entry.count += 1;
        entry.amount = add(entry.amount, toMoney(row.amount));
        byStatus.set(row.status, entry);
      }

      const paid = mapped.filter((row) => row.status === "paid");
      const pending = mapped.filter(
        (row) => row.status === "pending" && row.currency === currency,
      );
      const pendingSum = sumAmounts(pending);

      return {
        visible: showMoney,
        rows: mapped,
        // The first row's currency, not a hardcoded "INR": a student who paid
        // in AED must not have their total relabelled as rupees.
        currency,
        /**
         * Summed only over rows in the currency being displayed.
         *
         * The label was already being chosen from the first row, but the
         * arithmetic added every row regardless — so a student with one INR
         * order and one AED order had the two numbers added together and
         * printed under a single symbol. Not hypothetical: the UAE pages take
         * payment in AED against the same account model.
         *
         * `otherCurrencies` says so out loud rather than letting a total that
         * silently excludes rows read as the whole history.
         */
        paidTotal: toStored(sumAmounts(paid.filter((row) => row.currency === currency))),
        pendingTotal: toStored(pendingSum),
        hasPending: pendingSum.greaterThan(0),
        otherCurrencies: [...new Set(mapped.map((row) => row.currency))].filter(
          (code) => code !== currency,
        ),
        byStatus: [...byStatus.entries()].map(([status, entry]) => ({
          status,
          count: entry.count,
          amount: toStored(entry.amount),
        })),
        // `max(paidAt)`, not `paid.find(...)`. `mapped` is ordered `createdAt
        // desc`, so the first paid row is the most recently CREATED one: an
        // order raised on the 1st and settled on the 10th loses to one raised
        // on the 5th and settled on the 6th, and the panel then prints the 6th
        // as "last paid".
        lastPaidAt: paid.reduce<Date | null>(
          (latest, row) => (row.paidAt && (!latest || row.paidAt > latest) ? row.paidAt : latest),
          null,
        ),
        matchedBy: "link-or-email",
        matchedEmail: masked("email", email, showContact),
        unlinkedCount: rows.filter((row) => !row.studentId).length,
      };
    }),

    /**
     * Sessions bought and not yet delivered.
     *
     * Position four, matching `packages` in the destructure above. Inserting a
     * loader at one index and reading it at another silently shifts every
     * section after it onto the wrong data, and nothing fails — the panels
     * just show somebody else's answer.
     */
    section("Packages", async (): Promise<PackagesSection> => {
      const empty = {
        rows: [] as PackageRow[],
        sessionsRemaining: 0,
        liability: "0.00",
        currency: "INR",
        otherCurrencies: [] as string[],
      };
      // Same gate as payments: a package carries a rate and a value, so the
      // query does not run without `money.view` and no amount reaches this
      // process.
      if (!showMoney) return { visible: false, ...empty };

      const rows = await prisma.tuitionPackage.findMany({
        where: { studentId: userId },
        orderBy: [{ startsAt: "desc" }, { id: "asc" }],
        take: 100,
        select: {
          id: true,
          subject: true,
          curriculum: true,
          sessionsTotal: true,
          sessionsUsed: true,
          ratePerSession: true,
          currency: true,
          status: true,
          startsAt: true,
          expiresAt: true,
          transferredToId: true,
          // Named column: the Tutor row carries far more than a name.
          tutor: { select: { displayName: true } },
        },
      });

      const mapped: PackageRow[] = rows.map((row) => {
        const rate = toMoney(row.ratePerSession);
        // Counts are numbers; only the money is Decimal. `sessionsUsed` is
        // never decremented, but clamp anyway — a correction could overshoot,
        // and a negative remainder would read as the business being OWED
        // service by the student.
        const remaining = Math.max(0, row.sessionsTotal - row.sessionsUsed);
        return {
          id: row.id,
          subject: row.subject,
          curriculum: row.curriculum,
          sessionsTotal: row.sessionsTotal,
          sessionsUsed: row.sessionsUsed,
          ratePerSession: toStored(rate),
          value: toStored(multiply(rate, row.sessionsTotal)),
          remainingValue: toStored(multiply(rate, remaining)),
          currency: row.currency || "INR",
          status: row.status,
          startsAt: row.startsAt,
          expiresAt: row.expiresAt,
          transferredToId: row.transferredToId,
          tutorName: row.tutor?.displayName ?? null,
        };
      });

      const currency = mapped[0]?.currency ?? "INR";
      /**
       * Only `active` packages are a liability, and only in the currency
       * being labelled.
       *
       * A cancelled or transferred package owes nothing — the transfer chain
       * moved the obligation to another row, and counting both would book the
       * same debt twice. An exhausted one has been fully delivered.
       */
      const live = mapped.filter((row) => row.status === "active" && row.currency === currency);

      return {
        visible: true,
        rows: mapped,
        sessionsRemaining: live.reduce(
          (count, row) => count + Math.max(0, row.sessionsTotal - row.sessionsUsed),
          0,
        ),
        liability: toStored(
          live.reduce((total, row) => add(total, toMoney(row.remainingValue)), zero()),
        ),
        currency,
        otherCurrencies: [...new Set(mapped.map((row) => row.currency))].filter(
          (code) => code !== currency,
        ),
      };
    }),

    section("Conversations", async (): Promise<ThreadsSection> => {
      const rows = await prisma.conversation.findMany({
        where: { studentId: userId },
        orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
        // Counted separately below, so the figures stay right past this cap.
        take: 50,
        select: {
          id: true,
          status: true,
          permanent: true,
          lastMessageAt: true,
          createdAt: true,
          tutorId: true,
          tutor: { select: { firstName: true, lastName: true, username: true } },
          _count: { select: { messages: true } },
        },
      });

      // Counted across ALL threads, not the page above. Grouped into one query
      // rather than two counts, so the cap costs nothing extra.
      const totals = await prisma.conversation.groupBy({
        by: ["status"],
        where: { studentId: userId },
        _count: { _all: true },
      });
      const threadTotal = totals.reduce((sum, entry) => sum + entry._count._all, 0);
      const threadActive = totals.find((entry) => entry.status === "active")?._count._all ?? 0;

      // One grouped count rather than N queries: unread is "sent by the tutor,
      // not yet read", which the student's own inbox counts the same way.
      const unread = await prisma.message.groupBy({
        by: ["conversationId"],
        where: {
          conversationId: { in: rows.map((row) => row.id) },
          readAt: null,
          deletedAt: null,
          senderId: { not: userId },
        },
        _count: { _all: true },
      });
      const unreadByThread = new Map(unread.map((row) => [row.conversationId, row._count._all]));

      return {
        rows: rows.map((row) => ({
          id: row.id,
          status: row.status,
          permanent: row.permanent,
          tutor: personLabel(row.tutor),
          messageCount: row._count.messages,
          unreadFromTutor: unreadByThread.get(row.id) ?? 0,
          lastMessageAt: row.lastMessageAt,
          createdAt: row.createdAt,
        })),
        // A separate count, not `rows.length`: with a cap of 50 the latter says
        // "50 threads" however many there are, and the panel then under-reports
        // a student with 60. The tutor module already counts separately; this
        // one did not, and `audit.total` here does — so it was inconsistent
        // with both its sibling and itself.
        total: threadTotal,
        active: threadActive,
      };
    }),

    section("Reviews", async (): Promise<ReviewsSection> => {
      // TutorReview has no student foreign key — `authorName` is free text — so
      // this is a name match and is labelled as one in the panel. An empty or
      // one-character name is not searched at all: "A" would match half the
      // table and present strangers' reviews as this student's.
      if (name.trim().length < 3) {
        return { rows: [], matchedByName: true, searchedFor: name };
      }
      const rows = await prisma.tutorReview.findMany({
        where: { authorName: { equals: name.trim(), mode: "insensitive" } },
        orderBy: [{ createdAt: "desc" }],
        take: 25,
        select: {
          id: true,
          rating: true,
          quote: true,
          status: true,
          createdAt: true,
          tutor: { select: { id: true, displayName: true } },
        },
      });
      return {
        rows: rows.map((row) => ({
          id: row.id,
          tutorName: row.tutor?.displayName ?? "Unknown tutor",
          tutorId: row.tutor?.id ?? "",
          rating: row.rating,
          quote: row.quote,
          status: String(row.status),
          createdAt: row.createdAt,
        })),
        matchedByName: true,
        searchedFor: name.trim(),
      };
    }),

    section("Consent", async (): Promise<ConsentRow[]> => {
      const rows = await prisma.consentRecord.findMany({
        where: { userId },
        orderBy: [{ createdAt: "desc" }],
        take: 50,
        select: {
          id: true,
          kind: true,
          granted: true,
          statement: true,
          createdAt: true,
          revokedAt: true,
          grantedByUserId: true,
          confirmedAt: true,
        },
      });
      // A parental grant nobody signed is either a guardian-email request or
      // the student's own tick. Told apart by id, so the token hash is matched
      // in the database and never selected.
      const unsigned = rows.filter((row) => row.kind === "parent-for-minor" && row.granted && !row.grantedByUserId?.trim());
      const [emailed, grantor] = await Promise.all([
        unsigned.length > 0
          ? prisma.consentRecord.findMany({
              where: { id: { in: unsigned.map((row) => row.id) }, confirmTokenHash: { not: null } },
              select: { id: true },
            })
          : [],
        grantorNames(rows.map((row) => row.grantedByUserId), showContact ? undefined : maskName),
      ]);
      const byEmail = new Set(emailed.map((row) => row.id));
      return rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        granted: row.granted,
        statement: row.statement,
        createdAt: row.createdAt,
        revokedAt: row.revokedAt,
        given: consentGiven(row, grantor(row.grantedByUserId), byEmail.has(row.id), now.getTime()),
      }));
    }),

    section("Activity", async (): Promise<ActivityRow[]> => {
      const ids = [userId, ...(profileRow ? [profileRow.id] : [])];
      const rows = await prisma.activityLog.findMany({
        where: { entityId: { in: ids } },
        orderBy: [{ createdAt: "desc" }],
        take: 30,
        select: { id: true, path: true, createdAt: true, userId: true },
      });
      return withViewers(rows);
    }),

    section("The audit trail", async (): Promise<{ rows: AuditRow[]; total: number }> => {
      // An assignment, top-up or transfer is audited against the package's own
      // id. Ids only, behind the same `money.view` gate as the packages panel.
      // A family change is read for every family this person is or was in
      // (`familyTrail`), so it shows on each student it covers. Their own
      // memberships are theirs, like their account: a removal filed on one
      // shows after they left. No Family table yet: no family rows to find.
      const [packages, households] = await Promise.all([
        showMoney ? prisma.tuitionPackage.findMany({ where: { studentId: userId }, select: { id: true } }) : [],
        prisma.family
          .findMany({
            where: { members: { some: { userId } } },
            select: {
              id: true,
              members: { select: { id: true, userId: true, leftAt: true } },
              consents: { select: { id: true, createdAt: true } },
            },
          })
          .catch((error: unknown) => {
            if (isMissingTableError(error)) return [];
            throw error;
          }),
      ]);
      const memberships = households.flatMap((family) => family.members.filter((member) => member.userId === userId));
      const ids = [
        userId,
        ...(profileRow ? [profileRow.id] : []),
        ...packages.map((row) => row.id),
        ...memberships.map((member) => member.id),
      ];
      const where = { OR: [{ entityId: { in: ids } }, ...households.flatMap((family) => familyTrail(family, userId))] };
      const [rows, total] = await Promise.all([
        prisma.auditLog.findMany({
          where,
          orderBy: [{ createdAt: "desc" }],
          take: 40,
          select: {
            id: true,
            action: true,
            entityType: true,
            metadata: true,
            beforeJson: true,
            afterJson: true,
            createdAt: true,
            actor: { select: { firstName: true, lastName: true, username: true } },
          },
        }),
        prisma.auditLog.count({ where }),
      ]);
      return {
        rows: rows.map((row) => ({
          id: row.id,
          action: row.action,
          // The actor's own name, or the username the audit row recorded at the
          // time — a staff member can be deleted or renamed since, and the
          // actorId foreign key is SetNull.
          actor: row.actor ? personLabel(row.actor) : actorUsernameOf(row.metadata),
          reason: reasonOf(row.metadata),
          createdAt: row.createdAt,
          // Without money.view a top-up's `ratePerSession` change is not even
          // named: the summary lists the fields money-fields.ts does not hold.
          changedFields: showMoney
            ? changedFields(row.beforeJson, row.afterJson)
            : changedFields(redactMoney(row.beforeJson, row.entityType), redactMoney(row.afterJson, row.entityType)),
        })),
        total,
      };
    }),
  ]);

  const profile: Section<StudentProfileSection> = {
    ok: true,
    data: {
      present: Boolean(profileRow),
      phone: masked("phone", profileRow?.phone, showContact),
      parentName: masked("name", profileRow?.parentName, showContact),
      curriculum: profileRow?.curriculum ?? null,
      grade: profileRow?.grade ?? null,
      school: profileRow?.school ?? null,
      subjects: stringList(profileRow?.subjects),
      city: profileRow?.city ?? null,
      learningModes: stringList(profileRow?.learningModes),
      goals: profileRow?.goals ?? null,
      status: profileRow?.status ?? "no-profile",
      updatedAt: profileRow?.updatedAt ?? null,
    },
  };

  return {
    profileId: profileRow?.id ?? null,
    userId,
    name,
    firstName: user.firstName,
    lastName: user.lastName,
    deletionScheduledFor,
    username: user.username,
    email: masked("email", email, showContact),
    accountStatus: String(user.status),
    accountType: user.accountType,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
    deletedAt: user.deletedAt,
    showContact,
    profile,
    families,
    demos,
    sessions,
    payments,
    packages,
    threads,
    reviews,
    consents,
    activity,
    audit,
  };
}
