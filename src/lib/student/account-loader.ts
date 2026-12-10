import "server-only";

import { prisma } from "@/lib/db";
import {
  childSwitcher,
  inviteState,
  membershipState,
  parentScope,
  sanitiseParentPermissions,
  type ChildOption,
  type FamilyRow,
  type InviteState,
  type MembershipState,
  type ParentInviteChannel,
  type ParentScope,
  type ParentScopeKey,
} from "@/lib/student/family";
import { isMissingSchema } from "@/lib/student/payments";
import {
  consentState,
  dataExportManifest,
  deletionPlan,
  type ConsentState,
  type ConsentStatus,
  type DataExportManifest,
  type DeletionPlan,
  type ExportSectionKey,
} from "@/lib/student/privacy";

/**
 * What the Account page may show about a household, and about the viewer's own
 * data (studentplan.md Phase S6).
 *
 * Shaped after `payments.ts`, which is this surface's reference loader: one
 * `import "server-only"`, reads in parallel, a missing table caught **by code**
 * and reported as a degraded result rather than thrown, and nothing formatted
 * here that a view should format in the viewer's own zone.
 *
 * ## Why every rule lives in `family.ts` and not here
 *
 * This file does no deciding. `childSwitcher` and `parentScope` are pure,
 * exhaustively tested, and deny by default; a copy of their logic written
 * against Prisma rows would be a second, untested security boundary that can
 * disagree with the first. So the reads happen here and the verdicts happen
 * there — including the one that matters, which is a parent of a *different*
 * child opening this page.
 *
 * ## The one thing enforced here rather than there
 *
 * A refused child is answered with **nothing**: not a name, not a household,
 * not an avatar. `parentScope` returns a verdict list, and a view that received
 * the child's name alongside a list of denials would already have leaked the
 * only fact worth protecting. So `resolveChild` below drops the whole option
 * when the verdict grants no scope, and the page learns only that a child was
 * asked for and refused.
 *
 * ## Permissions are now a stored fact
 *
 * `FamilyMember.permissions` exists (migration `student/001`), so `parentScope`
 * is handed what was actually granted to THIS member rather than the `null`
 * that used to stand in for a missing column.
 *
 * Null still means something, and it is not "nothing": it means no explicit
 * grant was ever made, which `sanitiseParentPermissions` narrows to `{}` — the
 * always-on scopes only. That is the same deny-by-default answer as before, so
 * every existing row keeps exactly the access it had. What changes is that a
 * NARROWER or WIDER grant can now be expressed at all, which is what a
 * `ParentInvite` carries and what `/family/accept/[token]` copies onto the
 * membership it creates. This loader reads the invites back out, so the panel
 * can show what is outstanding and withdraw it.
 *
 * `{}` and `null` are deliberately not collapsed: "granted nothing optional"
 * and "never asked" look the same to a user and are different to an auditor.
 */

export type HouseholdMember = {
  userId: string;
  /** `null` when no name is on the account. Never substituted with an email. */
  name: string | null;
  avatarUrl: string | null;
  /** Free text in the schema: "parent" | "student" | "guardian", lower-cased. */
  role: string;
  isPrimary: boolean;
  state: MembershipState;
  isYou: boolean;
  /** The optional scopes this member holds (`sanitiseParentPermissions`), so
   *  the student's "change what they see" form starts from the truth. */
  grants: readonly ParentScopeKey[];
};

export type Household = {
  familyId: string;
  familyName: string;
  members: readonly HouseholdMember[];
};

/**
 * One outstanding invite, as the panel may show it.
 *
 * Deliberately NOT a `ParentInvite`: that type carries the `token`, and the
 * token is the whole of the credential. This object crosses to a React tree
 * that is serialised into the page, so an invite link would be sitting in the
 * HTML of the account page of anybody who happened to be looking over a
 * shoulder. The id is enough to revoke by.
 */
export type ParentInviteSummary = {
  id: string;
  channel: ParentInviteChannel;
  /** Normalised on the way in, so this is what the comparison on accept uses
   *  and not whatever was typed. Shown back to the student who sent it. */
  to: string;
  state: InviteState;
  createdAt: number;
  expiresAt: number;
  /** The OPTIONAL scopes this link carries. The always-on ones are not listed:
   *  a parent gets them whatever the invite said, so printing them here would
   *  suggest the student had chosen them. */
  grants: readonly ParentScopeKey[];
};

