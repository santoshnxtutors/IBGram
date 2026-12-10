/**
 * Who may see a student's record, and on what basis.
 *
 * studentplan.md §S6 ("Parent & family") and decision 1 — "parent as a
 * first-class account … one account with two postures beats a second portal".
 * Gap G2: there was no parent at all, and in Indian K-12 the parent pays,
 * chooses and worries.
 *
 * This is a security boundary, so it is a pure module with no database in it.
 * The rules are the part that has to be exercised exhaustively, and a rule
 * that can only be run against a live database is a rule nobody runs.
 *
 * Three invariants hold throughout, and each one is a specific bug this file
 * exists to prevent:
 *
 *   1. **Deny by default.** A scope is refused unless a named rule grants it,
 *      and an unrecognised permission key is a refusal rather than a grant. A
 *      typo in a settings form, or a key injected into a stored JSON blob,
 *      must not be able to widen what a parent sees.
 *   2. **Family identity is checked before the role.** The case this file
 *      earns its keep on is a parent of a *different* child opening this
 *      child's page. Nothing is granted on the strength of the word "parent".
 *   3. **No clock of its own.** Memberships and invites are dated, so every
 *      function takes `now`. Timestamps stay epoch milliseconds and are never
 *      formatted here: the viewer's own timezone is the view's business, and a
 *      family posted to Dubai must not be shown an IST-shaped date.
 *
 * Nothing here is promoted on `FamilyMember.isPrimary`. The schema has no
 * parent-to-child link inside a family, only membership of a household, so
 * "this parent, that child" is answered by a shared `familyId` and nothing
 * else. Inventing a narrower link would mean inventing data.
 *
 * Every function here has a caller, and the parent posture is in scope rather
 * than half-built: `inviteParent` mints the link (Account), `acceptInvite`
 * spends it (`/family/accept/[token]`), and `parentScope` and `parentCanSee`
 * decide what the parent then reads — the Account page's own list and, through
 * `childView` in `payments.ts`, a child's classes (with the lesson notes a
 * tutor shared) and payments at `?child=`.
 */

/** What Prisma hands back (`Date`), what JSON hands back (an ISO string), and
 *  what a test hands in (a number). A scope check must not depend on which
 *  side of the serialisation boundary it happens to run on. */
export type Timestamp = Date | string | number;

/**
 * Epoch milliseconds, or `null` when the value is absent **or unreadable**.
 *
 * Callers must not treat those two the same: for `leftAt`, absent means "still
 * a member" and unreadable means "we do not know", and collapsing them would
 * turn a corrupt row into a grant. `membershipState` keeps them apart.
 * Returning `null` rather than `NaN` is deliberate — every comparison against
 * `NaN` is false, so a `NaN` deadline would read as "not expired".
 */
