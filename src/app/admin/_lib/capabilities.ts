/**
 * The capability model.
 *
 * A level is a CEILING, never a grant. What a person can do comes from their
 * role plus any named extra grants, minus any named blocks, clipped to what
 * their level may hold. L0 (owner) holds everything implicitly. Someone with
 * no role holds their level's standard role (`DEFAULT_ROLE_FOR_LEVEL`), never
 * nothing: "nothing" was a cliff, where the first role row anywhere silently
 * stripped every role-less person of all access.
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
  /**
   * Tutor hourly rates, package and plan prices, fee quotes. Finance, so only a
   * Super Admin can give it; `money.view` implies it.
   */
  "money.rates",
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
 * The four levels, as people say them. `viewer` is the old fifth level: it
 * reads as L3 with a view-only ceiling, and the phase17 migration moves those
 * rows to `operator` with the "Read only" role.
 */
export const LEVEL_INFO: Record<StaffLevelName, { code: string; title: string; summary: string }> = {
  owner: { code: "L0", title: "Super Admin", summary: "Everything, including finance and who gets access." },
  lead: { code: "L1", title: "Senior Admin", summary: "Runs operations across teams. Gets only what their role gives." },
  manager: { code: "L2", title: "Manager", summary: "Runs a team. Manages only the people who report to them." },
  operator: { code: "L3", title: "Executive", summary: "Does the work assigned to them." },
  viewer: { code: "L3", title: "Executive (view only)", summary: "Can look, cannot change anything." },
};

/** The levels a person can be set to. `viewer` is legacy and never offered. */
export const ASSIGNABLE_LEVELS = ["owner", "lead", "manager", "operator"] as const satisfies readonly StaffLevelName[];

/** "L2 · Manager". */
export function levelLabel(level: StaffLevelName): string {
  const info = LEVEL_INFO[level];
  return info ? `${info.code} · ${info.title}` : level;
}

/**
 * Finance is its own category: only a Super Admin (L0) can give any of these,
 * they are never in a default role, and nobody below L0 can delegate them.
 */
export const FINANCE_CAPABILITIES: ReadonlySet<Capability> = new Set<Capability>([
  "money.view",
  "money.rates",
  "money.approve",
  "payments.record",
  "payouts.manage",
  "leads.refund",
]);

export function isFinanceCapability(capability: string): boolean {
  return FINANCE_CAPABILITIES.has(capability as Capability);
}

/** True when any of these is a finance capability. */
export function containsFinance(capabilities: readonly string[]): boolean {
  return capabilities.some(isFinanceCapability);
}

/**
 * The modules (horizontal access) the capabilities group into, in the order
 * the access screens draw them. Every capability is in exactly one module;
 * `capabilities.test.ts` holds that.
 */
export const CAPABILITY_MODULES: ReadonlyArray<{ id: string; label: string; capabilities: readonly Capability[] }> = [
  { id: "people", label: "People & access", capabilities: ["people.view", "people.edit", "people.add", "access.manage"] },
  {
    id: "academics",
    label: "Tutors, students & families",
    capabilities: ["tutors.verify", "tutors.edit", "tutors.plan", "students.edit", "families.manage", "reviews.moderate"],
  },
  { id: "admissions", label: "Admissions & leads", capabilities: ["leads.view", "leads.manage", "pii.reveal"] },
  {
    id: "teaching",
    label: "Classes & Studio",
    capabilities: ["sessions.manage", "attendance.manage", "classroom.watch", "studio.moderate"],
  },
  { id: "messages", label: "Messages", capabilities: ["convos.view", "convos.send", "broadcast.send", "macros.manage"] },
  { id: "content", label: "Content & SEO", capabilities: ["content.edit", "content.publish", "seo.manage", "media.manage"] },
  { id: "automation", label: "Automation & reports", capabilities: ["automation.manage", "analytics.view", "data.export"] },
  {
    id: "system",
    label: "System",
    capabilities: ["logs.view", "platform.view", "integrations.manage", "settings.manage", "impersonate", "impersonate.write"],
  },
  {
    id: "finance",
    label: "Finance (Super Admin grants only)",
    capabilities: ["money.view", "money.rates", "money.approve", "payments.record", "payouts.manage", "leads.refund"],
  },
];

