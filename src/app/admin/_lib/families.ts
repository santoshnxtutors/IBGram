import "server-only";

import { randomBytes } from "node:crypto";

import { prisma } from "@/lib/db";
import { emailLayout } from "@/lib/mail";
import { sendGuardedEmail } from "@/lib/notifications/send";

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

export function roleLabel(role: string): string {
  return Object.hasOwn(ROLE_LABELS, role) ? ROLE_LABELS[role as FamilyRole] : role;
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
function toView(family: RawFamily, now: Date, withEmail = false): FamilyView {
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
  const family = await prisma.family.findUnique({ where: { id }, select: FAMILY_SELECT });
  return family ? toView(family as RawFamily, now) : null;
}

export type ConsentView = {
  id: string;
  kind: string;
  label: string;
  granted: boolean;
  statement: string;
  createdAt: Date;
  revokedAt: Date | null;
  subject: string;
};

/**
 * Consent for a family and everyone currently or formerly in it.
 *
 * Both sides are fetched: a consent recorded against a person is still the
 * family's business (a parent consenting for a minor is stored against the
 * parent), so a family-only query would show an incomplete record during a
 * DPDP request — which is the one moment it has to be complete.
 */
export async function listConsents(familyId: string): Promise<ConsentView[]> {
  await requireCapability("people.view");

  const family = await prisma.family.findUnique({
    where: { id: familyId },
    select: { members: { select: { userId: true, user: { select: { id: true, firstName: true, lastName: true, username: true, email: true } } } } },
  });
  if (!family) return [];

  const labels = new Map<string, string>();
  for (const member of family.members) labels.set(member.userId, personLabel(member.user));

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
    },
  });

  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    label: consentLabel(row.kind),
    granted: row.granted,
    statement: row.statement,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt,
    subject: row.userId ? (labels.get(row.userId) ?? "A former member") : "The family",
  }));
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

export async function createFamily(input: { name: string; notes?: string | null }): Promise<{ id: string; name: string }> {
  await requireCapability("families.manage");
  const name = requireName(input?.name);
  const notes = typeof input?.notes === "string" && input.notes.trim() ? input.notes.trim() : null;

  // No `entityId`: the id does not exist until the insert inside the
  // transaction, and the audit row commits with it, so the identity lives in
  // `after` rather than in a second write that could be missing.
  return mutate({
    action: "family.create",
    entityType: "Family",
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
 */
export async function addMember(input: {
  familyId: string;
  email: string;
  role: string;
  makePrimary?: boolean;
}): Promise<{ memberId: string; label: string; familyName: string }> {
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

  return mutate({
    action: "family.member.add",
    entityType: "FamilyMember",
    metadata: { familyId, familyName: family.name, role, makePrimary },
    after: { familyId, userId: user.id, role, isPrimary: makePrimary },
    run: async (tx) => {
      if (makePrimary) await demoteCurrentPrimary(tx, familyId);
      const member = await tx.familyMember.create({
        data: { familyId, userId: user.id, role, isPrimary: makePrimary },
        select: { id: true },
      });
      if (makePrimary) {
        await tx.family.update({ where: { id: familyId }, data: { primaryContactId: user.id } });
      }
      return { memberId: member.id, label, familyName: family.name };
    },
  });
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
  const wasPrimary = member.isPrimary;

  await mutate({
    action: "family.member.end",
    entityType: "FamilyMember",
    entityId: memberId,
    reason: input.reason,
    metadata: { familyId, label },
    before: { isPrimary: member.isPrimary, leftAt: null, role: member.role, userId: member.userId },
    after: { isPrimary: false, leftAt: "now", role: member.role, userId: member.userId },
    run: async (tx) => {
      await tx.familyMember.update({
        where: { id: memberId },
        // isPrimary is cleared with the departure: a family whose payer has
        // left must read as having no payer, not as having an absent one.
        data: { leftAt: new Date(), isPrimary: false },
      });
      if (wasPrimary) {
        await tx.family.update({ where: { id: familyId }, data: { primaryContactId: null } });
      }
      return { label };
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
    metadata: { memberId, label },
    before: { primaryContactId: previous?.userId ?? null, primaryLabel: previous ? personLabel(previous.user) : null },
    after: { primaryContactId: member.userId, primaryLabel: label },
    run: async (tx) => {
      await demoteCurrentPrimary(tx, familyId);
      await tx.familyMember.update({ where: { id: memberId }, data: { isPrimary: true } });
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
    metadata: { familyId, familyName: family.name, role, makePrimary },
    after: { email, username, status: "invited", role },
    run: async (tx) => {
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
  // the ceilings and the kill switch do not apply. `templateKey` stays null —
  // this is the one place that builds its HTML inline, with no template behind
  // it for the editor to point at.
  const { ok: emailed } = await sendGuardedEmail({
    eventType: "user.credentials",
    to: email,
    subject: `Your IB Gram parent account for ${family.name}`,
    html: emailLayout(
      "Your IB Gram parent account",
      `<p>Hello ${escapeHtml(fullName)},</p>
       <p>An IB Gram coordinator has set up a parent account for <strong>${escapeHtml(family.name)}</strong>, so you can see your children's demos, sessions and payments in one place.</p>
       <p>Sign in with:</p>
       <p><strong>Email:</strong> ${escapeHtml(email)}<br/>
          <strong>Temporary password:</strong> <code>${escapeHtml(password)}</code></p>
       <p>Please change the password the first time you sign in.</p>`,
    ),
    text: `Hello ${fullName},\n\nAn IB Gram coordinator has set up a parent account for ${family.name}.\n\nEmail: ${email}\nTemporary password: ${password}\n\nPlease change it the first time you sign in.`,
  });

  return { memberId: created.memberId, label: fullName, emailed, linkedExisting: false };
}

/** Minimal escaping for the one place this module builds HTML. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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
  await requireCapability("families.manage");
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

  const granted = input?.granted !== false;

  return mutate({
    action: "consent.record",
    entityType: "ConsentRecord",
    metadata: { kind, familyId, userId, granted, statementLength: statement.length },
    after: { kind, granted, statement, familyId, userId },
    run: async (tx) => {
      const row = await tx.consentRecord.create({
        data: { kind, granted, statement, familyId, userId, ipAddress: null, userAgent: null },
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
    select: { id: true, kind: true, granted: true, revokedAt: true },
  });
  if (!existing) throw new FamilyError("That consent record no longer exists.");
  if (existing.revokedAt) {
    throw new FamilyError("That consent was already withdrawn — the original date is kept as it is.");
  }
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
    metadata: { kind: existing.kind },
    before: { revokedAt: null, granted: existing.granted },
    after: { revokedAt: revokedAt.toISOString(), granted: existing.granted },
    run: async (tx) => {
      await tx.consentRecord.update({ where: { id: consentId }, data: { revokedAt } });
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