export function toEpoch(value: Timestamp | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** `FamilyMember`, as the loader reads it, plus the two `User` columns a
 *  switcher cannot work without. `role` is a free `String` column in the
 *  schema, so it is typed as `string` here and validated, not trusted. */
export type FamilyMemberRow = {
  familyId: string;
  userId: string;
  role: string;
  isPrimary?: boolean;
  /**
   * `FamilyMember.permissions`, straight from the Json column.
   *
   * Typed as unknown values on purpose: it can hold whatever an older release
   * or a bad write left there. `sanitiseParentPermissions()` is the only thing
   * that decides what any of it means, and it keeps exactly `true` on a known
   * optional scope.
   *
   * Null means no explicit grant was ever made, which is NOT the same as `{}`
   * — "granted nothing optional". Both end up at the always-on scopes today;
   * they are different sentences to an auditor and are kept apart.
   */
  permissions?: Readonly<Record<string, unknown>> | null;
  joinedAt: Timestamp;
  leftAt?: Timestamp | null;
  /** Joined from `User`. A switcher of opaque cuids is unusable. */
  displayName?: string | null;
  avatarUrl?: string | null;
};

export type StudentRef = {
  userId: string;
  /** `null` for a student who is in no household yet, which is most of them
   *  until a parent is invited. */
  familyId: string | null;
};

/** The roles that can look at another member's record. `guardian` is in the
 *  schema's own list of role values and behaves exactly like `parent`. */
export const PARENT_ROLES: readonly string[] = ["parent", "guardian"];

/** Lower-cased and trimmed, because `role` is a free text column and "Parent"
 *  from a CSV import is the same relationship as "parent". The normalisation
 *  widens nothing: an unknown string is still unknown. */
export function normaliseRole(role: string | null | undefined): string {
  return typeof role === "string" ? role.trim().toLowerCase() : "";
}

export type MembershipState = "active" | "ended" | "not-started" | "unreadable";

/**
 * Is this membership in force at `now`?
 *
 * `FamilyMember` is dated rather than deleted — the schema says so, so that a
 * payment made while somebody was in the family stays explainable. That means
 * the row existing is not the same as the row being current, and the two
 * boundaries below are the ones a date comparison usually gets wrong:
 *
 *   - `joinedAt === now` is **active**. Accepting an invite grants access in
 *     the same request that writes the row; a strict `>` would bounce the
 *     parent off their own child's page for a millisecond.
 *   - `leftAt === now` is **ended**. The instant a removal is recorded it is
 *     in force. A strict `>` leaves a removed parent one tick of access, and
 *     "revoking a permission takes effect immediately" is a stated S6 test.
 */
export function membershipState(
  member: Pick<FamilyMemberRow, "joinedAt" | "leftAt">,
  now: Timestamp,
): MembershipState {
  const at = toEpoch(now);
  const joined = toEpoch(member.joinedAt);
  if (at === null || joined === null) return "unreadable";
  if (joined > at) return "not-started";
  if (member.leftAt !== null && member.leftAt !== undefined) {
    const left = toEpoch(member.leftAt);
    if (left === null) return "unreadable";
    if (left <= at) return "ended";
  }
  return "active";
}

/**
 * Everything a parent could be shown. Deliberately short: these are the four
 * surfaces §S6 names, and a scope with no page behind it is a grant waiting to
 * be misread.
 */
export const PARENT_SCOPES = ["classes", "attendance", "money", "chat"] as const;
export type ParentScopeKey = (typeof PARENT_SCOPES)[number];

/**
 * Promoted for any linked parent: §S6 says "money always, chat optionally,
 * attendance always", and "Done when … sees their child's classes, attendance
 * and payments". Promoted means the student cannot switch it off — the parent
 * settles the invoice and is answerable for the absences.
 */
export const ALWAYS_PARENT_SCOPES: readonly ParentScopeKey[] = ["classes", "attendance", "money"];

/** The scopes a student actually chooses. Everything else is promoted. */
export const OPTIONAL_PARENT_SCOPES: readonly ParentScopeKey[] = PARENT_SCOPES.filter(
  (scope) => !ALWAYS_PARENT_SCOPES.includes(scope),
);

/** Only the optional scopes are stored. A stored `money: false` would be a lie
 *  a settings screen could render, and a lie about money is the worst kind on
 *  this page. */
export type ParentPermissionMap = Readonly<Partial<Record<ParentScopeKey, boolean>>>;

/**
 * Narrow whatever is stored down to permissions that mean something.
 *
 * The input is typed as unknown values on purpose: it arrives from a JSON
 * column, a form body, or an older release's shape. Only a known **optional**
 * scope set to exactly `true` survives — `"true"`, `1` and `{}` are all truthy
 * in JavaScript and none of them is a consent.
 */
export function sanitiseParentPermissions(
  raw: Readonly<Record<string, unknown>> | null | undefined,
): ParentPermissionMap {
  const out: Partial<Record<ParentScopeKey, boolean>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const scope of OPTIONAL_PARENT_SCOPES) {
    if (raw[scope] === true) out[scope] = true;
  }
  return out;
}

export type ParentDenyReason =
  /** The child is in no household, so there is nobody to be a parent of. */
  | "student-not-in-family"
  /** The classic one: a parent of another child, holding a real parent row. */
  | "not-a-family-member"
  /** Role is `student`, or a string we do not recognise. */
  | "not-a-parent"
  /** Self-access routed through the parent path — a swapped-ids bug, not a
   *  permission question. */
  | "is-the-student"
  | "membership-ended"
  | "membership-not-started"
  /** A date column we could not read. Unknown is a denial here. */
  | "membership-unreadable"
  /** The student has not granted it, or has revoked it. */
  | "not-permitted";

export type ScopeVerdict =
  | { scope: ParentScopeKey; allowed: true; basis: "always" | "permitted" }
  | { scope: ParentScopeKey; allowed: false; reason: ParentDenyReason };