/** What a view-only person may ever hold. */
const VIEW_ONLY: readonly Capability[] = [
  "people.view",
  "leads.view",
  "convos.view",
  "analytics.view",
  "logs.view",
  "platform.view",
  "classroom.watch",
  "money.view",
  "money.rates",
];

const MANAGER_EXCLUDED: readonly Capability[] = ["settings.manage", "integrations.manage", "impersonate.write"];
const EXECUTIVE_EXCLUDED: readonly Capability[] = [
  ...MANAGER_EXCLUDED,
  "access.manage",
  "people.add",
  "impersonate",
  "automation.manage",
  "broadcast.send",
  "data.export",
  "money.approve",
  "payouts.manage",
  "studio.moderate",
];

/**
 * The most a level may hold (vertical access). A role or grant above the
 * ceiling is clipped, not refused, and the access screen says so.
 */
export function levelCeiling(level: StaffLevelName): ReadonlySet<Capability> {
  switch (level) {
    case "owner":
    case "lead":
      return new Set(CAPABILITIES);
    case "manager":
      return new Set(CAPABILITIES.filter((c) => !MANAGER_EXCLUDED.includes(c)));
    case "operator":
      return new Set(CAPABILITIES.filter((c) => !EXECUTIVE_EXCLUDED.includes(c)));
    default:
      return new Set(VIEW_ONLY);
  }
}

/**
 * The roles the phase17 migration seeds, with fixed ids so the SQL and this
 * file name the same rows. A Super Admin can rename and re-shape every one of
 * them afterwards; `role-seed.test.ts` holds the SQL and this list together.
 *
 * The first four are the old level baselines, so nobody loses work access on
 * the day this ships — except `money.view`, which the old L1 baseline handed
 * every lead. Finance is now given by name, by an L0, or not at all.
 */
export const DEFAULT_ROLES: ReadonlyArray<{
  id: string;
  name: string;
  description: string;
  capabilities: readonly Capability[];
}> = [
  {
    id: "role_senior_admin",
    name: "Senior Admin",
    description: "Runs day-to-day operations across every team: people, tutors, students, leads, classes, content and messages. No finance.",
    capabilities: [
      "people.view", "people.edit", "tutors.verify", "tutors.edit", "reviews.moderate", "students.edit",
      "families.manage", "leads.view", "leads.manage", "sessions.manage", "attendance.manage", "content.edit",
      "content.publish", "seo.manage", "media.manage", "convos.view", "convos.send", "automation.manage",
      "macros.manage", "logs.view", "analytics.view",
    ],
  },
  {
    id: "role_manager",
    name: "Manager",
    description: "Leads a team: tutors, students, leads, classes and messages for the people who report to them.",
    capabilities: [
      "people.view", "tutors.edit", "students.edit", "leads.view", "leads.manage", "sessions.manage",
      "attendance.manage", "content.edit", "media.manage", "convos.view", "convos.send", "analytics.view",
    ],
  },
  {
    id: "role_executive",
    name: "Executive",
    description: "Works their own leads, classes and messages.",
    capabilities: [
      "people.view", "leads.view", "leads.manage", "sessions.manage", "attendance.manage", "content.edit",
      "convos.view", "convos.send",
    ],
  },
  {
    id: "role_read_only",
    name: "Read only",
    description: "Can look at people, leads and conversations. Cannot change anything.",
    capabilities: ["people.view", "leads.view", "convos.view"],
  },
  {
    id: "role_admissions",
    name: "Admissions Executive",
    description: "Works enquiries and demo requests through to a booked class.",
    capabilities: ["people.view", "leads.view", "leads.manage", "convos.view", "convos.send"],
  },
  {
    id: "role_academic_coordinator",
    name: "Academic Coordinator",
    description: "Looks after students and families: schedules, attendance, classes and parent messages.",
    capabilities: [
      "people.view", "students.edit", "families.manage", "sessions.manage", "attendance.manage", "classroom.watch",
      "leads.view", "convos.view", "convos.send",
    ],
  },
  {
    id: "role_tutor_success",
    name: "Tutor Success Manager",
    description: "Onboards, verifies and supports tutors; watches class quality and reviews.",
    capabilities: [
      "people.view", "tutors.verify", "tutors.edit", "reviews.moderate", "sessions.manage", "attendance.manage",
      "classroom.watch", "convos.view", "convos.send",
    ],
  },
  {
    id: "role_support",
    name: "Support Executive",
    description: "Answers parents, students and tutors in the inbox.",
    capabilities: ["people.view", "leads.view", "convos.view", "convos.send", "macros.manage"],
  },
  {
    id: "role_content_seo",
    name: "Content & SEO",
    description: "Writes and publishes pages, blog posts and media; looks after SEO.",
    capabilities: ["content.edit", "content.publish", "seo.manage", "media.manage", "analytics.view"],
  },
  {
    id: "role_finance",
    name: "Finance & Accounts",
    description: "Payments, payouts, refunds, rates and approvals. Only a Super Admin can give this role.",
    capabilities: [
      "people.view", "money.view", "money.rates", "payments.record", "money.approve", "payouts.manage", "leads.refund",
    ],
  },
];

