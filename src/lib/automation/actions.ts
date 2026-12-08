import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { isMissingTableError } from "@/lib/db-errors";
import { automationEmail, tutorProfileReminderEmail } from "@/lib/emails";
import { pickOwner, type RoutingCandidate } from "@/lib/leads/routing";
import { sendGuardedEmail } from "@/lib/notifications/send";
import { builtInTemplate, loadTemplate, renderTemplate, type TemplateBody } from "@/lib/notifications/templates";
import { raiseNotification } from "@/lib/notify";

import {
  AUTOMATION_PARENT_HEADER,
  SEND_ONCE,
  type Action,
  type RunContext,
  type RunStep,
  type SubjectType,
} from "./types";

/**
 * One action, executed.
 *
 * Two properties this module is built around, both of them learned the hard
 * way by every automation engine that did not have them:
 *
 *   1. **It never throws.** The runner walks a list of actions and keeps the
 *      trace; an exception here would abandon the remaining actions AND lose
 *      the record of what the failing one was trying to do, which is exactly
 *      the information needed to fix the rule. Failures come back as a step
 *      with `status: "failed"` and a message.
 *
 *   2. **Dry run is structural, not a habit.** `ctx.dryRun` is checked once,
 *      before the switch, and the dry-run path contains no `await` at all —
 *      `describe()` is a pure function of the action and the context. A write,
 *      an email or a fetch cannot hide inside a branch that was never reached,
 *      so "dry run took a real action" is not a bug this file can develop by
 *      somebody adding a case to the switch and forgetting the guard.
 */

/**
 * A webhook gets eight seconds and no more.
 *
 * Without a deadline, one operator-configured endpoint that accepts the
 * connection and never answers holds a scheduler tick open indefinitely, and
 * the queue behind it stops. Eight is long enough for a cold serverless
 * endpoint and short enough that a tick still finishes.
 */
const WEBHOOK_TIMEOUT_MS = 8_000;

/**
 * Where a staff owner is stored, per subject type.
 *
 * Only two of the seven have one, and that is the schema talking rather than
 * an omission here: a Tutor, a StudentProfile, a Payment, a TuitionPackage and
 * a DemoBooking have no staff-owner column at all. An `assign` on one of those
 * is a rule that cannot work, so it fails and says which column is missing,
 * instead of inventing `ownerId` and dying inside Prisma with a validation
 * error nobody can read.
 */
const OWNER_COLUMN: Partial<Record<SubjectType, "ownerId" | "assigneeId">> = {
  Lead: "ownerId",
  WorkItem: "assigneeId",
};

/**
 * The only columns an automation may write with `set-field`.
 *
 * An allow-list, because `set-field` takes a column name from a Json rule
 * body: without one, an operator building a rule in the console — or anybody
 * who can edit that Json — can write `status: "deleted"`, flip
 * `Tutor.verified` (a trust decision a human makes after reading documents),
 * or change `ratePerSession`, `amount` or `sessionsUsed`, which are what the
 * ledger and the payout run read to decide what a tutor is owed. Money
 * columns and verification flags are absent on purpose and must stay absent;
 * a rule that needs one of those needs a human in the loop, not a wider list.
 *
 * Every entry here is a lifecycle fact an automation legitimately stamps: a
 * pipeline stage, a reminder timestamp, a queue status.
 */
const SET_FIELD_ALLOW: Record<SubjectType, Readonly<Record<string, Nullability>>> = {
  Lead: { stage: "required", source: "nullable", nextActionAt: "nullable", outcome: "nullable" },
  Tutor: { status: "required" },
  StudentProfile: { status: "required" },
  // Not `status`: a Payment's status is money truth, synced from Razorpay.
  Payment: { note: "nullable" },
  TuitionPackage: { status: "required" },
  DemoBooking: {
    status: "required",
    noShowAt: "nullable",
    reminder24SentAt: "nullable",
    reminder1SentAt: "nullable",
  },
  WorkItem: {
    status: "required",
    priority: "required",
    dueAt: "nullable",
    outcome: "nullable",
    needsHelp: "required",
  },
};

/**
 * Where a subject's own email address lives.
 *
 * Two shapes because the schema has two: Tutor and Payment carry the address
 * on the row, while a student's is on their User. Lead is deliberately absent
 * — a lead's address is on the intake row `sourceId` points at, and which
 * table that is depends on `sourceType`, so emailing "the lead" is not a thing
 * this executor can do without knowing the intake shape.
 */
const SUBJECT_EMAIL: Partial<
  Record<SubjectType, { column: string } | { userIdColumn: string }>
> = {
  Tutor: { column: "email" },
  Payment: { column: "customerEmail" },
  StudentProfile: { userIdColumn: "userId" },
  DemoBooking: { userIdColumn: "studentId" },
  TuitionPackage: { userIdColumn: "studentId" },
};

/**
 * The bodies an automation may send, by `templateKey`.
 *
 * An allow-list again, and only the bodies that exist in `@/lib/emails`
 * today. An unknown key fails the step with the list of known ones, because
 * the alternatives — improvising a body, or sending an empty one — put a
 * wrong email in front of a real family and report success for it.
 */
const SITE = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || "https://www.ibgram.com";

