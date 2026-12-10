import "server-only";

import { randomBytes } from "node:crypto";

import { Prisma } from "@prisma/client";

import { orLegacy } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db-errors";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { normaliseRole, sanitiseParentPermissions } from "@/lib/student/family";
import { countsAsRecord, type ConsentRecordRow } from "@/lib/student/privacy";

import { requireCapability, requireConfirmed } from "./access";
import { mutate } from "./audit";
import { hashPassword } from "./password";

/**
 * Families: a household, its dated membership, and its consent record.
 *
 * Before this there was no household at all — a parent with two children had
 * two unrelated logins and no way to see or pay for both. Three rules hold the
 * model together, and all three are properties the console cannot show you:
 *
 *   1. **Membership is dated, never deleted.** Leaving sets `leftAt`. A payment
 *      made while somebody was in the family has to stay explainable years
 *      later, and a deleted row makes it unexplainable.
 *   2. **Exactly one primary contact.** The primary is who pays and who may see
 *      the whole family's records, so two of them is an unanswerable question
 *      and none is a family nobody can act on. Promotion demotes the incumbent
 *      in the same transaction.
 *   3. **Consent is appended, never edited.** Withdrawing sets `revokedAt`. The
 *      statement text is stored verbatim, because consent to wording nobody
 *      kept is not consent you can demonstrate later.
 */

export class FamilyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FamilyError";
  }
}

/* -------------------------------------------------------------------------- */
/* Vocabulary                                                                 */
/* -------------------------------------------------------------------------- */

export const FAMILY_ROLES = ["parent", "student", "guardian"] as const;
export type FamilyRole = (typeof FAMILY_ROLES)[number];

export const CONSENT_KINDS = [
  "marketing",
  "recording",
  "data-processing",
  "parent-for-minor",
] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

const ROLE_SET: ReadonlySet<string> = new Set(FAMILY_ROLES);
const CONSENT_SET: ReadonlySet<string> = new Set(CONSENT_KINDS);

/** Both of these take a value that came from the browser, so neither trusts it. */
export function isFamilyRole(value: unknown): value is FamilyRole {
  return typeof value === "string" && ROLE_SET.has(value);
}

export function isConsentKind(value: unknown): value is ConsentKind {
  return typeof value === "string" && CONSENT_SET.has(value);
}

const CONSENT_LABELS: Record<ConsentKind, string> = {
  marketing: "Marketing messages",
  recording: "Class recording",
  "data-processing": "Data processing",
  "parent-for-minor": "Parent consent for a minor",
};

/**
 * `Object.hasOwn`, not a plain index: `CONSENT_LABELS["__proto__"]` returns
 * Object.prototype, which is truthy, so a label lookup keyed by a URL or form
 * value would render an object where a string belongs. Caught twice already in
 * this codebase, once in the reveal allow-list and once in the bulk registry.
 */
export function consentLabel(kind: string): string {
  return Object.hasOwn(CONSENT_LABELS, kind) ? CONSENT_LABELS[kind as ConsentKind] : kind;
}

const ROLE_LABELS: Record<FamilyRole, string> = {
  parent: "Parent",
  student: "Student",
  guardian: "Guardian",
};

/** `role` is free text; an import writes "Parent", which reads as a parent. */
export function roleLabel(role: string): string {
  const key = normaliseRole(role);
  return Object.hasOwn(ROLE_LABELS, key) ? ROLE_LABELS[key as FamilyRole] : role;
}

/* -------------------------------------------------------------------------- */
/* Pure roster logic — no database, so it is directly testable                */
/* -------------------------------------------------------------------------- */

export type MemberLike = {
  /** Date from Prisma, string once it has crossed into a client component. */
  leftAt: Date | string | null;
  isPrimary: boolean;
};

/**
 * `leftAt` as a number, or null for "has not left".
 *
 * An unparseable value reads as "has not left" on purpose: showing somebody who
 * may have gone is recoverable (an operator ends the membership again), whereas
 * hiding a current parent leaves a family nobody can manage.
 */
function leftAtTime(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  const time = date.getTime();
  return Number.isNaN(time) ? null : time;
}

/**
 * Who is in the family right now.
 *
 * `now` is a default parameter on a module-level function, deliberately: a
 * `new Date()` evaluated during a component render makes the server and client
 * markup disagree, and this is read from both a page and a client list.
 *
 * A future `leftAt` still counts as a member — a membership scheduled to end
 * next month has not ended.
 */
export function currentRoster<M extends MemberLike>(members: readonly M[], now: Date = new Date()): M[] {
  const cutoff = now.getTime();
  return members.filter((member) => {
    const left = leftAtTime(member.leftAt);
    return left === null || left > cutoff;
  });
}

/** Members who have gone. The other half of `currentRoster`, for the history panel. */
export function formerMembers<M extends MemberLike>(members: readonly M[], now: Date = new Date()): M[] {
  const cutoff = now.getTime();
  return members.filter((member) => {
    const left = leftAtTime(member.leftAt);
    return left !== null && left <= cutoff;
  });
}

/** The one current member flagged primary, or null. Never a departed one. */
export function primaryContactOf<M extends MemberLike>(
  members: readonly M[],
  now: Date = new Date(),
): M | null {
  return currentRoster(members, now).find((member) => member.isPrimary) ?? null;
}

/* -------------------------------------------------------------------------- */
/* Reading                                                                    */
/* -------------------------------------------------------------------------- */