/**
 * Plain data, with no methods: this crosses the server/client boundary to the
 * settings screen, which renders every scope with its reason, while a route
 * handler gates on one. Both read the same object, so they cannot disagree.
 */
export type ParentScope = {
  familyId: string | null;
  allowed: readonly ParentScopeKey[];
  verdicts: readonly ScopeVerdict[];
};

function denyAll(familyId: string | null, reason: ParentDenyReason): ParentScope {
  return {
    familyId,
    allowed: [],
    verdicts: PARENT_SCOPES.map((scope) => ({ scope, allowed: false, reason })),
  };
}

/**
 * Exactly what this parent may see about this child.
 *
 * The relationship is checked before any scope is considered, and in this
 * order: household, identity, role, then whether the membership is in force.
 * Only then does a per-scope decision happen. Reversing any two of those would
 * let a stale or foreign membership answer a scope question.
 */
export function parentScope(
  student: StudentRef,
  parent: FamilyMemberRow,
  permissions: Readonly<Record<string, unknown>> | null | undefined,
  now: Timestamp,
): ParentScope {
  const familyId = student?.familyId ?? null;
  if (!familyId) return denyAll(null, "student-not-in-family");
  if (!parent?.familyId || parent.familyId !== familyId) return denyAll(familyId, "not-a-family-member");
  // Before the role check: a row saying the student is their own parent is a
  // bug somewhere upstream, and answering it "yes" would hide the bug.
  if (parent.userId && parent.userId === student.userId) return denyAll(familyId, "is-the-student");
  if (!PARENT_ROLES.includes(normaliseRole(parent.role))) return denyAll(familyId, "not-a-parent");

  const state = membershipState(parent, now);
  if (state === "ended") return denyAll(familyId, "membership-ended");
  if (state === "not-started") return denyAll(familyId, "membership-not-started");
  if (state === "unreadable") return denyAll(familyId, "membership-unreadable");

  const granted = sanitiseParentPermissions(permissions);
  const verdicts: ScopeVerdict[] = PARENT_SCOPES.map((scope) => {
    if (ALWAYS_PARENT_SCOPES.includes(scope)) return { scope, allowed: true, basis: "always" };
    if (granted[scope] === true) return { scope, allowed: true, basis: "permitted" };
    return { scope, allowed: false, reason: "not-permitted" };
  });

  return {
    familyId,
    allowed: verdicts.filter((v): v is Extract<ScopeVerdict, { allowed: true }> => v.allowed).map((v) => v.scope),
    verdicts,
  };
}

/**
 * Gate on one scope, when the scope name came from outside — a route segment, a
 * query parameter, an older client. An unknown name is `false` rather than a
 * thrown error, so a gate can never be skipped by sending something odd.
 */
export function parentCanSee(scope: ParentScope, key: string): boolean {
  return (PARENT_SCOPES as readonly string[]).includes(key) && scope.allowed.includes(key as ParentScopeKey);
}

// ---------------------------------------------------------------------------
// Inviting a parent
// ---------------------------------------------------------------------------

export type ParentInviteChannel = "email" | "phone";

/**
 * One row of `ParentInvite`, in epoch milliseconds.
 *
 * The table is real. This type is what a loader maps a Prisma row onto before
 * any rule is asked about it, so the rules below never see a `Date` on one code
 * path and an ISO string on another.
 *
 * `token` is taken as an argument rather than generated: a pure function with a
 * random number generator inside is untestable, and two callers would mint two
 * tokens for one invite. The mint action is the one place that generates it.
 */
export type ParentInvite = {
  token: string;
  familyId: string;
  studentId: string;
  invitedByUserId: string;
  channel: ParentInviteChannel;
  /** Normalised, so the comparison on accept is not a string-equality bet on
   *  how somebody happened to type their own address. */
  to: string;
  permissions: ParentPermissionMap;
  createdAt: number;
  expiresAt: number;
  acceptedAt: number | null;
  revokedAt: number | null;
};

/**
 * Seven days. §S6 asks for "a passwordless family link for a parent who will
 * not create an account", so this token *is* the credential and it cannot be
 * open-ended. Seven days still survives a parent who opens email once a week.
 */
export const PARENT_INVITE_TTL_MS = 7 * 24 * 60 * 60_000;