const EMAIL_TEMPLATES: Record<string, (input: { name: string }) => { subject: string; html: string; text: string }> = {
  "tutor.profile-reminder": ({ name }) => tutorProfileReminderEmail({ name, reminderNumber: 1 }),
  "tutor.profile-reminder.2": ({ name }) => tutorProfileReminderEmail({ name, reminderNumber: 2 }),

  /**
   * The four the starter rules ask for.
   *
   * They were missing, so four of the seven shipped rules failed at send on
   * every run with `No email template "<key>"` — and `email` was their only
   * action, which made them inert rather than merely imperfect.
   *
   * Written through `automationEmail` rather than as bespoke functions,
   * because Phase 7 turns email bodies into editable rows and a hand-written
   * function here is work that phase would undo.
   *
   * Each button opens a page that exists: demos are listed and reviewed on
   * Classes (/student/schedule/), and packages are on Payments. There is no
   * /student/demos, /student/packages or /student/reviews, so those links
   * were 404s. The trailing slash saves the redirect `trailingSlash: true`
   * would otherwise add.
   */
  "demo.reminder": ({ name }) =>
    automationEmail({
      heading: "Your IB Gram demo class is coming up",
      greetingName: name,
      paragraphs: [
        "This is a reminder about your upcoming demo class with your IB Gram tutor.",
        "If the time no longer works, reply to this email and we will move it — there is no charge for rescheduling a demo.",
      ],
      cta: { href: `${SITE}/student/schedule/`, label: "See my demo details" },
    }),

  "tutor.verification_nudge": ({ name }) =>
    automationEmail({
      heading: "Finish verification to start receiving enquiries",
      greetingName: name,
      paragraphs: [
        "Your IB Gram tutor account is active, but verification is not complete yet, so families searching for a tutor cannot see your profile.",
        "Verification is how we keep the directory trustworthy for parents, and it is the last step before you start receiving enquiries.",
      ],
      cta: { href: `${SITE}/tutor/profile`, label: "Complete verification" },
    }),

  "package.low_balance": ({ name }) =>
    automationEmail({
      heading: "Your tuition package is running low",
      greetingName: name,
      paragraphs: [
        "There are only a couple of sessions left on your current IB Gram tuition package.",
        "Topping up before the last session keeps the same tutor and the same schedule, with no gap in lessons.",
      ],
      cta: { href: `${SITE}/student/payments/`, label: "View my package" },
    }),

  "review.request": ({ name }) =>
    automationEmail({
      heading: "How was your class?",
      greetingName: name,
      paragraphs: [
        "You had a class with your IB Gram tutor yesterday. If you have a minute, a short review helps other families choose well.",
        "It also goes straight to your tutor, which is the feedback they most want to hear.",
      ],
      cta: { href: `${SITE}/student/schedule/`, label: "Leave a review" },
    }),
};

/** What the campaign picker calls each built-in body. */
const TEMPLATE_LABELS: Record<string, string> = {
  "tutor.verification_nudge": "Tutor — finish verification",
  "tutor.profile-reminder": "Tutor — complete your profile (1st)",
  "tutor.profile-reminder.2": "Tutor — complete your profile (2nd)",
  "package.low_balance": "Student — package running low",
  "review.request": "Student — how was your class?",
  "demo.reminder": "Student — demo coming up",
};

/** The bodies the executor carries in code, for a picker to offer. */
export function automationTemplateOptions(): Array<{ key: string; label: string }> {
  return Object.keys(EMAIL_TEMPLATES).map((key) => ({ key, label: TEMPLATE_LABELS[key] ?? key }));
}

/**
 * Every body an automation email can send, for a menu (campaigns, macros):
 * the coded ones, plus enabled template rows that are not transactional
 * built-ins (a credentials or receipt body is not campaign copy). An edited
 * row for a coded key is what actually goes out, so its label says so.
 */
export async function emailTemplateChoices(): Promise<Array<{ key: string; label: string }>> {
  const rows = await prisma.emailTemplate
    .findMany({ where: { enabled: true }, select: { key: true, subject: true }, orderBy: { key: "asc" } })
    .catch((error: unknown) => {
      if (isMissingTableError(error)) return [];
      throw error;
    });
  const coded = automationTemplateOptions();
  const codedKeys = new Set(coded.map((option) => option.key));
  const edited = new Set(rows.map((row) => row.key));
  return [
    ...coded.map((option) => ({
      key: option.key,
      label: edited.has(option.key) ? `${option.label} (edited in Email templates)` : option.label,
    })),
    ...rows
      .filter((row) => !codedKeys.has(row.key) && !builtInTemplate(row.key))
      .map((row) => ({ key: row.key, label: `Email template — ${row.subject}` })),
  ];
}

/**
 * The body for one automation email.
 *
 * An enabled `EmailTemplate` row for the key wins, so wording an operator
 * edited in the email centre is what goes out; the code body is the floor
 * when there is no row or it renders empty. A key with neither is null, and
 * the step fails naming what it knows rather than improvising a body.
 */
export async function automationBody(key: string, name: string, email: string): Promise<TemplateBody | null> {
  const row = await loadTemplate(key);
  if (row) {
    const rendered = await renderTemplate(key, { name, recipientName: name, email }, row);
    if (rendered) return { subject: rendered.subject, html: rendered.html, text: rendered.text };
  }
  const builtIn = EMAIL_TEMPLATES[key];
  return builtIn ? builtIn({ name }) : null;
}

/**
 * Outbound statuses that mean "this rule already spent its attempt on that
 * address": delivered, or held in the global queue. A throttled or failed send
 * is not in the list, so it is tried again, and neither is `suppressed`: the
 * email kill switch writes that status too, and a campaign that ran while email
 * was halted must still reach those people once it is lifted. The suppression
 * list itself is asked directly, in the email action.
 */
const TRIED_STATUSES = ["sent", "bounced", "complained", "queued"];

/* -------------------------------------------------------------------------- */
/* Step construction                                                          */
/* -------------------------------------------------------------------------- */

/**
 * `index` is 0 here and the runner overwrites it.
 *
 * `runAction` is handed one action and no position, so it cannot know where in
 * the list it sits; the runner owns the ordering and stamps it. The field is
 * not optional in the contract, so something has to go in it.
 */