const MEMBER_SELECT = {
  id: true,
  userId: true,
  role: true,
  isPrimary: true,
  joinedAt: true,
  leftAt: true,
  user: {
    select: { id: true, firstName: true, lastName: true, username: true, email: true, status: true },
  },
} as const;

/**
 * Deliberately not `as const`: that makes the nested `orderBy` array readonly,
 * and Prisma's generated `Family$membersArgs` wants a mutable one — the select
 * then fails to typecheck at all three call sites.
 */
const FAMILY_SELECT = {
  id: true,
  name: true,
  notes: true,
  primaryContactId: true,
  createdAt: true,
  updatedAt: true,
  members: { select: MEMBER_SELECT, orderBy: [{ joinedAt: "asc" as const }] },
};

/** With each member's stored grant, for the one family the console has open. */
const FAMILY_WITH_GRANTS_SELECT = {
  ...FAMILY_SELECT,
  members: { ...FAMILY_SELECT.members, select: { ...MEMBER_SELECT, permissions: true } },
};

type RawFamily = {
  id: string;
  name: string;
  notes: string | null;
  primaryContactId: string | null;
  createdAt: Date;
  updatedAt: Date;
  members: Array<{
    id: string;
    userId: string;
    role: string;
    isPrimary: boolean;
    joinedAt: Date;
    leftAt: Date | null;
    /** Only in FAMILY_WITH_GRANTS_SELECT. */
    permissions?: unknown;
    user: {
      id: string;
      firstName: string | null;
      lastName: string | null;
      username: string;
      email: string;
      status: string;
    } | null;
  }>;
};

export type FamilyMemberView = {
  id: string;
  userId: string;
  role: string;
  isPrimary: boolean;
  joinedAt: Date;
  leftAt: Date | null;
  label: string;
  /** Null from the family console's readers, which never send an address; see `toView`. */
  email: string | null;
  accountStatus: string | null;
  /**
   * The optional scopes this member's grant holds (only "chat" today), read
   * the way the student's controls read them. Null when not read: every reader
   * but `loadFamily`, and a database without the column.
   */
  grants: string[] | null;
};

export type FamilyView = {
  id: string;
  name: string;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
  members: FamilyMemberView[];
  /** Current roster, split the way the ledger reads it. */
  current: FamilyMemberView[];
  former: FamilyMemberView[];
  /** Who pays. Derived from `isPrimary`, which is authoritative. */
  payer: FamilyMemberView | null;
  /**
   * True when `Family.primaryContactId` and the member flags disagree.
   *
   * Surfaced rather than silently corrected: the denormalised column exists for
   * the ledger, and a mismatch means something wrote one without the other —
   * worth seeing, not worth hiding behind a repair this read cannot audit.
   */
  primaryOutOfSync: boolean;
};

/** A person's name as the console shows it, falling back so a row is never blank. */
export function personLabel(user: {
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
  email?: string | null;
} | null): string {
  if (!user) return "Deleted account";
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return name || user.username?.trim() || user.email?.trim() || "Unnamed";
}

/**
 * `withEmail` only for `familiesForUser`, whose caller (the student record)
 * masks per viewer. The family console renders no address, and its views go
 * to a client component, so they carry none: a `people.view` viewer must not
 * find every member's email in the page source.
 */
function toView(family: RawFamily, now: Date, withEmail = false, withGrants = false): FamilyView {
  const members: FamilyMemberView[] = family.members.map((member) => ({
    id: member.id,
    userId: member.userId,
    role: member.role,
    isPrimary: member.isPrimary,
    joinedAt: member.joinedAt,
    leftAt: member.leftAt,
    label: personLabel(member.user),
    email: withEmail ? (member.user?.email ?? null) : null,
    accountStatus: member.user?.status ?? null,
    grants: withGrants
      ? Object.keys(sanitiseParentPermissions((member.permissions ?? null) as Record<string, unknown> | null))
      : null,
  }));

  const current = currentRoster(members, now);
  const payer = primaryContactOf(members, now);

  return {
    id: family.id,
    name: family.name,
    notes: family.notes,
    createdAt: family.createdAt,
    updatedAt: family.updatedAt,
    members,
    current,
    former: formerMembers(members, now),
    payer,
    primaryOutOfSync: (payer?.userId ?? null) !== (family.primaryContactId ?? null),
  };
}

/**
 * One page of families.
 *
 * Gated on `people.view` here as well as in the page: this is the only read
 * path, and a helper that trusts its caller to have checked is one refactor
 * away from being called from somewhere that did not.
 */
export async function listFamilies(
  // `where`: a validated saved-view filter from the families surface (toPrismaWhere).
  options: { search?: string | null; skip?: number; take?: number; where?: Record<string, unknown> } = {},
  now: Date = new Date(),
): Promise<{ rows: FamilyView[]; total: number }> {
  await requireCapability("people.view");

  const search = options.search?.trim();
  const named = search ? { name: { contains: search, mode: "insensitive" as const } } : {};
  const where = options.where ? { AND: [named, options.where] } : named;

  const [families, total] = await Promise.all([
    prisma.family.findMany({
      where,
      orderBy: [{ name: "asc" }],
      skip: options.skip ?? 0,
      take: options.take ?? 50,
      select: FAMILY_SELECT,
    }),
    prisma.family.count({ where }),
  ]);

  return { rows: (families as RawFamily[]).map((family) => toView(family, now)), total };
}