export type InviteState = "pending" | "accepted" | "revoked" | "expired" | "unreadable";

/**
 * What one stored invite means at `now` — the single ordering of its outcomes.
 *
 * `acceptInvite` below calls this rather than re-testing the three columns, and
 * the account panel calls it to decide which invites it may offer to revoke. A
 * second copy of the precedence would eventually disagree, and the way it would
 * disagree is a panel offering "revoke" on a link somebody has already used.
 *
 * The order is the message, not the column order:
 *
 *   - **accepted before revoked before expired.** A used link that has since
 *     gone past its date must still read "already used", because that is what
 *     tells a parent to sign in instead of asking for another one. A withdrawn
 *     link reads "revoked", because "expired" would invite a resend of
 *     something the student deliberately took back.
 *   - **`expiresAt === now` is expired.** The deadline is the first moment the
 *     link is dead, not the last moment it works: a passwordless credential
 *     rounds against itself.
 *   - **`unreadable` is not `pending`.** A deadline we cannot parse is reported
 *     as unknown rather than treated as live. `toEpoch` returns `null` and not
 *     `NaN` exactly so this cannot be reached by accident — every comparison
 *     against `NaN` is false, so a `NaN` deadline would have read as "not
 *     expired", which is the wrong way for a credential to fail.
 */
export function inviteState(
  /**
   * Timestamps rather than `Pick<ParentInvite, …>`, so a Prisma row goes
   * straight in. Both callers read the table, Prisma hands back `Date`, and a
   * signature that demanded epoch milliseconds would make every caller
   * remember to convert — the failure mode being a forgotten `.getTime()`
   * silently reporting a live link as `unreadable`.
   */
  invite: { expiresAt: Timestamp; acceptedAt?: Timestamp | null; revokedAt?: Timestamp | null },
  now: Timestamp,
): InviteState {
  if (invite?.acceptedAt !== null && invite?.acceptedAt !== undefined) return "accepted";
  if (invite.revokedAt !== null && invite.revokedAt !== undefined) return "revoked";
  const at = toEpoch(now);
  const deadline = toEpoch(invite.expiresAt);
  if (at === null || deadline === null) return "unreadable";
  return at >= deadline ? "expired" : "pending";
}

const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

/** Shortest national number worth comparing; India is 10, and E.164 allows up
 *  to 15 digits including the country code. */
const MIN_PHONE_DIGITS = 10;
const MAX_PHONE_DIGITS = 15;

/**
 * Normalise what the student typed into something storable and comparable.
 * Returns `null` when it is not a usable address — an invite that can never be
 * matched on accept is worse than a refused one, because nobody finds out
 * until the parent is already stuck.
 */
export function normaliseRecipient(channel: ParentInviteChannel, raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  if (channel === "email") {
    const email = raw.trim().toLowerCase();
    return EMAIL_RE.test(email) ? email : null;
  }
  const digits = raw.replace(/\D+/g, "");
  return digits.length >= MIN_PHONE_DIGITS && digits.length <= MAX_PHONE_DIGITS ? digits : null;
}

/**
 * Do these two addresses belong to the same person?
 *
 * Email is exact after normalising. Phone compares the last ten digits,
 * because a parent invited as `+91 98765 43210` signs in as `9876543210`, and
 * refusing that is a support call every single time. The suffix rule can in
 * principle collide across countries; it is acceptable only because the invite
 * token is the actual credential and this check is the second factor, not the
 * first.
 */
export function sameRecipient(
  channel: ParentInviteChannel,
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const left = normaliseRecipient(channel, a);
  const right = normaliseRecipient(channel, b);
  if (!left || !right) return false;
  if (channel === "email") return left === right;
  return left.slice(-MIN_PHONE_DIGITS) === right.slice(-MIN_PHONE_DIGITS);
}

export type InviteParentInput = {
  token: string;
  familyId: string;
  studentId: string;
  invitedByUserId: string;
  channel: ParentInviteChannel;
  to: string;
  permissions?: Readonly<Record<string, unknown>> | null;
  ttlMs?: number;
};

export type InviteParentError =
  | "missing-token"
  | "missing-family"
  | "missing-student"
  | "missing-inviter"
  | "bad-channel"
  | "bad-recipient"
  | "bad-ttl"
  | "bad-clock";

export type InviteParentResult =
  | { ok: true; invite: ParentInvite }
  | { ok: false; error: InviteParentError };