export type StudentAccount = {
  /** `Family` / `FamilyMember` are readable. */
  migrated: boolean;
  /** `ConsentRecord` is readable. Tracked apart, so one missing table does not
   *  blank a section that is fine. */
  consentsMigrated: boolean;
  /** `ParentInvite` is readable. Tracked apart for the same reason: an invite
   *  panel that cannot read its table must say so rather than render "no
   *  invites", which is the same sentence as "you never sent one". */
  invitesMigrated: boolean;
  /**
   * The invites still worth a decision — pending, expired, or undateable.
   *
   * Accepted ones are left out because they are already on screen as a member
   * of the household, and revoked ones because the student has withdrawn them;
   * both would be a second row saying what another row says better.
   */
  invites: readonly ParentInviteSummary[];
  /** The children this viewer may switch between. Empty for a student. */
  children: readonly ChildOption[];
  /** Set only when the viewer is a parent and the child was allowed. */
  viewingAs: { studentId: string; childName: string | null; familyName: string } | null;
  /** The verdict behind `viewingAs`, for the page's "what you can see" list.
   *  `null` when the viewer is looking at their own record. */
  scope: ParentScope | null;
  /** A child was asked for and refused. Deliberately carries no id and no
   *  name: see the note above. */
  refusedChild: boolean;
  households: readonly Household[];
  /** Always the VIEWER's own. A parent cannot download a child's archive or
   *  delete a child's account from this page, so these are never re-keyed to
   *  the child — the narrowest reading is the only safe one. */
  consents: ConsentState;
  /** The CHILD's parent-for-minor agreement, when a parent is viewing one —
   *  the one consent a linked parent gives from here. Null otherwise. */
  childConsent: ConsentStatus | null;
  dataExport: DataExportManifest;
  deletion: DeletionPlan;
};

/**
 * Run one read, and hand back the fallback when its table or column is not
 * there. Each group passes its own flag, so an unmigrated `ConsentRecord`
 * leaves the family roster on screen — a bare `Promise.all` would take the
 * whole page down for one missing table, which is the failure this repo has
 * already been bitten by on the console.
 *
 * Only "that does not exist" degrades. A connection failure, a timeout or a
 * constraint keeps throwing, because an empty privacy page for a database that
 * is merely DOWN tells a student we hold nothing about them.
 */
async function soft<T>(run: () => Promise<T>, fallback: T, flag: { missing: boolean }): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isMissingSchema(error)) {
      flag.missing = true;
      return fallback;
    }
    throw error;
  }
}

const displayName = (user: { firstName: string | null; lastName: string | null } | null): string | null => {
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim();
  return name ? name : null;
};

/** The export sections this loader can count today. The rest stay uncounted,
 *  which `dataExportManifest` treats as "include it" and never as "empty" —
 *  printing "nothing recorded" over data we did not count reads as data loss. */
type CountedSection = Extract<
  ExportSectionKey,
  "classes" | "attendance" | "money" | "family" | "consents" | "notifications" | "reviews"
>;

async function exportCounts(viewerId: string): Promise<Partial<Record<CountedSection, number>>> {
  // One flag, discarded: a count that cannot be taken is `null` in the
  // manifest, which is already the honest answer, and it must not be allowed
  // to mark the family section as unmigrated.
  const flag = { missing: false };
  const counted = await soft<number[] | null>(
    () =>
      Promise.all([
        prisma.teachingSession.count({ where: { studentId: viewerId } }),
        prisma.attendance.count({ where: { userId: viewerId, role: "student" } }),
        prisma.payment.count({ where: { studentId: viewerId } }),
        prisma.familyMember.count({ where: { userId: viewerId } }),
        prisma.consentRecord.count({ where: { userId: viewerId } }),
        prisma.notification.count({ where: { userId: viewerId } }),
        prisma.tutorReview.count({ where: { authorUserId: viewerId } }),
      ]),
    null,
    flag,
  );
  if (!counted) return {};

  const [classes, attendance, money, family, consents, notifications, reviews] = counted;
  return { classes, attendance, money, family, consents, notifications, reviews };
}

/**
 * Which child, if any, this viewer is looking at — and nothing when the answer
 * is no.
 *
 * `childSwitcher` has already restricted `children` to families where the
 * viewer holds an active parent or guardian membership, so a foreign child is
 * absent from it and `find` refuses by itself. `parentScope` then runs anyway
 * rather than being skipped as redundant: it is the function with the rules in
 * it, it re-checks household, identity, role and membership in that order, and
 * a scope that grants nothing is treated exactly like a child who was never
 * ours.
 */