function step(action: Action, status: RunStep["status"], detail: string, startedAt: number): RunStep {
  return { index: 0, action: action.type, status, detail, ms: Date.now() - startedAt };
}

function failed(action: Action, error: string, startedAt: number): RunStep {
  return { index: 0, action: action.type, status: "failed", error, ms: Date.now() - startedAt };
}

function describeError(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/**
 * What this action would do, in words, without doing any of it.
 *
 * Pure and `await`-free — see the note at the top of the file. It names the
 * target wherever the action already carries it (a named assignee, a field and
 * its value, a URL, a job type) and names the selection rule where it does
 * not, rather than resolving a round-robin pick that will be a different
 * person by the time the rule goes live.
 */
function describe(action: Action, ctx: RunContext): string {
  const subject = ctx.subjectType && ctx.subjectId ? `${ctx.subjectType} ${ctx.subjectId}` : "no subject";

  switch (action.type) {
    case "assign": {
      const column = ctx.subjectType ? OWNER_COLUMN[ctx.subjectType] : undefined;
      const who = action.strategy === "named" ? `staff ${action.staffId}` : `${action.strategy} among available staff`;
      return `would set ${subject}.${column ?? "(no owner column)"} by ${who}`;
    }
    case "notify":
      return `would notify ${action.staffId ? `staff ${action.staffId}` : `the current owner of ${subject}`}: "${action.title}"${action.priority === "urgent" ? " (urgent)" : ""}`;
    case "email":
      return `would email template "${action.templateKey}" to ${action.to === "staff" ? `staff ${action.staffId ?? "(none given)"}` : subject}${
        action.throttleMinutes === SEND_ONCE
          ? ", unless this rule has emailed that address before"
          : action.throttleMinutes
            ? `, unless this rule emailed that address in the last ${action.throttleMinutes} min`
            : ""
      }`;
    case "set-field":
      return `would set ${subject}.${action.field} = ${JSON.stringify(action.value) ?? "undefined"}`;
    case "create-job":
      return `would create a ${action.jobType} WorkItem "${action.title}" for ${subject}${action.dueInMinutes ? `, due in ${action.dueInMinutes} min` : ""}`;
    case "webhook":
      return `would POST to ${action.url}`;
    case "wait":
      return `would wait ${action.minutes} min`;
  }
}

/* -------------------------------------------------------------------------- */
/* Subject access                                                             */
/* -------------------------------------------------------------------------- */

type TxClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * The two methods this module calls on a subject's table.
 *
 * The cast exists because a union of seven Prisma delegates has no callable
 * `updateMany` — each one's argument type is different, so TypeScript resolves
 * the union's method to `never` and the call stops compiling even though every
 * member really does have it. Narrowing to the two methods used here keeps the
 * cast in one place instead of seven call sites.
 */
type Rows = {
  findUnique(args: {
    where: { id: string };
    select: Record<string, boolean>;
  }): Promise<Record<string, unknown> | null>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
};

function rowsOf(client: TxClient | typeof prisma, type: SubjectType): Rows {
  // A switch rather than a lookup object: this touches only the one delegate
  // it needs, so a test that mocks three models does not have to define seven.
  switch (type) {
    case "Lead":
      return client.lead as unknown as Rows;
    case "Tutor":
      return client.tutor as unknown as Rows;
    case "StudentProfile":
      return client.studentProfile as unknown as Rows;
    case "Payment":
      return client.payment as unknown as Rows;
    case "TuitionPackage":
      return client.tuitionPackage as unknown as Rows;
    case "DemoBooking":
      return client.demoBooking as unknown as Rows;
    case "WorkItem":
      return client.workItem as unknown as Rows;
  }
}

function subjectOf(ctx: RunContext): { type: SubjectType; id: string } | null {
  return ctx.subjectType && ctx.subjectId ? { type: ctx.subjectType, id: ctx.subjectId } : null;
}

function stringField(record: Record<string, unknown> | null, field: string): string | null {
  const value = record?.[field];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/* -------------------------------------------------------------------------- */
/* Audit                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The audit row for an automated action.
 *
 * `actorId` is null and the rule is named in `metadata`, because the spec is
 * explicit that an automated action is attributed to the RULE and never to a
 * person — an audit trail that blames whoever happened to create the rule for
 * every 3am sweep is worse than no attribution at all.
 *
 * Written directly rather than through `mutateAs()`, which needs a
 * `StaffContext`: there is no signed-in staff member behind a scheduler tick,
 * and `mutate()` refuses on purpose for exactly that reason. `giveback.ts`
 * already writes its sweep's rows this way.
 */
async function writeAudit(
  client: TxClient | typeof prisma,
  input: { action: string; entityType: string; entityId: string | null; metadata: Prisma.InputJsonObject },
): Promise<void> {
  await client.auditLog.create({
    data: {
      actorId: null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      metadata: input.metadata,
    },
  });
}

function ruleMeta(ctx: RunContext, extra: Prisma.InputJsonObject): Prisma.InputJsonObject {
  return { ruleId: ctx.ruleId, hop: ctx.hop, parentRunId: ctx.parentRunId, ...extra };
}

/**
 * Whether a column may hold null. Decides the SHAPE of the guard below.
 */
type Nullability = "required" | "nullable";

/**
 * The writable columns that hold a timestamp rather than a string.
 *
 * A rule author types a value into a form, so every value arrives as JSON —
 * and a DateTime column handed the string "now" makes Prisma throw at the
 * moment the rule fires, in a background sweep, where the only trace is a
 * failed run nobody is watching.
 *
 * It matters more than a type cast, because stamping a timestamp is how a
 * scheduled sweep marks its own work done. "Email the reminder, then set
 * `reminder24SentAt`" is what stops that rule emailing the same booking every
 * thirty minutes until the demo happens. Without a way to write a date, a
 * sweep rule either repeats for ever or needs a condition that cannot express
 * "I have already done this one".
 */
const DATE_FIELDS: Partial<Record<SubjectType, ReadonlySet<string>>> = {
  Lead: new Set(["nextActionAt"]),
  DemoBooking: new Set(["noShowAt", "reminder24SentAt", "reminder1SentAt"]),
  WorkItem: new Set(["dueAt"]),
};

/**
 * Turn a rule's JSON value into something the column will accept.
 *
 * `"now"` is the sentinel, and it resolves to the RUN's clock rather than to
 * `new Date()`. Every step of one run then shares a single timestamp, so a
 * rule that stamps two fields cannot leave them a few milliseconds apart and
 * make a later "which happened first" question unanswerable.
 *
 * An unparseable value is refused with a readable message instead of being
 * passed through for Prisma to reject — the rule author needs to know which
 * field and what was wrong with it, not a stack trace from the query engine.
 */
function coerceFieldValue(
  type: SubjectType,
  field: string,
  value: unknown,
  now: Date,
): { value: unknown } | { error: string } {
  if (!DATE_FIELDS[type]?.has(field)) return { value };

  if (value === null) return { value: null };

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? { error: `${field} was given an invalid date.` } : { value };
  }

  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "now") return { value: now };

    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return { value: parsed };

    return {
      error: `${type}.${field} holds a date. "${value}" is not one — use "now", or an ISO timestamp.`,
    };
  }

  if (typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime())
      ? { error: `${type}.${field} was given a number that is not a timestamp.` }
      : { value: parsed };
  }

  return { error: `${type}.${field} holds a date, but the rule gave it ${typeof value}.` };
}

