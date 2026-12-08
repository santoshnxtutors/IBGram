/**
 * The capability model.
 *
 * Levels set the ceiling; grants open specific doors. Owner holds everything
 * implicitly, and nobody else holds anything implicitly — the default is no.
 *
 * This file is deliberately free of imports so it can be used from a server
 * component, a route handler, a test, or a client component that only needs the
 * label for a capability.
 */

export const STAFF_LEVELS = ["owner", "lead", "manager", "operator", "viewer"] as const;
export type StaffLevelName = (typeof STAFF_LEVELS)[number];

/** Lower is more senior. Used for "can this person act on that person?". */
export const LEVEL_RANK: Record<StaffLevelName, number> = {
  owner: 0,
  lead: 1,
  manager: 2,
  operator: 3,
  viewer: 4,
};

export const CAPABILITIES = [
  // people
  "people.view",
  "people.edit",
  "people.add",
  "access.manage",
  // tutors & students
  "tutors.verify",
  "tutors.edit",
  "tutors.plan",
  "reviews.moderate",
  "students.edit",
  "families.manage",
  // demand
  "leads.view",
  "leads.manage",
  "leads.refund",
  "pii.reveal",
  // teaching
  "sessions.manage",
  "attendance.manage",
  "classroom.watch",
  /**
   * Mute, remove, end a class, erase a room's board — Phase 11's moderation.
   *
   * Deliberately separate from `classroom.watch`, and deliberately absent from
   * every level baseline below. Watching is a read an operator does all day;
   * reaching into a live lesson between a tutor and a child is not, and the
   * default for it has to be no. Only an owner holds it implicitly; anyone else
   * needs an explicit, reasoned grant.
   */
  "studio.moderate",
  // money
  "money.view",
  "money.approve",
  "payments.record",
  "payouts.manage",
  // content
  "content.edit",
  "content.publish",
  "seo.manage",
  "media.manage",
  // conversations
  "convos.view",
  "convos.send",
  "broadcast.send",
  // automation
  "automation.manage",
  "macros.manage",
  // observability
  "logs.view",
  "analytics.view",
  "data.export",
  "platform.view",
  // system
  "integrations.manage",
  "settings.manage",
  "impersonate",
  /**
   * The second grant view-as needs before it may change anything. Without it a
   * session is read-only, whoever started it; with it, writing is still opt-in
   * per session ("Act as", typed confirmation).
   */
  "impersonate.write",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

const CAPABILITY_SET = new Set<string>(CAPABILITIES);

export function isCapability(value: string): value is Capability {
  return CAPABILITY_SET.has(value);
}

/**
 * What a level grants before any per-person grants are applied.
 *
 * Deliberately conservative: a manager can see and run their team's work but
 * cannot change access, move money, or publish content. Everything beyond the
 * baseline is an explicit, reasoned grant.
 */
const LEVEL_BASELINE: Record<StaffLevelName, readonly Capability[]> = {
  // Owner is special-cased in `levelCapabilities`; listed here for completeness.
  owner: CAPABILITIES,

  lead: [
    "people.view",
    "people.edit",
    "tutors.verify",
    "tutors.edit",
    "reviews.moderate",
    "students.edit",
    "families.manage",
    "leads.view",
    "leads.manage",
    "sessions.manage",
    "attendance.manage",
    "money.view",
    "content.edit",
    "content.publish",
    "seo.manage",
    "media.manage",
    "convos.view",
    "convos.send",
    "automation.manage",
    "macros.manage",
    "logs.view",
    "analytics.view",
  ],

  manager: [
    "people.view",
    "tutors.edit",
    "students.edit",
    "leads.view",
    "leads.manage",
    "sessions.manage",
    "attendance.manage",
    "content.edit",
    "media.manage",
    "convos.view",
    "convos.send",
    "analytics.view",
  ],

  operator: [
    "people.view",
    "leads.view",
    "leads.manage",
    "sessions.manage",
    "attendance.manage",
    "content.edit",
    "convos.view",
    "convos.send",
  ],

  viewer: ["people.view", "leads.view", "convos.view"],
};

/** The capabilities a level grants on its own. Owner always holds all of them. */
/**
 * The old 4 admin roles mapped onto the new 5 levels.
 *
 * Lives here rather than in the cutover script because the access gate needs
 * it too: until the StaffMember table exists, the only thing identifying a
 * signed-in admin is their legacy session role, and the gate and the migration
 * must agree about what that role means. Two copies would eventually disagree.
 */
export const LEGACY_ROLE_TO_LEVEL: Record<string, StaffLevelName> = {
  owner: "owner",
  admin: "lead",
  editor: "operator",
  viewer: "viewer",
};

export function levelCapabilities(level: StaffLevelName): ReadonlySet<Capability> {
  if (level === "owner") return new Set(CAPABILITIES);
  return new Set(LEVEL_BASELINE[level] ?? []);
}

export type GrantLike = {
  capability: string;
  expiresAt?: Date | string | null;
};

/** A grant with a past `expiresAt` confers nothing. */
export function isGrantActive(grant: GrantLike, now: Date = new Date()): boolean {
  if (!grant.expiresAt) return true;
  const expires = grant.expiresAt instanceof Date ? grant.expiresAt : new Date(grant.expiresAt);
  if (Number.isNaN(expires.getTime())) return false;
  return expires.getTime() > now.getTime();
}

/**
 * The full capability set for a person: the level baseline plus every active,
 * recognised grant. An unknown capability string is ignored rather than trusted,
 * so a stale row left by an older build cannot widen access.
 */
export function effectiveCapabilities(
  level: StaffLevelName,
  grants: readonly GrantLike[] = [],
  now: Date = new Date(),
): ReadonlySet<Capability> {
  const set = new Set(levelCapabilities(level));
  if (level === "owner") return set;

  for (const grant of grants) {
    if (!isGrantActive(grant, now)) continue;
    if (!isCapability(grant.capability)) continue;
    set.add(grant.capability);
  }
  return set;
}

/**
 * Can `actor` act on `target`? Nobody may act on someone more senior, and
 * nobody may act on a peer at their own level except an owner.
 */
export function outranks(actor: StaffLevelName, target: StaffLevelName): boolean {
  if (actor === "owner") return true;
  return LEVEL_RANK[actor] < LEVEL_RANK[target];
}

/** Capabilities that must never be exercised without a typed reason. */
export const REASON_REQUIRED: ReadonlySet<Capability> = new Set<Capability>([
  "access.manage",
  "pii.reveal",
  "money.approve",
  "payments.record",
  "payouts.manage",
  "leads.refund",
  "impersonate",
  "impersonate.write",
  "data.export",
]);

export function requiresReason(capability: Capability): boolean {
  return REASON_REQUIRED.has(capability);
}

/** The shortest reason a reason-gated or destructive action accepts: a sentence, not "x". */
export const MIN_REASON_LENGTH = 8;

/** Human labels for the access-review screen. */
export const CAPABILITY_LABELS: Record<Capability, string> = {
  "people.view": "See people",
  "people.edit": "Edit people",
  "people.add": "Add a person",
  "access.manage": "Change access",
  "tutors.verify": "Verify tutor documents",
  "tutors.edit": "Edit tutors",
  "tutors.plan": "Manage tutor plans",
  "reviews.moderate": "Moderate reviews",
  "students.edit": "Edit students",
  "families.manage": "Manage families",
  "leads.view": "See leads",
  "leads.manage": "Work leads",
  "leads.refund": "Refund a lead",
  "pii.reveal": "Reveal contact details",
  "sessions.manage": "Manage sessions",
  "attendance.manage": "Mark attendance",
  "classroom.watch": "Watch a classroom",
  "studio.moderate": "Moderate a live classroom",
  "money.view": "See money",
  "money.approve": "Approve money",
  "payments.record": "Record a payment",
  "payouts.manage": "Manage payouts",
  "content.edit": "Edit content",
  "content.publish": "Publish content",
  "seo.manage": "Manage SEO",
  "media.manage": "Manage media",
  "convos.view": "Read conversations",
  "convos.send": "Send messages",
  "broadcast.send": "Send broadcasts",
  "automation.manage": "Manage automation",
  "macros.manage": "Manage macros",
  "logs.view": "Read logs",
  "analytics.view": "See analytics",
  "data.export": "Export data",
  "platform.view": "See platform health",
  "integrations.manage": "Manage integrations",
  "settings.manage": "Change settings",
  impersonate: "View as another user",
  "impersonate.write": "Make changes while viewing as another user",
};