export async function loadFamily(id: string, now: Date = new Date()): Promise<FamilyView | null> {
  await requireCapability("people.view");
  // `FamilyMember.permissions` came with a later migration (student/001) than
  // the table. Without it the family still opens, with no grant to show or set.
  const [family, withGrants] = await orLegacy<[RawFamily | null, boolean]>(
    async () => [(await prisma.family.findUnique({ where: { id }, select: FAMILY_WITH_GRANTS_SELECT })) as RawFamily | null, true],
    async () => [(await prisma.family.findUnique({ where: { id }, select: FAMILY_SELECT })) as RawFamily | null, false],
  );
  return family ? toView(family, now, false, withGrants) : null;
}

export type ConsentView = {
  id: string;
  kind: string;
  label: string;
  granted: boolean;
  statement: string;
  createdAt: Date;
  revokedAt: Date | null;
  /** Whose record it is on: a member's name, or "the family as a whole". */
  subject: string;
  /** Who put it on record (`grantorNames`); null when nobody is recorded. */
  grantedBy: string | null;
};

/**
 * Who put each consent on record, from `ConsentRecord.grantedByUserId`: the
 * person's name, or "the office (<name>)" for a staff member, including the
 * cutover owner's `env:<username>` id, which has no account to look up. Null
 * when the column is empty. `mask` is the student record's per-viewer name
 * mask; a staff name is shown as the audit trail shows it.
 */
export async function grantorNames(
  ids: ReadonlyArray<string | null | undefined>,
  mask: (name: string) => string = (name) => name,
): Promise<(id: string | null | undefined) => string | null> {
  const accounts = [...new Set(ids.map((id) => id?.trim() ?? ""))].filter((id) => id && !id.startsWith("env:"));
  const users = accounts.length
    ? await prisma.user.findMany({
        where: { id: { in: accounts } },
        select: { id: true, firstName: true, lastName: true, username: true, staffMember: { select: { id: true } } },
      })
    : [];
  const byId = new Map(users.map((user) => [user.id, user]));
  return (raw) => {
    const id = raw?.trim();
    if (!id) return null;
    if (id.startsWith("env:")) return `the office (${id.slice(4)})`;
    const user = byId.get(id);
    if (!user) return "a deleted account";
    return user.staffMember ? `the office (${personLabel(user)})` : mask(personLabel(user));
  };
}

/**
 * Consent for a family and everyone currently or formerly in it.
 *
 * Both sides are fetched: a consent recorded against a person is still the
 * family's business (a linked parent's agreement for a minor is written on the
 * child's record), so a family-only query would show an incomplete record
 * during a DPDP request — which is the one moment it has to be complete.
 */
export async function listConsents(familyId: string): Promise<ConsentView[]> {
  await requireCapability("people.view");

  const family = await prisma.family.findUnique({
    where: { id: familyId },
    select: { members: { select: { userId: true, role: true, user: { select: { id: true, firstName: true, lastName: true, username: true, email: true } } } } },
  });
  if (!family) return [];

  const labels = new Map<string, string>();
  /** Everyone who has been a student here: whose own record checkout reads. */
  const students = new Set<string>();
  for (const member of family.members) {
    labels.set(member.userId, personLabel(member.user));
    if (normaliseRole(member.role) === "student") students.add(member.userId);
  }

  const rows = await prisma.consentRecord.findMany({
    where: { OR: [{ familyId }, { userId: { in: [...labels.keys()] } }] },
    orderBy: [{ createdAt: "desc" }],
    take: 200,
    select: {
      id: true,
      kind: true,
      granted: true,
      statement: true,
      createdAt: true,
      revokedAt: true,
      userId: true,
      // The grantor's id becomes a name; the hash only labels a guardian-email
      // request the paid-package gate ignores, and never leaves this function.
      grantedByUserId: true,
      confirmTokenHash: true,
      confirmedAt: true,
    },
  });

  const grantor = await grantorNames(rows.map((row) => row.grantedByUserId));
  const now = Date.now();
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    label: consentLabel(row.kind) + ignoredGrantNote(row, now, students),
    granted: row.granted,
    statement: row.statement,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt,
    subject: row.userId ? (labels.get(row.userId) ?? "a former member") : "the family as a whole",
    grantedBy: grantor(row.grantedByUserId),
  }));
}

/**
 * Why checkout never reads this row as a parent's agreement, or "". Two of the
 * gate's rules (`minorConsentFor` in src/lib/booking/checkout-loader.ts): it
 * reads only rows on the student's own record, and only a grant
 * `countsAsRecord` accepts. No note is not a promise that checkout passes: the
 * latest row wins, and the student's age decides whether it asks at all.
 */
function ignoredGrantNote(
  row: ConsentRecordRow & { userId: string | null; confirmTokenHash: string | null; confirmedAt: Date | null },
  now: number,
  students: ReadonlySet<string>,
): string {
  if (row.kind !== "parent-for-minor") return "";
  if (!row.userId || !students.has(row.userId)) return " (not recorded for a student, so checkout never reads it)";
  if (countsAsRecord(row, "parent-for-minor", now)) return "";
  if (!row.confirmTokenHash) return " (no parent or staff on record; does not clear paid bookings)";
  return row.confirmedAt
    ? " (guardian email, confirmed; does not clear paid bookings)"
    : " (guardian email, not confirmed; does not clear paid bookings)";
}