/**
 * "This column does not already hold that value", as a where clause.
 *
 * Two shapes, because one does not fit both kinds of column.
 *
 * On a NULLABLE column the guard must be an explicit OR. The rows it has to
 * match are precisely the ones still holding null — an unassigned lead, a
 * reminder never stamped — and `NOT (column = 'x')` evaluates to NULL rather
 * than true for a null column, so in SQL the row is not returned and the
 * update silently does nothing. A reminder rule that never fires is the
 * hardest kind of bug to notice.
 *
 * On a REQUIRED column that same OR is not merely unnecessary, it is invalid:
 * `{ status: null }` is not a legal filter on a non-nullable field, and Prisma
 * rejects the whole query with a validation error rather than treating it as a
 * branch that matches nothing. This guard previously emitted the OR for every
 * column, so all eight required targets in `SET_FIELD_ALLOW` threw on every
 * attempt — including the only `set-field` in the starter set, rule 7's tutor
 * pause, which therefore never paused anybody. There is no null row to rescue
 * on a required column, so the bare `NOT` is both correct and sufficient.
 */
function unchangedUnless(
  field: string,
  value: unknown,
  nullability: Nullability,
): Record<string, unknown> {
  if (nullability === "required") return { NOT: { [field]: value } };
  return value === null
    ? { NOT: { [field]: null } }
    : { OR: [{ [field]: null }, { NOT: { [field]: value } }] };
}

/**
 * A guarded write and its audit row, atomically.
 *
 * Same bargain as the admin's `mutate()`: if the audit insert fails the whole
 * thing rolls back, so a change with no trace is not reachable. The guard goes
 * in `where` — a row that already holds the target value matches nothing and
 * comes back as `count: 0`, which is how a rule sweeping the same record every
 * fifteen minutes stops writing (and stops auditing) after the first pass.
 */
async function auditedUpdate(input: {
  type: SubjectType;
  id: string;
  guard: Record<string, unknown>;
  data: Record<string, unknown>;
  action: string;
  metadata: Prisma.InputJsonObject;
}): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const { count } = await rowsOf(tx, input.type).updateMany({
      where: { id: input.id, ...input.guard },
      data: input.data,
    });
    if (count > 0) {
      await writeAudit(tx, {
        action: input.action,
        entityType: input.type,
        entityId: input.id,
        metadata: input.metadata,
      });
    }
    return count;
  });
}

/* -------------------------------------------------------------------------- */
/* assign                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Who should get this.
 *
 * The strategies, the availability rules and the round-robin cursor already
 * exist in `@/lib/leads/routing` and are tested there, so this synthesises the
 * one-rule input `pickOwner` wants rather than reimplementing them. The
 * automation strategies are a subset of the routing ones, and `match: {}` is
 * the catch-all, so the rule always selects and the decision is purely about
 * the candidates.
 */
async function pickAssignee(
  action: Extract<Action, { type: "assign" }>,
  ctx: RunContext,
  type: SubjectType,
): Promise<{ ownerId: string | null; reason: string }> {
  const rows = await prisma.staffMember.findMany({
    // Narrowed here as well as inside `isAvailable`, which `pickOwner` calls:
    // offboarded staff have no business crossing the wire on every tick.
    where: { status: "active" },
    select: { id: true, status: true, onDutyUntil: true, queuePaused: true },
  });

  // `skills` and `teamIds` are empty because neither matters here: skill-match
  // is not one of the automation strategies, and an automation rule carries no
  // target team.
  const candidates: RoutingCandidate[] = rows.map((row) => ({ ...row, skills: [], teamIds: [] }));

  const load = action.strategy === "least-loaded" ? await loadOf(type) : {};
  const cursor = action.strategy === "round-robin" ? await cursorOf(type, ctx.ruleId) : null;

  return pickOwner({
    rules: [
      {
        id: ctx.ruleId,
        name: "automation",
        priority: 0,
        enabled: true,
        match: {},
        strategy: action.strategy,
        targetStaffId: action.staffId ?? null,
        targetTeamId: null,
      },
    ],
    candidates,
    lead: {},
    load,
    lastAssigned: cursor ? { [ctx.ruleId]: cursor } : {},
    now: ctx.now,
  });
}