function resolveChild(
  viewerId: string,
  requested: string | null,
  children: readonly ChildOption[],
  families: readonly FamilyRow[],
  now: Date,
): { viewingAs: StudentAccount["viewingAs"]; scope: ParentScope | null; refusedChild: boolean } {
  const wanted = requested?.trim();
  if (!wanted) return { viewingAs: null, scope: null, refusedChild: false };

  const refused = { viewingAs: null, scope: null, refusedChild: true } as const;

  const option = children.find((child) => child.studentId === wanted);
  if (!option) return refused;

  const family = families.find((row) => row.id === option.familyId);
  /**
   * The viewer's membership **that is in force**, not merely the first one.
   *
   * A family is dated rather than deleted, so a parent who left and rejoined
   * has two rows and the earliest is the ended one. Picking that one would
   * hand `parentScope` a stale membership and lock a legitimate parent out of
   * their own child's page. The fallback keeps deny-by-default intact:
   * `parentScope` re-checks household, identity, role and dates on whatever
   * row it is given, so a viewer with only an ended row is still refused —
   * by the rules, not by this `find`.
   */
  const parent =
    family?.members.find((member) => member.userId === viewerId && membershipState(member, now) === "active") ??
    family?.members.find((member) => member.userId === viewerId);
  if (!parent) return refused;

  const scope = parentScope(
    { userId: option.studentId, familyId: option.familyId },
    parent,
    /**
     * What this member was actually granted.
     *
     * Read from the membership row that is IN FORCE, selected just above —
     * not from the first row found. A parent who left and rejoined has two
     * rows, and reading permissions off the ended one would either restore
     * access that was withdrawn or withhold access that was re-granted.
     */
    parent.permissions ?? null,
    now,
  );
  if (scope.allowed.length === 0) return refused;

  return {
    viewingAs: { studentId: option.studentId, childName: option.name, familyName: option.familyName },
    scope,
    refusedChild: false,
  };
}

/**
 * @param viewerId   the signed-in account. Every read is keyed to it.
 * @param childId    the `?child=` the page was asked for, or `null`.
 * @param now        passed in, never read from the clock here, so the page and
 *                   the loader agree on one instant and a test can fix it.
 */