/** The role the migration gives each existing level. Owners need none. */
export const DEFAULT_ROLE_FOR_LEVEL: Record<Exclude<StaffLevelName, "owner">, string> = {
  lead: "role_senior_admin",
  manager: "role_manager",
  operator: "role_executive",
  viewer: "role_read_only",
};

/** The capabilities of a default role, by id. */
export function defaultRoleCapabilities(roleId: string): readonly Capability[] {
  return DEFAULT_ROLES.find((role) => role.id === roleId)?.capabilities ?? [];
}

/**
 * The standard role for a level: what someone at it holds when they have no
 * role. None for L0, who holds everything. From this list, not the database,
 * so seeding or editing a role row never changes a role-less person's access.
 */
export function standardRoleFor(level: StaffLevelName): (typeof DEFAULT_ROLES)[number] | null {
  if (level === "owner") return null;
  return DEFAULT_ROLES.find((role) => role.id === DEFAULT_ROLE_FOR_LEVEL[level]) ?? null;
}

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

/**
 * The standard role's capabilities for a level: what a role-less person holds,
 * before the migration and after it alike.
 */
export function levelCapabilities(level: StaffLevelName): ReadonlySet<Capability> {
  if (level === "owner") return new Set(CAPABILITIES);
  return new Set(defaultRoleCapabilities(DEFAULT_ROLE_FOR_LEVEL[level]));
}

export type GrantLike = {
  capability: string;
  expiresAt?: Date | string | null;
  /** "allow" (default) adds the capability; "deny" blocks it whatever the role says. */
  effect?: string | null;
};

/** A grant with a past `expiresAt` confers nothing. */
export function isGrantActive(grant: GrantLike, now: Date = new Date()): boolean {
  if (!grant.expiresAt) return true;
  const expires = grant.expiresAt instanceof Date ? grant.expiresAt : new Date(grant.expiresAt);
  if (Number.isNaN(expires.getTime())) return false;
  return expires.getTime() > now.getTime();
}

/**
 * The role a person holds, for working out their access. `null` and
 * `undefined` both mean "no role" (or roles not loaded yet): their level's
 * standard role stands in.
 */
export type RoleLike = { capabilities: readonly string[] } | null | undefined;