/** Open items per staff member, for least-loaded. */
async function loadOf(type: SubjectType): Promise<Record<string, number>> {
  const out: Record<string, number> = Object.create(null);

  if (type === "Lead") {
    const grouped = await prisma.lead.groupBy({
      by: ["ownerId"],
      where: { closedAt: null, ownerId: { not: null } },
      _count: { _all: true },
    });
    for (const row of grouped) if (row.ownerId) out[row.ownerId] = row._count._all;
    return out;
  }

  const grouped = await prisma.workItem.groupBy({
    by: ["assigneeId"],
    where: { status: "open", assigneeId: { not: null } },
    _count: { _all: true },
  });
  for (const row of grouped) if (row.assigneeId) out[row.assigneeId] = row._count._all;
  return out;
}

/**
 * Where round-robin left off.
 *
 * A Lead records which rule routed it, so its cursor is exact and per-rule.
 * WorkItem has no such column, so the cursor is "whoever got the last work
 * item", which is global: two rules rotating the same team advance each
 * other's position. That still rotates, which is the whole point — a
 * round-robin with no cursor at all restarts at the same person every tick and
 * is just "always assign to the alphabetically first operator".
 */
async function cursorOf(type: SubjectType, ruleId: string): Promise<string | null> {
  if (type === "Lead") {
    const last = await prisma.lead.findFirst({
      where: { routedByRuleId: ruleId, ownerId: { not: null } },
      orderBy: { createdAt: "desc" },
      select: { ownerId: true },
    });
    return last?.ownerId ?? null;
  }

  const last = await prisma.workItem.findFirst({
    where: { assigneeId: { not: null } },
    orderBy: { createdAt: "desc" },
    select: { assigneeId: true },
  });
  return last?.assigneeId ?? null;
}

/* -------------------------------------------------------------------------- */
/* email                                                                      */
/* -------------------------------------------------------------------------- */

function personName(first: unknown, last: unknown): string {
  return [first, last].filter((part): part is string => typeof part === "string" && Boolean(part.trim())).join(" ");
}

async function resolveRecipient(
  action: Extract<Action, { type: "email" }>,
  ctx: RunContext,
): Promise<{ email: string; name: string } | { error: string }> {
  if (action.to === "staff") {
    if (!action.staffId) return { error: 'An email to "staff" needs a staffId.' };
    const staff = await prisma.staffMember.findUnique({
      where: { id: action.staffId },
      // Named columns, never `user: true` — a whole User row carries
      // passwordHash, and nothing outside authentication should ever hold one.
      select: { user: { select: { email: true, firstName: true, lastName: true } } },
    });
    if (!staff) return { error: `Staff member ${action.staffId} not found.` };
    return { email: staff.user.email, name: personName(staff.user.firstName, staff.user.lastName) };
  }

  const subject = subjectOf(ctx);
  if (!subject) return { error: "No subject to email." };

  const where = SUBJECT_EMAIL[subject.type];
  if (!where) {
    return {
      error: `A ${subject.type} has no address of its own; its enquirer's details live on the intake row it was created from.`,
    };
  }

  if ("column" in where) {
    const row = await rowsOf(prisma, subject.type).findUnique({
      where: { id: subject.id },
      select: { [where.column]: true, ...(subject.type === "Tutor" ? { displayName: true } : {}), ...(subject.type === "Payment" ? { customerName: true } : {}) },
    });
    const email = stringField(row, where.column);
    if (!email) return { error: `${subject.type} ${subject.id} has no ${where.column}.` };
    return { email, name: stringField(row, "displayName") ?? stringField(row, "customerName") ?? "" };
  }

  const row = await rowsOf(prisma, subject.type).findUnique({
    where: { id: subject.id },
    select: { [where.userIdColumn]: true },
  });
  const userId = stringField(row, where.userIdColumn);
  if (!userId) return { error: `${subject.type} ${subject.id} has no ${where.userIdColumn}.` };

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, firstName: true, lastName: true },
  });
  if (!user) return { error: `User ${userId} not found.` };
  return { email: user.email, name: personName(user.firstName, user.lastName) };
}

/* -------------------------------------------------------------------------- */
/* webhook                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Hosts a webhook may never reach.
 *
 * A webhook URL is operator-configurable, which makes this action a
 * server-side request forgery primitive by default: whoever can edit a rule
 * can make the server fetch anything the server can reach. The three that
 * matter are `169.254.169.254` (the cloud instance-metadata endpoint, and
 * historically the fastest route from "can set a URL" to "has the host's
 * credentials"), loopback (the admin app, the backend on 127.0.0.1:4000 and
 * Postgres all answer there) and the RFC-1918 ranges (everything else on the
 * VPS's network).
 *
 * The literal host is checked AND the addresses it resolves to, because
 * `http://internal.attacker.test` pointing at 127.0.0.1 defeats a
 * string-only block list. Two caveats, both deliberate: the resolve-then-fetch
 * window means a name could change answer in between (TOCTOU), and
 * `redirect: "manual"` is what stops a public URL 302-ing into a private one.
 *
 * ponytail: a block list, not an allow list. An egress allow-list of approved
 * webhook hosts in SiteSetting is the real fix; add it the first time somebody
 * wants webhooks pointed at more than a couple of known SaaS endpoints.
 */