export async function loadStudentAccount(
  viewerId: string,
  childId: string | null,
  now: Date,
): Promise<StudentAccount> {
  const familyFlag = { missing: false };
  const consentFlag = { missing: false };
  const inviteFlag = { missing: false };

  const [memberships, consentRows, inviteRows, counts] = await Promise.all([
    soft(
      () =>
        prisma.familyMember.findMany({
          // Not filtered to `leftAt: null`. `membershipState` decides what is
          // in force, and a household a student has left should read as
          // "ended" rather than vanish — the schema dates memberships instead
          // of deleting them precisely so that stays explainable.
          where: { userId: viewerId },
          select: { familyId: true },
          take: 20,
        }),
      [],
      familyFlag,
    ),
    soft(
      () =>
        prisma.consentRecord.findMany({
          where: { userId: viewerId },
          select: { kind: true, granted: true, statement: true, createdAt: true, revokedAt: true, grantedByUserId: true },
          orderBy: { createdAt: "desc" },
          take: 100,
        }),
      [],
      consentFlag,
    ),
    soft(
      () =>
        prisma.parentInvite.findMany({
          // Keyed on the child the invite is ABOUT, which is the account this
          // page belongs to. Only the student can send one (`householdFor` in
          // the account actions refuses a parent), so this is also every
          // invite they sent, each listed here for them to withdraw.
          where: { studentId: viewerId },
          select: {
            id: true,
            channel: true,
            to: true,
            permissions: true,
            createdAt: true,
            expiresAt: true,
            acceptedAt: true,
            revokedAt: true,
          },
          orderBy: { createdAt: "desc" },
          take: 20,
        }),
      [],
      inviteFlag,
    ),
    exportCounts(viewerId),
  ]);

  const familyIds = [...new Set(memberships.map((row) => row.familyId))];
  const rows = familyIds.length
    ? await soft(
        () =>
          prisma.family.findMany({
            where: { id: { in: familyIds } },
            select: {
              id: true,
              name: true,
              members: {
                select: {
                  familyId: true,
                  userId: true,
                  role: true,
                  isPrimary: true,
                  permissions: true,
                  joinedAt: true,
                  leftAt: true,
                  user: { select: { firstName: true, lastName: true, avatarUrl: true } },
                },
                orderBy: { joinedAt: "asc" },
              },
            },
            take: 10,
          }),
        [],
        familyFlag,
      )
    : [];

  const families: FamilyRow[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    members: row.members.map((member) => ({
      familyId: member.familyId,
      userId: member.userId,
      role: member.role,
      isPrimary: member.isPrimary,
      /**
       * Straight through as `unknown`. It is a Json column, so it can hold
       * anything an older release or a bad write put there —
       * `sanitiseParentPermissions` is the only thing allowed to decide what
       * any of it means, and it accepts exactly `true` on a known optional
       * scope and discards the rest.
       */
      permissions: member.permissions as Readonly<Record<string, unknown>> | null,
      joinedAt: member.joinedAt,
      leftAt: member.leftAt,
      displayName: displayName(member.user),
      avatarUrl: member.user?.avatarUrl ?? null,
    })),
  }));

  const children = childSwitcher(families, { userId: viewerId }, now);
  const { viewingAs, scope, refusedChild } = resolveChild(viewerId, childId, children, families, now);

  // Read only once `resolveChild` has allowed the child: a refused id reads nothing.
  const childConsentRows = viewingAs
    ? await soft(
        () =>
          prisma.consentRecord.findMany({
            where: { userId: viewingAs.studentId, kind: "parent-for-minor" },
            select: { kind: true, granted: true, statement: true, createdAt: true, revokedAt: true, grantedByUserId: true },
            orderBy: { createdAt: "desc" },
            take: 50,
          }),
        [],
        consentFlag,
      )
    : null;

  /**
   * The invites still worth a decision.
   *
   * `inviteState` decides, not a `where` clause: the precedence between used,
   * revoked and expired is a rule with a reason attached, and expressing it as
   * SQL would be a second copy of it that the accept route could disagree with.
   * So the query is keyed on the student and the state is asked here, against
   * the same `now` the rest of the page uses.
   */
  const invites: ParentInviteSummary[] = inviteRows.flatMap((row) => {
    // `channel` is a free String column. A row that is neither of the two
    // channels can never be accepted — `acceptInvite` calls it `bad-invite` —
    // so listing it as "pending" would promise a link that cannot work.
    if (row.channel !== "email" && row.channel !== "phone") return [];
    const state = inviteState(row, now);
    if (state === "accepted" || state === "revoked") return [];
    const channel: ParentInviteChannel = row.channel;
    return [
      {
        id: row.id,
        channel,
        to: row.to,
        state,
        createdAt: row.createdAt.getTime(),
        expiresAt: row.expiresAt.getTime(),
        grants: Object.keys(
          sanitiseParentPermissions(row.permissions as Readonly<Record<string, unknown>> | null),
        ) as ParentScopeKey[],
      },
    ];
  });

  return {
    migrated: !familyFlag.missing,
    consentsMigrated: !consentFlag.missing,
    invitesMigrated: !inviteFlag.missing,
    invites,
    children,
    viewingAs,
    scope,
    refusedChild,
    households: families.map((family) => ({
      familyId: family.id,
      familyName: family.name,
      members: family.members.map((member) => ({
        userId: member.userId,
        name: member.displayName ?? null,
        avatarUrl: member.avatarUrl ?? null,
        role: member.role.trim().toLowerCase(),
        isPrimary: member.isPrimary === true,
        state: membershipState(member, now),
        isYou: member.userId === viewerId,
        grants: Object.keys(sanitiseParentPermissions(member.permissions ?? null)) as ParentScopeKey[],
      })),
    })),
    consents: consentState(consentRows, now),
    childConsent: childConsentRows
      ? (consentState(childConsentRows, now).consents.find((c) => c.kind === "parent-for-minor") ?? null)
      : null,
    dataExport: dataExportManifest({ studentId: viewerId, counts }, now),
    deletion: deletionPlan({ studentId: viewerId }, now),
  };
}

export type StudentDevice = {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
  revoked: boolean;
};

/**
 * The viewer's own live sign-ins, newest first — the same read as the tutor
 * device list. Always the viewer's: a parent looking at a child sees their own
 * devices. `null` when the Session table cannot be read.
 */
export async function loadStudentDevices(viewerId: string, now: Date): Promise<StudentDevice[] | null> {
  const flag = { missing: false };
  const rows = await soft(
    () =>
      prisma.session.findMany({
        where: { userId: viewerId, expiresAt: { gte: now } },
        orderBy: { createdAt: "desc" },
        take: 25,
        select: { id: true, ipAddress: true, userAgent: true, createdAt: true, revokedAt: true },
      }),
    [],
    flag,
  );
  if (flag.missing) return null;
  return rows.map(({ revokedAt, ...row }) => ({ ...row, revoked: revokedAt !== null }));
}