export type CapabilitySource = "owner" | "role" | "grant";

export type ResolvedAccess = {
  capabilities: ReadonlySet<Capability>;
  /** Where each held capability came from. */
  source: ReadonlyMap<Capability, CapabilitySource>;
  /** Blocked on this person by name, whatever their role gives. */
  denied: ReadonlySet<Capability>;
  /** Given by the role or a grant but above what their level may hold. */
  clipped: ReadonlySet<Capability>;
};

/**
 * A person's access, worked out the one way every gate uses:
 *
 *   L0 → everything.
 *   Otherwise (role ∪ active allow-grants) − active deny-grants, ∩ the level's
 *   ceiling. `money.view` implies `money.rates` unless rates are denied.
 *
 * An unknown capability string is ignored rather than trusted, so a stale row
 * left by an older build cannot widen access.
 */
export function resolveAccess(
  level: StaffLevelName,
  grants: readonly GrantLike[] = [],
  now: Date = new Date(),
  role?: RoleLike,
): ResolvedAccess {
  if (level === "owner") {
    const all = new Set<Capability>(CAPABILITIES);
    return {
      capabilities: all,
      source: new Map([...all].map((c) => [c, "owner" as const])),
      denied: new Set(),
      clipped: new Set(),
    };
  }

  const roleCaps = role ? role.capabilities : levelCapabilities(level);
  const offered = new Map<Capability, CapabilitySource>();
  for (const capability of roleCaps) if (isCapability(capability)) offered.set(capability, "role");

  const denied = new Set<Capability>();
  for (const grant of grants) {
    if (!isGrantActive(grant, now) || !isCapability(grant.capability)) continue;
    if (grant.effect === "deny") denied.add(grant.capability);
    else if (!offered.has(grant.capability)) offered.set(grant.capability, "grant");
  }

  const ceiling = levelCeiling(level);
  const capabilities = new Set<Capability>();
  const source = new Map<Capability, CapabilitySource>();
  const clipped = new Set<Capability>();
  for (const [capability, from] of offered) {
    if (denied.has(capability)) continue;
    if (!ceiling.has(capability)) {
      clipped.add(capability);
      continue;
    }
    capabilities.add(capability);
    source.set(capability, from);
  }
  if (capabilities.has("money.view") && !capabilities.has("money.rates") && !denied.has("money.rates")) {
    capabilities.add("money.rates");
    source.set("money.rates", source.get("money.view")!);
  }
  return { capabilities, source, denied, clipped };
}

/** The full capability set for a person. See `resolveAccess`. */
export function effectiveCapabilities(
  level: StaffLevelName,
  grants: readonly GrantLike[] = [],
  now: Date = new Date(),
  role?: RoleLike,
): ReadonlySet<Capability> {
  return resolveAccess(level, grants, now, role).capabilities;
}

/* -------------------------------------------------------------------------- */
/* Record reach (vertical data scope)                                         */
/* -------------------------------------------------------------------------- */

/**
 * Whose records a person sees on the surfaces that have an owner: the demand
 * pipeline (Lead.ownerId / teamId) and the work queue (WorkItem.assigneeId).
 * Territory (city, state…) still narrows everything on top of this.
 */
export const DATA_REACH = ["all", "team", "own"] as const;
export type DataReach = (typeof DATA_REACH)[number];

export const REACH_LABELS: Record<DataReach, string> = {
  all: "All records",
  team: "Their team's records",
  own: "Only records assigned to them",
};

export function isDataReach(value: unknown): value is DataReach {
  return typeof value === "string" && (DATA_REACH as readonly string[]).includes(value);
}

/** What a new person at this level starts with. */
export function defaultReachForLevel(level: StaffLevelName): DataReach {
  if (level === "owner" || level === "lead") return "all";
  if (level === "manager") return "team";
  return "own";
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
  "money.rates": "See rates & prices",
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