/** Build the invite row, or say why it cannot be built. Every field is
 *  validated, because this runs at a trust boundary: the student's form. */
export function inviteParent(input: InviteParentInput, now: Timestamp): InviteParentResult {
  const createdAt = toEpoch(now);
  if (createdAt === null) return { ok: false, error: "bad-clock" };
  if (!input?.token?.trim()) return { ok: false, error: "missing-token" };
  if (!input.familyId?.trim()) return { ok: false, error: "missing-family" };
  if (!input.studentId?.trim()) return { ok: false, error: "missing-student" };
  if (!input.invitedByUserId?.trim()) return { ok: false, error: "missing-inviter" };
  if (input.channel !== "email" && input.channel !== "phone") return { ok: false, error: "bad-channel" };

  const to = normaliseRecipient(input.channel, input.to);
  if (!to) return { ok: false, error: "bad-recipient" };

  const ttlMs = input.ttlMs ?? PARENT_INVITE_TTL_MS;
  // A zero or negative TTL mints an invite that is already dead; a non-finite
  // one mints a permanent credential. Both are refused rather than clamped, so
  // the caller's bug surfaces at the caller.
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return { ok: false, error: "bad-ttl" };

  return {
    ok: true,
    invite: {
      token: input.token.trim(),
      familyId: input.familyId.trim(),
      studentId: input.studentId.trim(),
      invitedByUserId: input.invitedByUserId.trim(),
      channel: input.channel,
      to,
      permissions: sanitiseParentPermissions(input.permissions),
      createdAt,
      expiresAt: createdAt + ttlMs,
      acceptedAt: null,
      revokedAt: null,
    },
  };
}

export type InviteAcceptor = {
  userId: string;
  email?: string | null;
  phone?: string | null;
};

/** The `FamilyMember` to insert, plus the permissions to store beside it. */
export type PendingFamilyMember = {
  familyId: string;
  userId: string;
  role: "parent";
  /** Never primary from an invite. The student invited a viewer, not an owner
   *  of the household's records. */
  isPrimary: false;
  joinedAt: number;
  permissions: ParentPermissionMap;
};

export type AcceptInviteError =
  | "bad-invite"
  | "bad-clock"
  | "missing-user"
  | "already-used"
  | "revoked"
  | "expired"
  | "is-the-student"
  | "wrong-recipient";

export type AcceptInviteResult =
  | { ok: true; member: PendingFamilyMember; acceptedAt: number }
  | { ok: false; error: AcceptInviteError };

/**
 * Accept an invite, or say why not.
 *
 * The lifecycle refusals — used, revoked, expired — come from `inviteState` so
 * that the panel offering "revoke" and the route accepting a link read one
 * ordering. What stays here is the order the rest sit in, which is also chosen
 * rather than incidental: **wrong-recipient is last**, so a forwarded link that
 * is also stale does not reveal that the address did not match.
 */
export function acceptInvite(
  invite: ParentInvite,
  acceptor: InviteAcceptor,
  now: Timestamp,
): AcceptInviteResult {
  const at = toEpoch(now);
  if (at === null) return { ok: false, error: "bad-clock" };
  if (!invite?.token?.trim() || !invite.familyId?.trim() || !invite.studentId?.trim()) {
    return { ok: false, error: "bad-invite" };
  }
  if (invite.channel !== "email" && invite.channel !== "phone") return { ok: false, error: "bad-invite" };
  if (!Number.isFinite(invite.expiresAt)) return { ok: false, error: "bad-invite" };
  if (!acceptor?.userId?.trim()) return { ok: false, error: "missing-user" };

  const state = inviteState(invite, at);
  if (state === "accepted") return { ok: false, error: "already-used" };
  if (state === "revoked") return { ok: false, error: "revoked" };
  if (state === "expired") return { ok: false, error: "expired" };
  // Unreachable while `expiresAt` is finite and the clock read — both checked
  // above — and refused rather than assumed live, because the one way to get
  // here is a row we cannot date and a credential we cannot date is not valid.
  if (state !== "pending") return { ok: false, error: "bad-invite" };
  if (acceptor.userId.trim() === invite.studentId.trim()) return { ok: false, error: "is-the-student" };

  const offered = invite.channel === "email" ? acceptor.email : acceptor.phone;
  if (!sameRecipient(invite.channel, invite.to, offered)) return { ok: false, error: "wrong-recipient" };

  return {
    ok: true,
    acceptedAt: at,
    member: {
      familyId: invite.familyId.trim(),
      userId: acceptor.userId.trim(),
      role: "parent",
      isPrimary: false,
      joinedAt: at,
      // Re-sanitised rather than copied: the row has been sitting in a table
      // since it was written, and this is the last point before it becomes a
      // live grant.
      permissions: sanitiseParentPermissions(invite.permissions),
    },
  };
}