/** Families a given account belongs to, for the student 360° record. */
export async function familiesForUser(userId: string, now: Date = new Date()): Promise<FamilyView[]> {
  const families = await prisma.family.findMany({
    where: { members: { some: { userId } } },
    orderBy: [{ name: "asc" }],
    take: 20,
    select: FAMILY_SELECT,
  });
  return (families as RawFamily[]).map((family) => toView(family, now, true));
}

/* -------------------------------------------------------------------------- */
/* Writing                                                                    */
/* -------------------------------------------------------------------------- */

function requireName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length < 2) throw new FamilyError("Give the family a name of at least 2 characters.");
  if (name.length > 120) throw new FamilyError("That name is too long — 120 characters at most.");
  return name;
}

function requireEmail(value: unknown): string {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  // Deliberately shallow. The address is only used to find or create an
  // account; a stricter pattern rejects valid addresses and proves nothing,
  // since the invite email is what actually verifies it.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new FamilyError("That does not look like an email address.");
  }
  return email;
}

/** The transaction client `mutate()` hands its `run` callback. */
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Held to the end of the caller's transaction, by every change to who is in a
 * family, who pays, or what a parent sees. Each of them reads the family and
 * then writes on what it read, so two at once would each write on a state the
 * other was changing. Taken first, so every read after it sees the other's
 * committed change. The same key as the student's control and the accept page.
 */