function isBlockedAddress(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "");

  if (name === "localhost" || name.endsWith(".localhost")) return true;
  if (name.endsWith(".internal") || name.endsWith(".local")) return true;

  // An IPv4-mapped address is the same address with a prefix on it.
  if (name.startsWith("::ffff:")) return isBlockedAddress(name.slice(7));

  // Only inside an IPv6 literal, never on a hostname: `fc00::/7` and
  // `fe80::/10` as bare prefixes would also block fdic.gov and any other
  // domain that happens to start with those two letters.
  if (name.includes(":")) {
    return name === "::1" || name === "::" || /^f[cd]/.test(name) || /^fe[89ab]/.test(name);
  }

  const octets = name.split(".");
  if (octets.length !== 4 || octets.some((part) => !/^\d{1,3}$/.test(part))) return false;
  const [a, b] = octets.map(Number) as [number, number, number, number];

  if (a === 127 || a === 0 || a === 10) return true;
  if (a === 169 && b === 254) return true; // link-local, and the metadata endpoint with it
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

async function blockedReason(rawUrl: string): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return `"${rawUrl}" is not a URL.`;
  }
  // Belt and braces: `parseActions` already refuses anything but https, so a
  // plaintext URL here means the rule was not parsed through the contract.
  if (url.protocol !== "https:") return "A webhook must be https.";
  if (isBlockedAddress(url.hostname)) return `${url.hostname} is a private or loopback address.`;

  // Imported here rather than at the top so the module still loads in a
  // runtime without `node:dns`; only a real webhook ever needs it.
  const { lookup } = await import("node:dns/promises");
  try {
    const resolved = await lookup(url.hostname, { all: true });
    const bad = resolved.find((entry) => isBlockedAddress(entry.address));
    if (bad) return `${url.hostname} resolves to ${bad.address}, which is private or loopback.`;
  } catch {
    return `${url.hostname} does not resolve.`;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* The executor                                                               */
/* -------------------------------------------------------------------------- */

export async function runAction(action: Action, ctx: RunContext): Promise<RunStep> {
  // `ctx.now` is the run's logical clock, shared by every step and pinned by
  // tests. This is a stopwatch for `RunStep.ms` and nothing branches on it.
  const startedAt = Date.now();

  // The dry-run gate. Nothing below this line runs in a dry run, and nothing
  // above it writes, sends or fetches.
  if (ctx.dryRun) return step(action, "would", describe(action, ctx), startedAt);

  try {
    switch (action.type) {
      case "assign": {
        const subject = subjectOf(ctx);
        if (!subject) return failed(action, "assign needs a subject.", startedAt);

        const column = OWNER_COLUMN[subject.type];
        if (!column) {
          return failed(action, `A ${subject.type} has no staff-owner column, so it cannot be assigned.`, startedAt);
        }

        const decision = await pickAssignee(action, ctx, subject.type);
        if (!decision.ownerId) return failed(action, `Nobody to assign to: ${decision.reason}.`, startedAt);

        const count = await auditedUpdate({
          type: subject.type,
          id: subject.id,
          // Already theirs: the guard makes the re-run a no-op instead of a
          // second identical write and a second audit row.
          // Both owner columns (`Lead.ownerId`, `WorkItem.assigneeId`) are
          // nullable, which is the whole point: an unowned row is the one
          // this is trying to claim.
          guard: unchangedUnless(column, decision.ownerId, "nullable"),
          data: {
            [column]: decision.ownerId,
            // What `Lead.routedByRuleId` is for: the next round-robin pick
            // resumes from here, and the audit row names the rule.
            ...(subject.type === "Lead" ? { routedByRuleId: ctx.ruleId } : {}),
          },
          action: "automation.assign",
          metadata: ruleMeta(ctx, { strategy: action.strategy, ownerId: decision.ownerId, reason: decision.reason }),
        });

        return count === 0
          ? step(action, "skipped", `${subject.type} ${subject.id} is already assigned to ${decision.ownerId}`, startedAt)
          : step(action, "done", `set ${column} to ${decision.ownerId} — ${decision.reason}`, startedAt);
      }

      case "notify": {
        const subject = subjectOf(ctx);
        let staffId = action.staffId ?? null;

        if (!staffId) {
          const column = subject ? OWNER_COLUMN[subject.type] : undefined;

          if (subject && column) {
            // Read from the database, not from `ctx.subject`: "assign, then
            // tell the new owner" is the common pairing, and the subject record
            // was loaded before that assign ran, so the copy in context is
            // stale.
            const row = await rowsOf(prisma, subject.type).findUnique({
              where: { id: subject.id },
              select: { [column]: true },
            });
            staffId = stringField(row, column);
          }

          /**
           * No owner, so escalate rather than fail.
           *
           * Failing here was wrong in both of the cases that actually occur,
           * and in both of them it failed on exactly the records the rule was
           * written for:
           *
           *   - A `Tutor` has no owner column at all, so "tutor inactive 30
           *     days" failed its notify on every single run — and because a
           *     failed step marks the whole run failed, a rule doing its job
           *     read as broken in the console.
           *   - An UNOWNED lead is the entire subject of "unanswered lead
           *     escalates at 2h". Its notify failed, and `run.ts` then skipped
           *     the follow-up `create-job`, so the call-back the rule exists to
           *     raise was never created for the leads that needed it most.
           *
           * The fallback is the staff who can act on it: active members, which
           * is who an escalation is for. A notice that reaches a human is the
           * point; a step that fails because nobody is named reaches nobody.
           */
          if (!staffId) {
            const fallback = await prisma.staffMember.findMany({
              where: { status: "active" },
              orderBy: { createdAt: "asc" },
              select: { id: true },
              // Bounded: an escalation that pages fifty people is noise, and
              // noise is how urgent notifications get ignored.
              take: 5,
            });
            if (fallback.length === 0) {
              return failed(action, "No staff member could be found to notify.", startedAt);
            }
            // One call with every recipient, not one call each:
            // `raiseNotification` already takes a recipient list and
            // de-duplicates against the natural key, so a loop here would
            // bypass its own protection against sending the same notice twice.
            const escalated = await raiseNotification(
              {
                kind: "automation.notify",
                title: action.title,
                body: action.body ?? null,
                href: subject?.type === "Lead" ? `/admin/demand?focus=${subject.id}` : null,
                priority: action.priority ?? "normal",
                subjectType: subject?.type ?? "AutomationRule",
                subjectId: subject?.id ?? ctx.ruleId,
              },
              fallback.map((member) => member.id),
            );

            return step(
              action,
              escalated.created > 0 || escalated.duplicates > 0 ? "done" : "failed",
              escalated.created > 0 || escalated.duplicates > 0
                ? `No owner, so escalated to ${fallback.length} active staff member(s).`
                : `No owner, and the escalation could not be delivered: ${escalated.error ?? "unknown"}.`,
              startedAt,
            );
          }
        }

        const raised = await raiseNotification(
          {
            kind: "automation.notify",
            title: action.title,
            body: action.body ?? null,
            // Only the surface that is known to exist and to take a focus
            // parameter, the same link `breachNotification` uses. A guessed
            // `/admin/<type>s?focus=` would put a 404 in somebody's inbox.
            href: subject?.type === "Lead" ? `/admin/demand?focus=${subject.id}` : null,
            priority: action.priority ?? "normal",
            // With no subject the notice is about the rule itself, which also
            // gives the de-duplication a stable key to work with.
            subjectType: subject?.type ?? "AutomationRule",
            subjectId: subject?.id ?? ctx.ruleId,
          },
          [staffId],
        );

        if (raised.error) return failed(action, raised.error, startedAt);
        if (raised.created === 0) {
          // `raiseNotification` de-duplicates on (staff, kind, subject), which
          // is the behaviour this action wants: a schedule rule sweeping every
          // fifteen minutes would otherwise write the same notice ninety-six
          // times a day and train the recipient to ignore the inbox.
          return step(action, "skipped", `${staffId} already has this notice`, startedAt);
        }

        await writeAudit(prisma, {
          action: "automation.notify",
          entityType: subject?.type ?? "AutomationRule",
          entityId: subject?.id ?? ctx.ruleId,
          metadata: ruleMeta(ctx, { staffId, title: action.title, priority: action.priority ?? "normal" }),
        });
        return step(action, "done", `notified ${staffId}: "${action.title}"`, startedAt);
      }

      case "email": {
        const recipient = await resolveRecipient(action, ctx);
        if ("error" in recipient) return failed(action, recipient.error, startedAt);
        const address = recipient.email.trim().toLowerCase();

        /**
         * The per-rule gap, checked here before anything is written.
         *
         * The guard in `sendGuardedEmail` enforces the same gap, but it
         * writes an outbound row first and refuses after, so a daily campaign
         * would add a `throttled` row and a failed step for every person it
         * has already reached, every day, for ever. Asked here, an address
         * this rule already spent its attempt on is a quiet skip. The guard
         * stays as the backstop.
         */
        const throttle = action.throttleMinutes ?? 0;
        if (throttle > 0) {
          const last = await prisma.outboundMessage.findFirst({
            where: { ruleId: ctx.ruleId, channel: "email", toRef: address, status: { in: TRIED_STATUSES } },
            orderBy: { createdAt: "desc" },
            select: { createdAt: true },
          });
          if (last && (ctx.now.getTime() - last.createdAt.getTime()) / 60_000 < throttle) {
            return step(
              action,
              "skipped",
              throttle === SEND_ONCE
                ? `this rule already emailed ${address} on ${last.createdAt.toISOString()}; it sends to each address once`
                : `this rule emailed ${address} less than ${throttle} min ago`,
              startedAt,
            );
          }
          // On the suppression list: the guard would refuse it and log a row
          // every sweep. A quiet skip, and one that ends if it is lifted.
          const suppressed = await prisma.emailSuppression.findFirst({
            where: { address, releasedAt: null },
            select: { id: true },
          });
          if (suppressed) return step(action, "skipped", `${address} is on the suppression list`, startedAt);
        }

        const body = await automationBody(action.templateKey, recipient.name, address);
        if (!body) {
          const known = Object.keys(EMAIL_TEMPLATES).join(", ") || "(none registered)";
          return failed(
            action,
            `No email template "${action.templateKey}": no enabled template row and no built-in body. Built-in keys: ${known}.`,
            startedAt,
          );
        }

        // `automation.email` is deliberately not transactional: a rule firing
        // across a whole table is exactly what the ceilings exist to bound.
        // `ruleId` goes with it so the email centre can say which rule sent it.
        const sent = await sendGuardedEmail({
          eventType: "automation.email",
          templateKey: action.templateKey,
          ruleId: ctx.ruleId,
          to: recipient.email,
          subject: body.subject,
          html: body.html,
          text: body.text,
          throttleMinutes: throttle,
        });
        if (!sent.ok && sent.refusal === "rule-throttle") {
          // The backstop caught what the read above missed: a send landed in
          // between. Not a failure; the address has had this email.
          return step(action, "skipped", `the volume guard held it: ${sent.detail}`, startedAt);
        }
        if (!sent.ok) {
          // `ok: false` covers an SMTP outage, an unconfigured transport and a
          // guard refusal alike. Either way nothing was delivered, so the step
          // must not claim it was — and `detail` says which, so a throttle is
          // not mistaken for a mail server problem.
          return failed(action, `Could not send "${action.templateKey}" to ${recipient.email}: ${sent.detail}`, startedAt);
        }

        // Audited after the fact rather than inside a transaction: an email
        // cannot be rolled back, so an audit insert that fails must not
        // pretend the message was never sent. The runner sees the throw as a
        // failed step with the audit error, which is the honest outcome.
        await writeAudit(prisma, {
          action: "automation.email",
          entityType: ctx.subjectType ?? "AutomationRule",
          entityId: ctx.subjectId ?? ctx.ruleId,
          metadata: ruleMeta(ctx, { templateKey: action.templateKey, to: recipient.email }),
        });
        return step(action, "done", `emailed "${action.templateKey}" to ${recipient.email}`, startedAt);
      }

      case "set-field": {
        const subject = subjectOf(ctx);
        if (!subject) return failed(action, "set-field needs a subject.", startedAt);

        const allowed = SET_FIELD_ALLOW[subject.type];
        const nullability = Object.hasOwn(allowed, action.field) ? allowed[action.field] : undefined;
        if (!nullability) {
          return failed(
            action,
            `${subject.type}.${action.field} is not writable by an automation. Allowed: ${Object.keys(allowed).join(", ") || "(none)"}.`,
            startedAt,
          );
        }

        const coerced = coerceFieldValue(subject.type, action.field, action.value ?? null, ctx.now);
        if ("error" in coerced) return failed(action, coerced.error, startedAt);

        const value = coerced.value;
        const count = await auditedUpdate({
          type: subject.type,
          id: subject.id,
          // The guard, in the where clause: a row already holding this value
          // matches nothing, so a sweep settles after one pass.
          guard: unchangedUnless(action.field, value, nullability),
          data: { [action.field]: value },
          action: "automation.set-field",
          metadata: ruleMeta(ctx, { field: action.field, value: value as Prisma.InputJsonValue }),
        });

        return count === 0
          ? step(action, "skipped", `${subject.type}.${action.field} already holds that value`, startedAt)
          : step(action, "done", `set ${action.field} = ${JSON.stringify(value)}`, startedAt);
      }

      case "create-job": {
        const dueAt =
          action.dueInMinutes === undefined
            ? null
            : new Date(ctx.now.getTime() + action.dueInMinutes * 60_000);

        // No guard to put in a where clause: WorkItem has no natural key and
        // no unique constraint, so there is nothing to make this idempotent
        // on. Repeat protection for this action is the rule's hourly ceiling
        // and its trigger, not a pre-flight read — and an `if (!exists)` would
        // be a race, not a guarantee.
        const created = await prisma.$transaction(async (tx) => {
          const item = await tx.workItem.create({
            data: {
              type: action.jobType,
              title: action.title,
              subjectType: ctx.subjectType,
              subjectId: ctx.subjectId,
              // The real foreign key when the subject is a lead, which is what
              // puts the job on the lead's own timeline rather than beside it.
              leadId: ctx.subjectType === "Lead" ? ctx.subjectId : null,
              assigneeId: action.assigneeId ?? null,
              dueAt,
            },
            select: { id: true },
          });
          await writeAudit(tx, {
            action: "automation.create-job",
            entityType: "WorkItem",
            entityId: item.id,
            metadata: ruleMeta(ctx, {
              jobType: action.jobType,
              title: action.title,
              assigneeId: action.assigneeId ?? null,
              dueAt: dueAt?.toISOString() ?? null,
            }),
          });
          return item;
        });

        return step(action, "done", `created WorkItem ${created.id} (${action.jobType})`, startedAt);
      }

      case "webhook": {
        const blocked = await blockedReason(action.url);
        if (blocked) return failed(action, `Refused to call ${action.url}: ${blocked}`, startedAt);

        const response = await fetch(action.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            // A webhook pointed back at this site (the contact form, say) makes
            // a new event. The receiver forwards this id as that event's parent,
            // so the hop guard can see the chain and stop it at hop 3.
            ...(ctx.runId ? { [AUTOMATION_PARENT_HEADER]: ctx.runId } : {}),
          },
          // The rule's payload first, so the identity fields below cannot be
          // overwritten by it: a receiver that trusts `ruleId` must get ours.
          body: JSON.stringify({
            ...(action.payload ?? {}),
            ruleId: ctx.ruleId,
            subjectType: ctx.subjectType,
            subjectId: ctx.subjectId,
            sentAt: ctx.now.toISOString(),
          }),
          // See the block-list note: a public URL that 302s to 127.0.0.1 is
          // the same attack with one extra step, so redirects are not taken.
          redirect: "manual",
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        });

        if (!response.ok) {
          return failed(action, `${action.url} answered ${response.status}.`, startedAt);
        }

        await writeAudit(prisma, {
          action: "automation.webhook",
          entityType: ctx.subjectType ?? "AutomationRule",
          entityId: ctx.subjectId ?? ctx.ruleId,
          metadata: ruleMeta(ctx, { url: action.url, status: response.status }),
        });
        return step(action, "done", `POST ${action.url} → ${response.status}`, startedAt);
      }

      case "wait": {
        // Never slept here. A tick that blocks inside an action is a stuck
        // queue, and a restart would lose the run. `runRule` intercepts a live
        // wait before it reaches this function and holds the remaining actions
        // in `AutomationWait`; this only answers a caller that runs one action
        // on its own, where there is nothing after it to hold.
        return step(action, "skipped", `wait ${action.minutes} min — no later actions to hold`, startedAt);
      }
    }
  } catch (caught) {
    // The one catch, and the reason this function's contract is "never
    // throws": a webhook timeout, a Prisma validation error from a bad enum
    // value, or an audit insert that rolled a write back all land here and
    // become a readable step instead of an aborted run.
    return failed(action, describeError(caught), startedAt);
  }
}