// ---------------------------------------------------------------------------
// The parents a child's tutors may talk to
// ---------------------------------------------------------------------------

/**
 * Every parent who may message this child's tutors: an active parent or
 * guardian place, in a household the child is an active student of, whose
 * grant carries `chat` — the scope the student switches on for messaging.
 *
 * The reverse of `childSwitcher` + `parentScope`, through those same rules, so
 * a tutor's list of parents and the parent's own page cannot disagree. A
 * revoked grant drops the parent the moment it is recorded.
 */
export function chatParents(
  families: readonly FamilyRow[],
  childId: string,
  now: Timestamp,
): Array<{ userId: string; name: string | null }> {
  const out = new Map<string, string | null>();
  for (const family of families ?? []) {
    if (!family?.id) continue;
    const members = family.members ?? [];
    const childIsHere = members.some(
      (m) => m.userId === childId && normaliseRole(m.role) === "student" && membershipState(m, now) === "active",
    );
    if (!childIsHere) continue;

    for (const member of members) {
      if (!member.userId || member.userId === childId || out.has(member.userId)) continue;
      const scope = parentScope({ userId: childId, familyId: family.id }, member, member.permissions ?? null, now);
      if (parentCanSee(scope, "chat")) out.set(member.userId, member.displayName?.trim() || null);
    }
  }
  return [...out].map(([userId, name]) => ({ userId, name }));
}

// ---------------------------------------------------------------------------
// Switching between children
// ---------------------------------------------------------------------------

export type FamilyRow = {
  id: string;
  name: string;
  members: readonly FamilyMemberRow[];
};

export type ChildOption = {
  familyId: string;
  familyName: string;
  studentId: string;
  /** `null` when no name is on the account. The view renders that honestly;
   *  this function will not invent "Student 2" to fill the gap. */
  name: string | null;
  avatarUrl: string | null;
};

/**
 * The children this viewer may switch between.
 *
 * Derived, never passed in: a switcher built from a list somebody handed the
 * page is a switcher that can be handed one extra child. A family only
 * contributes children when the viewer holds an **active** parent or guardian
 * membership in that same family, which is the one rule that keeps a parent of
 * another child out.
 */
export function childSwitcher(
  families: readonly FamilyRow[],
  viewer: { userId: string },
  now: Timestamp,
): ChildOption[] {
  const viewerId = viewer?.userId?.trim();
  if (!viewerId) return [];

  const out: ChildOption[] = [];
  const seen = new Set<string>();

  for (const family of families ?? []) {
    if (!family?.id) continue;
    const members = family.members ?? [];
    const standing = members.find(
      (m) =>
        m.userId === viewerId &&
        PARENT_ROLES.includes(normaliseRole(m.role)) &&
        membershipState(m, now) === "active",
    );
    if (!standing) continue;

    for (const member of members) {
      if (normaliseRole(member.role) !== "student") continue;
      if (!member.userId || member.userId === viewerId) continue;
      if (membershipState(member, now) !== "active") continue;
      // A child can sit in two households (separated parents), so the key is
      // the pair, not the child: both rows are real, and each is labelled with
      // its own household name.
      const key = `${family.id}:${member.userId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const name = member.displayName?.trim();
      out.push({
        familyId: family.id,
        familyName: family.name ?? "",
        studentId: member.userId,
        name: name ? name : null,
        avatarUrl: member.avatarUrl ?? null,
      });
    }
  }

  // Named children first, alphabetically; the unnamed ones last and ordered by
  // id, so the switcher does not reshuffle between two renders of one dataset.
  return out.sort((a, b) => {
    if (a.name && b.name) return a.name.localeCompare(b.name) || a.studentId.localeCompare(b.studentId);
    if (a.name) return -1;
    if (b.name) return 1;
    return a.studentId.localeCompare(b.studentId);
  });
}