async function lockFamily(tx: Tx, familyId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`family:${familyId}`}))`;
}

export async function createFamily(input: { name: string; notes?: string | null }): Promise<{ id: string; name: string }> {
  await requireCapability("families.manage");
  const name = requireName(input?.name);
  const notes = typeof input?.notes === "string" && input.notes.trim() ? input.notes.trim() : null;

  // The id comes from the insert inside the transaction, and the audit row
  // commits with it: a member's record reads Family rows by this id.
  return mutate({
    action: "family.create",
    entityType: "Family",
    entityId: (family: { id: string }) => family.id,
    after: { name, notes },
    run: async (tx) => tx.family.create({ data: { name, notes }, select: { id: true, name: true } }),
  });
}

/**
 * Put an existing account in a family.
 *
 * Rejoining is a NEW row rather than clearing the old `leftAt`: the two spells
 * are separate facts, and a payment dated inside the first one must not appear
 * to have been made during the second.
 *
 * A student joining switches off what parents here were granted beyond the
 * defaults (chat with tutors), in the same transaction: see
 * `switchOffSharedGrants`. `permissionsOffFor` names them for the caller, and
 * the audit row lists them.
 */
export async function addMember(input: {
  familyId: string;
  email: string;
  role: string;
  makePrimary?: boolean;
}): Promise<{ memberId: string; label: string; familyName: string; permissionsOffFor: string[] }> {
  await requireCapability("families.manage");
  const familyId = requireId(input?.familyId, "family");
  const email = requireEmail(input?.email);
  if (!isFamilyRole(input?.role)) throw new FamilyError("Pick parent, guardian or student.");
  const role = input.role;
  const makePrimary = input?.makePrimary === true;

  const [family, user] = await Promise.all([
    prisma.family.findUnique({ where: { id: familyId }, select: { id: true, name: true } }),
    prisma.user.findFirst({
      where: { email, deletedAt: null },
      select: { id: true, firstName: true, lastName: true, username: true, email: true },
    }),
  ]);
  if (!family) throw new FamilyError("That family no longer exists. Reload the list.");
  if (!user) {
    throw new FamilyError(
      `No account uses ${email}. Use "Invite a parent" to create one, or check the spelling.`,
    );
  }

  const existing = await prisma.familyMember.findFirst({
    where: { familyId, userId: user.id, leftAt: null },
    select: { id: true },
  });
  if (existing) throw new FamilyError(`${personLabel(user)} is already in this family.`);

  const label = personLabel(user);

  // `FamilyMember.permissions` came with a later migration (student/001) than
  // the table, and a missing column named inside the transaction would abort
  // the add. Without it no parent holds a grant to switch off. Asked by code:
  // any other failure still throws.
  const grantsReady =
    role === "student" &&
    (await prisma.familyMember.findFirst({ where: { familyId }, select: { permissions: true } }).then(
      () => true,
      (error: unknown) => {
        if (isMissingColumnError(error)) return false;
        throw error;
      },
    ));

  const added = await mutate({
    action: "family.member.add",
    // The account, which is the id a person's record reads its trail by.
    entityType: "User",
    entityId: user.id,
    metadata: { familyId, familyName: family.name, role, makePrimary },
    // No `after`: the audit row records what `run` returns, which lists any
    // parent whose permissions this switched off.
    run: async (tx) => {
      // A second click at the same moment passed the check above as well. An
      // insert has no WHERE to hold it, so the check is repeated under a lock
      // on the family, which the other click's transaction holds to its end.
      await lockFamily(tx, familyId);
      const already = await tx.familyMember.findFirst({
        where: { familyId, userId: user.id, leftAt: null },
        select: { id: true },
      });
      if (already) throw new FamilyError(`${label} is already in this family.`);
      if (makePrimary) await demoteCurrentPrimary(tx, familyId);
      const permissionsSwitchedOff = grantsReady ? await switchOffSharedGrants(tx, familyId) : [];
      const member = await tx.familyMember.create({
        data: { familyId, userId: user.id, role, isPrimary: makePrimary },
        select: { id: true },
      });
      if (makePrimary) {
        await tx.family.update({ where: { id: familyId }, data: { primaryContactId: user.id } });
      }
      return {
        familyId,
        userId: user.id,
        role,
        isPrimary: makePrimary,
        memberId: member.id,
        // Only when something was: the record's trail lists these keys, and an
        // empty list there reads as if a permission had been switched off.
        ...(permissionsSwitchedOff.length > 0 ? { permissionsSwitchedOff } : {}),
      };
    },
  });

  return {
    memberId: added.memberId,
    label,
    familyName: family.name,
    permissionsOffFor: (added.permissionsSwitchedOff ?? []).map((parent) => parent.label),
  };
}

/**
 * A parent's grant is ONE row for the whole household (`chatParents` in
 * src/lib/student/family.ts applies it to every student in it), so chat a
 * sibling switched on would open a joining student's tutor chats to that
 * parent without the joining student being asked. Every optional scope (only
 * chat today) is switched off, inside the caller's transaction.
 */
async function switchOffSharedGrants(
  tx: Tx,
  familyId: string,
): Promise<Array<{ memberId: string; label: string; scopes: string[] }>> {
  const members = await tx.familyMember.findMany({
    where: { familyId, leftAt: null },
    select: { id: true, permissions: true, user: { select: { firstName: true, lastName: true, username: true, email: true } } },
  });
  const holding = members
    .map((member) => ({
      memberId: member.id,
      label: personLabel(member.user),
      scopes: Object.keys(sanitiseParentPermissions(member.permissions as Record<string, unknown> | null)),
    }))
    .filter((member) => member.scopes.length > 0);
  if (holding.length > 0) {
    // `{}` is "granted nothing optional", which is not the same as null.
    await tx.familyMember.updateMany({ where: { id: { in: holding.map((m) => m.memberId) } }, data: { permissions: {} } });
  }
  return holding;
}

/** The household's students as one comparable value. `role` is free text ("Student" from an import). */
function studentKey(members: ReadonlyArray<{ userId: string; role: string }>): string {
  return members
    .filter((member) => normaliseRole(member.role) === "student")
    .map((member) => member.userId)
    .sort()
    .join(",");
}

const HOUSEHOLD_CHANGED = "The household changed while you were working on it. Reload and try again.";

/**
 * Set what a linked parent sees beyond the defaults: the optional scopes
 * (`OPTIONAL_PARENT_SCOPES`, only chat today), narrowed by the same
 * `sanitiseParentPermissions` as the student's own control. The grant is ONE
 * row for the household and covers every student in it, so the student's
 * control refuses once there is a second student and sends them to us; this
 * is what we use, including after `addMember` switched chat off.
 *
 * Filed against the parent's account, the id their own record's trail reads.
 * The students it covers are named on the row, and each one's record finds it
 * through `familyTrail` (student-360.ts): another member's account, with this
 * family in `metadata.familyId`.
 *
 * Written only over the grant as it was read: a second click, or a change
 * somebody made since, writes nothing and files no row. And only over the
 * students as they were read, under the family's lock: a student who joined
 * meanwhile was never asked, and `addMember` had already passed this grant
 * when it switched the others off.
 */
export async function setParentPermissions(input: {
  familyId: string;
  memberId: string;
  permissions: unknown;
  reason: string;
}): Promise<{ label: string; familyName: string; granted: string[]; students: string[] }> {
  // Gate first, then validate — same reason as `endMembership`.
  await requireConfirmed("families.manage", typeof input?.reason === "string" ? input.reason : "");
  const familyId = requireId(input?.familyId, "family");
  const memberId = requireId(input?.memberId, "member");
  const raw = input?.permissions;
  const permissions = sanitiseParentPermissions(raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null);

  const [family, member, household] = await Promise.all([
    prisma.family.findUnique({ where: { id: familyId }, select: { name: true } }),
    prisma.familyMember.findUnique({ where: { id: memberId }, select: { ...MEMBER_SELECT, familyId: true, permissions: true } }),
    prisma.familyMember.findMany({
      where: { familyId, leftAt: null },
      select: { userId: true, role: true, user: { select: { firstName: true, lastName: true, username: true, email: true } } },
    }),
  ]);
  if (!family || !member || member.familyId !== familyId) {
    throw new FamilyError("That membership is not in this family. Reload the record.");
  }
  const label = personLabel(member.user);
  if (member.leftAt) throw new FamilyError(`${label} has left this family, so there is nothing to change.`);
  if (normaliseRole(member.role) !== "parent" && normaliseRole(member.role) !== "guardian") {
    throw new FamilyError(`Only a parent or guardian has these settings, and ${label} is not one in this family.`);
  }
  const before = sanitiseParentPermissions(member.permissions as Record<string, unknown> | null);
  if (JSON.stringify(before) === JSON.stringify(permissions)) {
    throw new FamilyError(`${label} already has that setting. Nothing was changed.`);
  }
  const students = household.filter((row) => normaliseRole(row.role) === "student");

  await mutate({
    action: "family.parent_permissions_changed",
    entityType: "User",
    entityId: member.userId,
    reason: input.reason,
    metadata: { familyId, familyName: family.name, memberId, label, students: students.map((row) => row.userId) },
    before: { permissions: before },
    after: { permissions },
    run: async (tx) => {
      await lockFamily(tx, familyId);
      const present = await tx.familyMember.findMany({ where: { familyId, leftAt: null }, select: { userId: true, role: true } });
      if (studentKey(present) !== studentKey(household)) throw new FamilyError(HOUSEHOLD_CHANGED);
      const changed = await tx.familyMember.updateMany({
        // `AnyNull` for a grant never set: a database NULL or a JSON null.
        where: { id: memberId, familyId, leftAt: null, permissions: { equals: member.permissions ?? Prisma.AnyNull } },
        data: { permissions },
      });
      if (changed.count === 0) {
        throw new FamilyError("That membership changed while you were working on it. Reload and try again.");
      }
      return changed.count;
    },
  });

  return {
    label,
    familyName: family.name,
    granted: Object.keys(permissions),
    students: students.map((row) => personLabel(row.user)),
  };
}

/**
 * End a membership.
 *
 * `leftAt`, never a delete — and the audit row carries the whole member row, so
 * the fact survives even a later cascade from the account being erased.
 */
export async function endMembership(input: {
  familyId: string;
  memberId: string;
  reason: string;
}): Promise<{ label: string; wasPrimary: boolean }> {
  // The gate runs BEFORE the arguments are validated. The other order answers a
  // caller who holds nothing with "Missing family" rather than a 404 — a small
  // leak, but the convention here is that no access learns nothing at all.
  await requireConfirmed("families.manage", typeof input?.reason === "string" ? input.reason : "");
  const familyId = requireId(input?.familyId, "family");
  const memberId = requireId(input?.memberId, "member");

  const member = await prisma.familyMember.findUnique({
    where: { id: memberId },
    select: { ...MEMBER_SELECT, familyId: true },
  });
  if (!member || member.familyId !== familyId) {
    throw new FamilyError("That membership is not in this family. Reload the record.");
  }
  if (member.leftAt) {
    // Refused rather than overwritten: the first leftAt is when they actually
    // left, and a second "remove" must not rewrite that date.
    throw new FamilyError(`${personLabel(member.user)} already left this family.`);
  }

  const label = personLabel(member.user);

  const { wasPrimary } = await mutate({
    action: "family.member.end",
    entityType: "FamilyMember",
    entityId: memberId,
    reason: input.reason,
    metadata: { familyId, label },
    before: { isPrimary: member.isPrimary, leftAt: null, role: member.role, userId: member.userId },
    after: { isPrimary: false, leftAt: "now", role: member.role, userId: member.userId },
    run: async (tx) => {
      await lockFamily(tx, familyId);
      // Read again under the lock: a promotion since the read above is the one they leave.
      const current = await tx.familyMember.findUnique({ where: { id: memberId }, select: { isPrimary: true } });
      const ended = await tx.familyMember.updateMany({
        // `leftAt: null` here too: a second click at the same moment passed the
        // check above, and must neither re-date the departure nor file a row.
        where: { id: memberId, leftAt: null },
        // isPrimary is cleared with the departure: a family whose payer has
        // left must read as having no payer, not as having an absent one.
        data: { leftAt: new Date(), isPrimary: false },
      });
      if (ended.count === 0) throw new FamilyError(`${label} already left this family.`);
      // By who it names, as the student's removal does, and always when they
      // were the payer: a merge leaves the pointer on the merged-away account.
      await tx.family.updateMany({
        where: { id: familyId, ...(current?.isPrimary ? {} : { primaryContactId: member.userId }) },
        data: { primaryContactId: null },
      });
      return { label, wasPrimary: current?.isPrimary === true };
    },
  });

  return { label, wasPrimary };
}

/** Demote whoever currently holds it. Runs inside the caller's transaction. */
async function demoteCurrentPrimary(tx: Tx, familyId: string): Promise<void> {
  await tx.familyMember.updateMany({
    where: { familyId, isPrimary: true },
    data: { isPrimary: false },
  });
}

/**
 * Move the primary contact.
 *
 * The demote and the promote are one transaction, so there is no instant at
 * which two members are primary — or none, which would briefly leave the
 * family's records unreachable by its own payer.
 */
export async function setPrimaryContact(input: {
  familyId: string;
  memberId: string;
}): Promise<{ label: string }> {
  await requireCapability("families.manage");
  const familyId = requireId(input?.familyId, "family");
  const memberId = requireId(input?.memberId, "member");

  const member = await prisma.familyMember.findUnique({
    where: { id: memberId },
    select: { ...MEMBER_SELECT, familyId: true },
  });
  if (!member || member.familyId !== familyId) {
    throw new FamilyError("That membership is not in this family. Reload the record.");
  }
  if (member.leftAt) {
    throw new FamilyError(
      `${personLabel(member.user)} has left this family, so they cannot be the primary contact.`,
    );
  }
  if (member.isPrimary) throw new FamilyError(`${personLabel(member.user)} is already the primary contact.`);

  const previous = await prisma.familyMember.findFirst({
    where: { familyId, isPrimary: true, leftAt: null },
    select: { id: true, userId: true, user: { select: { firstName: true, lastName: true, username: true, email: true } } },
  });

  const label = personLabel(member.user);

  await mutate({
    action: "family.primary.set",
    entityType: "Family",
    entityId: familyId,
    metadata: { familyId, memberId, label },
    before: { primaryContactId: previous?.userId ?? null, primaryLabel: previous ? personLabel(previous.user) : null },
    after: { primaryContactId: member.userId, primaryLabel: label },
    run: async (tx) => {
      // Without the lock, two promotions at once each demote only the primary
      // they read, and both stay primary.
      await lockFamily(tx, familyId);
      // Promoted first, and only from the state checked above: a second click,
      // or a member who left since, matches nothing. Then the others step down.
      const promoted = await tx.familyMember.updateMany({
        where: { id: memberId, familyId, leftAt: null, isPrimary: false },
        data: { isPrimary: true },
      });
      if (promoted.count === 0) {
        throw new FamilyError("That membership changed while you were working on it. Reload and try again.");
      }
      await tx.familyMember.updateMany({
        where: { familyId, isPrimary: true, id: { not: memberId } },
        data: { isPrimary: false },
      });
      await tx.family.update({ where: { id: familyId }, data: { primaryContactId: member.userId } });
      return { label };
    },
  });

  return { label };
}

/**
 * Create an invited account for a parent and put them in the family.
 *
 * The password is generated here and emailed once; it is never stored in
 * plaintext and never returned to the console, so an operator cannot read it
 * back out of a page they left open.
 */
export async function inviteParent(input: {
  familyId: string;
  name: string;
  email: string;
  role?: string;
  makePrimary?: boolean;
}): Promise<{ memberId: string; label: string; emailed: boolean; linkedExisting: boolean }> {
  await requireCapability("families.manage");
  const familyId = requireId(input?.familyId, "family");
  const email = requireEmail(input?.email);
  const fullName = typeof input?.name === "string" ? input.name.trim() : "";
  if (fullName.length < 2) throw new FamilyError("Give the parent's name.");
  const role = isFamilyRole(input?.role) ? input.role : "parent";
  const makePrimary = input?.makePrimary === true;

  const family = await prisma.family.findUnique({ where: { id: familyId }, select: { id: true, name: true } });
  if (!family) throw new FamilyError("That family no longer exists. Reload the list.");

  // An address already in use is linked rather than refused: the common case is
  // a parent who signed up themselves before anyone put them in a family, and
  // refusing would leave the operator with no way to connect the two.
  const existing = await prisma.user.findFirst({
    where: { email, deletedAt: null },
    select: { id: true, firstName: true, lastName: true, username: true, email: true },
  });
  if (existing) {
    const added = await addMember({ familyId, email, role, makePrimary });
    return { memberId: added.memberId, label: added.label, emailed: false, linkedExisting: true };
  }

  const [firstName, ...rest] = fullName.split(/\s+/);
  const password = randomBytes(9).toString("base64url");
  const passwordHash = hashPassword(password);
  const username = await freeUsername(email);

  const created = await mutate({
    action: "family.parent.invite",
    entityType: "User",
    // The account `run` creates: the id the parent's own record reads.
    entityId: (result: { userId: string }) => result.userId,
    metadata: { familyId, familyName: family.name, role, makePrimary },
    after: { email, username, status: "invited", role },
    run: async (tx) => {
      await lockFamily(tx, familyId);
      const user = await tx.user.create({
        data: {
          email,
          username,
          passwordHash,
          firstName: firstName ?? fullName,
          lastName: rest.join(" ") || null,
          status: "invited",
          // Not "student": a parent is neither a student nor a tutor, and
          // tagging them as one would put them in the student signup queues.
          accountType: null,
        },
        select: { id: true },
      });
      if (makePrimary) await demoteCurrentPrimary(tx, familyId);
      const member = await tx.familyMember.create({
        data: { familyId, userId: user.id, role, isPrimary: makePrimary },
        select: { id: true },
      });
      if (makePrimary) {
        await tx.family.update({ where: { id: familyId }, data: { primaryContactId: user.id } });
      }
      return { memberId: member.id, userId: user.id };
    },
  });

  // Outside the transaction, deliberately. An SMTP round trip inside a Prisma
  // transaction holds a connection for its whole duration, and this database
  // runs with max_connections=100 — a slow mail server would starve the pool.
  //
  // `user.credentials` is transactional: it carries the temporary password, so
  // the ceilings and the kill switch do not apply.
  const { ok: emailed } = await sendTemplatedEmail({
    eventType: "user.credentials",
    to: email,
    templateKey: "parent.credentials",
    mustShow: password,
    variables: { name: fullName, familyName: family.name, email, password },
  });

  return { memberId: created.memberId, label: fullName, emailed, linkedExisting: false };
}

/**
 * A username derived from the address, with a numeric suffix if it is taken.
 *
 * `username` is unique on User, so a collision would otherwise surface as a
 * P2002 the operator cannot act on.
 */
async function freeUsername(email: string): Promise<string> {
  const base = (email.split("@")[0] ?? "parent").replace(/[^a-z0-9._-]/gi, "").toLowerCase() || "parent";
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}${attempt + 1}`;
    const taken = await prisma.user.findFirst({ where: { username: candidate }, select: { id: true } });
    if (!taken) return candidate;
  }
  // 25 collisions on one local-part means the suffix scheme is exhausted;
  // a random tail always terminates rather than looping forever.
  return `${base}-${randomBytes(3).toString("hex")}`;
}

/**
 * Record a consent, with the exact wording that was shown.
 *
 * `ipAddress`/`userAgent` are left null when staff record it, and that is not
 * an omission: the only address available here is the operator's, and storing
 * it would assert that the consenting person was at that address. The operator
 * is on the audit row instead, which is the true fact.
 */
export async function recordConsent(input: {
  kind: string;
  statement: string;
  granted?: boolean;
  familyId?: string | null;
  userId?: string | null;
}): Promise<{ id: string; label: string }> {
  const staff = await requireCapability("families.manage");
  if (!isConsentKind(input?.kind)) throw new FamilyError("Pick one of the consent kinds.");
  const kind = input.kind;
  const statement = typeof input?.statement === "string" ? input.statement.trim() : "";
  if (statement.length < 12) {
    throw new FamilyError(
      "Paste the wording the person agreed to — at least 12 characters. Consent to text nobody kept is not consent you can demonstrate.",
    );
  }
  if (statement.length > 4000) throw new FamilyError("That statement is too long — 4000 characters at most.");

  const familyId = typeof input?.familyId === "string" && input.familyId.trim() ? input.familyId.trim() : null;
  const userId = typeof input?.userId === "string" && input.userId.trim() ? input.userId.trim() : null;
  if (!familyId && !userId) throw new FamilyError("A consent record has to belong to a family or a person.");

  // Checked before the insert so a bad id reads as a sentence rather than a
  // foreign-key violation the operator cannot interpret.
  if (familyId) {
    const family = await prisma.family.findUnique({ where: { id: familyId }, select: { id: true } });
    if (!family) throw new FamilyError("That family no longer exists. Reload the record.");
  }
  if (userId) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new FamilyError("That account no longer exists. Reload the record.");
  }
  // Checkout reads a parent's agreement only from the student's own record
  // (`minorConsentFor` in src/lib/booking/checkout-loader.ts). Recorded for the
  // whole family or on a parent's account, it read "given" here and never
  // cleared a booking.
  if (kind === "parent-for-minor") {
    // `role` is free text: a child stored as "Student" by an import is a student.
    const memberships =
      familyId && userId
        ? await prisma.familyMember.findMany({ where: { familyId, userId, leftAt: null }, select: { role: true } })
        : [];
    if (!memberships.some((row) => normaliseRole(row.role) === "student")) {
      throw new FamilyError(
        "Pick the student this parent consent is for. Checkout reads it only from the student's own record, so consent recorded for the whole family or for a parent never clears a booking.",
      );
    }
  }

  const granted = input?.granted !== false;

  return mutate({
    action: "consent.record",
    entityType: "ConsentRecord",
    // The consent `run` creates: a member's record reads the family's consents by id.
    entityId: (result: { id: string }) => result.id,
    metadata: { kind, familyId, userId, granted, statementLength: statement.length },
    after: { kind, granted, statement, familyId, userId },
    run: async (tx) => {
      const row = await tx.consentRecord.create({
        // The staff member who put it on record is the grantor of record — a
        // parental grant with no grantor does not clear the paid-package gate
        // (`countsAsRecord` in src/lib/student/privacy.ts).
        data: { kind, granted, statement, familyId, userId, ipAddress: null, userAgent: null, grantedByUserId: staff.userId },
        select: { id: true },
      });
      return { id: row.id, label: consentLabel(kind) };
    },
  });
}

/**
 * Withdraw a consent. Sets `revokedAt`; the row is never deleted, because the
 * fact that consent was once given is itself part of the record.
 */
export async function revokeConsent(input: {
  consentId: string;
  reason: string;
}): Promise<{ label: string; revokedAt: Date }> {
  // Gate first, then validate — same reason as `endMembership`.
  await requireConfirmed("families.manage", typeof input?.reason === "string" ? input.reason : "");
  const consentId = requireId(input?.consentId, "consent record");

  const existing = await prisma.consentRecord.findUnique({
    where: { id: consentId },
    select: { id: true, kind: true, granted: true, revokedAt: true, familyId: true },
  });
  if (!existing) throw new FamilyError("That consent record no longer exists.");
  const alreadyWithdrawn = "That consent was already withdrawn — the original date is kept as it is.";
  if (existing.revokedAt) throw new FamilyError(alreadyWithdrawn);
  // A refusal is the record that somebody said no. "Withdrawing" it would date
  // it as revoked, which reads as the refusal having been taken back — the
  // opposite of what happened. Found by rendering the panel: the button was
  // offered on refusal rows, and this accepted it.
  if (!existing.granted) {
    throw new FamilyError(
      "That record is a refusal, not a consent, so there is nothing to withdraw. Record a new consent if they have since agreed.",
    );
  }

  const revokedAt = new Date();

  await mutate({
    action: "consent.revoke",
    entityType: "ConsentRecord",
    entityId: consentId,
    reason: input.reason,
    // As `consent.record` carries it, so a member's record shows the withdrawal too.
    metadata: { kind: existing.kind, familyId: existing.familyId },
    before: { revokedAt: null, granted: existing.granted },
    after: { revokedAt: revokedAt.toISOString(), granted: existing.granted },
    run: async (tx) => {
      // `revokedAt: null` here too, as for a membership's end: a second click
      // must not rewrite the first withdrawal's date or file a second row.
      const revoked = await tx.consentRecord.updateMany({ where: { id: consentId, revokedAt: null }, data: { revokedAt } });
      if (revoked.count === 0) throw new FamilyError(alreadyWithdrawn);
      return { id: consentId };
    },
  });

  return { label: consentLabel(existing.kind), revokedAt };
}

function requireId(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new FamilyError(`Missing ${label}. Reload the record and try again.`);
  }
  return value.trim();
}
