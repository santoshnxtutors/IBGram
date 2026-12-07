"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import type { Action, ConditionNode, ConditionOp, SubjectType } from "@/lib/automation/types";

import type { FilterClause, FilterField, FilterOperator } from "../_ui/ledger-filters";
import { AccessDeniedError, isMissingTableError, requireCapability, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { getView } from "./saved-views";
import { getSurface } from "./surfaces";

/**
 * Writes behind the canned replies and the scheduled campaigns.
 *
 * Both surfaces live in one module because they are the same shape of write —
 * an operator-authored template, saved and audited — and because a `"use
 * server"` file may export only async functions, so a second one would buy two
 * files and no separation.
 *
 * Every action returns `{ ok }` or `{ error }` and nothing throws, for the
 * reason `routing-actions.ts` gives: a thrown server action reaches the browser
 * as an opaque digest, so the operator who just saved something would not know
 * whether it took. The real failure still goes to the server log.
 *
 * The campaign half is built on `AutomationRule` rather than a model of its
 * own, because a campaign IS a scheduled rule that sends an email — the
 * schedule trigger already exists for exactly this, and a parallel Campaign
 * table would need its own runner, its own ceiling and its own run log to say
 * the same things `AutomationRun` already says.
 */

export type ReplyActionResult = { ok: true; message: string } | { ok: false; error: string };

/** A refusal an operator can act on, as opposed to a crash. */
class ReplyError extends Error {}

function describe(caught: unknown): string {
  if (caught instanceof ReplyError) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to change this.";
  }
  if (isMissingTableError(caught)) {
    return "Automation is not set up on this environment yet — the Phase 6 migration has not been run.";
  }
  // A duplicate title or rule name, which is a thing the operator can fix.
  if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002") {
    return "Something with that name already exists. Names have to be unique.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/**
 * Hand a plain value to a `Json` column.
 *
 * Prisma's `InputJsonValue` is structurally incompatible with a recursive
 * discriminated union like `ConditionNode` — it typechecks neither direction —
 * so the cast is where the engine's types stop and the column's start. Narrow
 * on the way back out with `parseRule`, never on trust; `audit.ts` casts the
 * same way for the same reason.
 */
function json(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

/**
 * `createdById` without breaking the foreign key.
 *
 * An `env:` id belongs to the cutover owner, who has no `StaffMember` row;
 * writing it would be rejected as a P2003 at the end of the transaction rather
 * than refused up front. Null is the honest attribution — the audit row still
 * records the username, which is what anybody reading it actually wants.
 */
function creatorId(staffId: string): string | null {
  return staffId.startsWith("env:") ? null : staffId;
}

const REPLIES_PATH = "/admin/replies";
const CAMPAIGNS_PATH = "/admin/campaigns";

/* -------------------------------------------------------------------------- */
/* Canned replies                                                             */
/* -------------------------------------------------------------------------- */

const MAX_TAGS = 8;

/**
 * Tags from one comma-separated box.
 *
 * Lower-cased and de-duplicated, because a filter chip set holding both
 * "Refund" and "refund" is two chips for one tag and the operator cannot tell
 * which of them the reply they want is filed under.
 */
function readTags(raw: unknown): string[] {
  const parts = String(raw ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0 && part.length <= 32);
  return [...new Set(parts)].slice(0, MAX_TAGS);
}

function readReply(form: FormData): { title: string; body: string; tags: string[]; enabled: boolean } {
  const title = String(form.get("title") ?? "").trim();
  const body = String(form.get("body") ?? "").trim();

  if (title.length < 3) throw new ReplyError("Give the reply a title of at least 3 characters.");
  if (title.length > 120) throw new ReplyError("Keep the title under 120 characters — it is a menu entry.");
  // A blank body is a reply that inserts nothing, which reads in the inbox as
  // the picker being broken rather than the reply being unfinished.
  if (body.length < 10) throw new ReplyError("A reply needs a body of at least 10 characters.");

  return {
    title,
    body,
    tags: readTags(form.get("tags")),
    // An unchecked checkbox submits nothing at all, so absence is "off".
    enabled: form.get("enabled") === "on" || form.get("enabled") === "true",
  };
}

export async function createReplyAction(form: FormData): Promise<ReplyActionResult> {
  try {
    const ctx = await requireCapability("automation.manage");
    const input = readReply(form);

    await mutateAs(ctx, {
      action: "canned_reply.create",
      entityType: "CannedReply",
      metadata: { title: input.title, tags: input.tags },
      run: (tx) =>
        tx.cannedReply.create({
          data: {
            title: input.title,
            body: input.body,
            tags: input.tags,
            // Phase 7's inbox is the only consumer, and it is the schema
            // default. A picker over surfaces nothing reads yet would be
            // structure invented ahead of the thing that needs it.
            surface: "threads",
            enabled: input.enabled,
            createdById: creatorId(ctx.staffId),
          },
        }),
    });

    revalidatePath(REPLIES_PATH);
    return { ok: true, message: "Reply saved." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

export async function updateReplyAction(form: FormData): Promise<ReplyActionResult> {
  try {
    const ctx = await requireCapability("automation.manage");
    const id = String(form.get("id") ?? "");
    if (!id) return { ok: false, error: "Which reply?" };
    const input = readReply(form);

    const before = await prisma.cannedReply.findUnique({
      where: { id },
      select: { title: true, body: true, tags: true, enabled: true },
    });
    if (!before) throw new ReplyError("That reply no longer exists.");

    await mutateAs(ctx, {
      action: "canned_reply.update",
      entityType: "CannedReply",
      entityId: id,
      before,
      metadata: { title: input.title },
      run: (tx) =>
        tx.cannedReply.update({
          where: { id },
          data: { title: input.title, body: input.body, tags: input.tags, enabled: input.enabled },
        }),
    });

    revalidatePath(REPLIES_PATH);
    return { ok: true, message: "Reply updated." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

export async function toggleReplyAction(form: FormData): Promise<ReplyActionResult> {
  try {
    const ctx = await requireCapability("automation.manage");
    const id = String(form.get("id") ?? "");
    const enabled = String(form.get("next") ?? "") === "true";
    if (!id) return { ok: false, error: "Which reply?" };

    const before = await prisma.cannedReply.findUnique({
      where: { id },
      select: { title: true, enabled: true },
    });
    if (!before) throw new ReplyError("That reply no longer exists.");

    await mutateAs(ctx, {
      action: enabled ? "canned_reply.enable" : "canned_reply.disable",
      entityType: "CannedReply",
      entityId: id,
      before,
      metadata: { title: before.title },
      run: (tx) => tx.cannedReply.update({ where: { id }, data: { enabled } }),
    });

    revalidatePath(REPLIES_PATH);
    return { ok: true, message: enabled ? "Reply is in the picker." : "Reply is hidden from the picker." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Delete, with a typed reason.
 *
 * Disabling is the usual answer and this page offers it, but a reply genuinely
 * has to be deletable: `@@unique([surface, title])` means a disabled reply
 * still holds its title, so a badly-named one can never be rewritten under the
 * name it should have had. The reason follows `deleteView` — it is recorded on
 * the audit row, which is the only trace left once the row is gone.
 */
export async function deleteReplyAction(form: FormData): Promise<ReplyActionResult> {
  try {
    const id = String(form.get("id") ?? "");
    const reason = String(form.get("reason") ?? "");
    if (!id) return { ok: false, error: "Which reply?" };

    const ctx = await requireConfirmed("automation.manage", reason);
    const before = await prisma.cannedReply.findUnique({
      where: { id },
      select: { title: true, body: true, tags: true, usageCount: true },
    });
    if (!before) throw new ReplyError("That reply no longer exists.");

    await mutateAs(ctx, {
      action: "canned_reply.delete",
      entityType: "CannedReply",
      entityId: id,
      reason,
      before,
      after: null,
      metadata: { title: before.title, usageCount: before.usageCount },
      run: (tx) => tx.cannedReply.delete({ where: { id } }),
    });

    revalidatePath(REPLIES_PATH);
    return { ok: true, message: `Deleted "${before.title}".` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Scheduled campaigns                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Which saved-view surfaces can be a campaign audience.
 *
 * Two constraints have to line up, and neither is visible from the saved-view
 * side. The surface's model must be a rule `SubjectType`, and the action
 * executor must know where that subject's email address lives — `SUBJECT_EMAIL`
 * in `src/lib/automation/actions.ts` covers Tutor, StudentProfile, Payment,
 * TuitionPackage and DemoBooking, and only `tutors` and `students` are surfaces
 * a view can be saved against at all.
 *
 * `demand` is deliberately absent. A Lead's address lives on whichever intake
 * row `sourceId` points at, so the executor refuses to email one outright —
 * offering Lead views here would be a menu of campaigns guaranteed to fail at
 * send, every tick, with a trace nobody reads until somebody asks why the
 * campaign never arrived.
 */
const AUDIENCE_SUBJECT: Record<string, SubjectType> = {
  tutors: "Tutor",
  students: "StudentProfile",
};

/** The intervals the schedule picker offers, in minutes. */
const INTERVALS = [60, 360, 1440, 10_080];

/**
 * Saved-view operators that have a condition twin, and the twin's name.
 *
 * `startsWith` and anything else absent from this map is REFUSED rather than
 * approximated. Widening "starts with Gur" to "contains Gur" would quietly
 * enlarge an audience that somebody chose deliberately, and the one thing a
 * campaign must never do is send to more people than the view described.
 */
/**
 * A filter value, typed the way the view itself types it.
 *
 * The view's own compiler runs every value through `coerce()` before it
 * reaches Prisma, so a numeric column is compared as a number. This
 * translation copied the raw string instead, and `conditions.ts` only compares
 * numerically when BOTH sides are numbers — otherwise it falls back to text.
 *
 * The result was an audience LARGER than the view described, which is the one
 * thing this module says it must never do. A view of "reviewCount >= 10"
 * excludes a tutor with 9 reviews; the campaign stored `value: "10"`, compared
 * `9` against `"10"` as text, found `"9" > "10"`, and emailed them. The same
 * held for every Int and Float column — `experienceYears`, `rating` — while
 * Decimal columns were safe only because `toMoney` happened to parse them.
 *
 * Date values are left as ISO strings deliberately: `conditions.ts` parses a
 * date on either side, and a `Date` object cannot survive the Json column the
 * rule is stored in.
 */
function typedValue(field: { type?: string }, value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (field.type === "number") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  }
  if (field.type === "boolean") return value === "true";
  return value;
}

const OP_TWIN: Partial<Record<FilterOperator, ConditionOp>> = {
  is: "eq",
  not: "neq",
  contains: "contains",
  gt: "gt",
  gte: "gte",
  lt: "lt",
  lte: "lte",
  in: "in",
  empty: "is-empty",
  notEmpty: "is-set",
};

/**
 * The view's filters as a rule condition tree.
 *
 * A campaign holds a COPY of the filters, taken when it was created. The rule
 * engine evaluates `conditions`, not a saved view, so there is nowhere for a
 * live reference to live — and a campaign whose audience silently changed
 * because a colleague edited a shared view is worse than one that is explicit
 * about being a snapshot. The page says so.
 */
function conditionsFromView(clauses: FilterClause[], fields: FilterField[]): ConditionNode {
  if (clauses.length === 0) {
    // An empty condition tree matches EVERY row, by design (see types.ts). For
    // a rule that notifies a desk that is fine; for a rule that emails, it is
    // the whole table and the reason people unsubscribe.
    throw new ReplyError(
      "That view has no filters, so its audience is the entire table. Add at least one filter to the view first.",
    );
  }

  const leaves: ConditionNode[] = [];

  for (const clause of clauses) {
    const field = fields.find((candidate) => candidate.key === clause.key);
    if (!field) {
      throw new ReplyError(`The view filters on "${clause.key}", which that table no longer publishes.`);
    }
    if (field.path && field.path !== field.key) {
      // `conditions.ts` reads flat fields off the subject row and reports
      // anything else as MISSING — which is false for every op, so the rule
      // would never fire and never say why.
      throw new ReplyError(
        `The view filters on ${field.label}, which lives on a related row. A rule condition can only read a column on the record itself.`,
      );
    }

    if (clause.op === "between") {
      const pair = Array.isArray(clause.value) ? clause.value : [];
      if (pair.length !== 2 || !pair[0] || !pair[1]) {
        throw new ReplyError(`The ${field.label} range in that view is incomplete.`);
      }
      leaves.push({
        all: [
          { field: field.key, op: "gte", value: typedValue(field, pair[0]) },
          { field: field.key, op: "lte", value: typedValue(field, pair[1]) },
        ],
      });
      continue;
    }

    const twin = OP_TWIN[clause.op];
    if (!twin) {
      throw new ReplyError(
        `The view uses "${clause.op}" on ${field.label}, which a rule condition cannot express. Change that filter in the view, or build the rule by hand.`,
      );
    }

    if (twin === "is-set" || twin === "is-empty") {
      leaves.push({ field: field.key, op: twin });
      continue;
    }
    leaves.push({ field: field.key, op: twin, value: typedValue(field, clause.value) });
  }

  return { all: leaves };
}

/**
 * Create a campaign: a scheduled rule whose one action is an email.
 *
 * It starts in dry run always, and the form does not offer otherwise. The
 * reviewer of the engine found a dry run that performed real writes, which is
 * the exact failure this default exists to catch — so a campaign's first ticks
 * are a rehearsal whose trace an operator reads before anybody is mailed.
 */
export async function createCampaignAction(form: FormData): Promise<ReplyActionResult> {
  try {
    const ctx = await requireCapability("automation.manage");

    const name = String(form.get("name") ?? "").trim();
    if (name.length < 3) throw new ReplyError("Give the campaign a name of at least 3 characters.");
    if (name.length > 120) throw new ReplyError("Keep the campaign name under 120 characters.");

    const viewId = String(form.get("viewId") ?? "");
    if (!viewId) throw new ReplyError("Choose the saved view that is the audience.");

    const view = await getView(viewId);
    if (!view) throw new ReplyError("That saved view no longer exists, or is not shared with you.");

    const subject = AUDIENCE_SUBJECT[view.surface];
    if (!subject) {
      throw new ReplyError(
        `A view on ${view.surface} cannot be a campaign audience — the action executor has no email address for that record.`,
      );
    }

    const surface = getSurface(view.surface);
    if (!surface) throw new ReplyError("That view's table is no longer available.");

    // The key is NOT validated against a list here. `runAction` owns the one
    // allow-list of template bodies and fails the step with the known keys when
    // a key is wrong; a second copy in this file would be a second list to keep
    // in step, and the form is a select, so an invented key cannot arrive.
    const templateKey = String(form.get("templateKey") ?? "").trim();
    if (!/^[a-z][a-z0-9._-]{1,60}$/.test(templateKey)) {
      throw new ReplyError("Choose one of the email templates.");
    }

    const everyMinutes = Number(form.get("everyMinutes"));
    if (!INTERVALS.includes(everyMinutes)) throw new ReplyError("Choose one of the offered send intervals.");

    const hourlyCeiling = Number(form.get("hourlyCeiling"));
    if (!Number.isFinite(hourlyCeiling) || hourlyCeiling < 1 || hourlyCeiling > 10_000) {
      throw new ReplyError("The hourly ceiling must be a number between 1 and 10000.");
    }

    const conditions = conditionsFromView(view.filters, surface.filterFields);
    const actions: Action[] = [{ type: "email", to: "subject", templateKey }];

    await mutateAs(ctx, {
      action: "campaign.create",
      entityType: "AutomationRule",
      metadata: { name, viewId: view.id, viewName: view.name, subject, templateKey, everyMinutes },
      run: (tx) =>
        tx.automationRule.create({
          data: {
            name,
            // `viewId` and `viewName` ride along inside the trigger because the
            // schema has no column for them and is owned elsewhere. `parseTrigger`
            // rebuilds a clean Trigger from the kind it recognises and ignores
            // extra keys, so the engine never sees these two — they are here for
            // the console, which reads them defensively.
            trigger: json({ kind: "schedule", everyMinutes, subject, viewId: view.id, viewName: view.name }),
            conditions: json(conditions),
            actions: json(actions),
            enabled: true,
            dryRun: true,
            hourlyCeiling: Math.round(hourlyCeiling),
            createdById: creatorId(ctx.staffId),
          },
        }),
    });

    revalidatePath(CAMPAIGNS_PATH);
    return { ok: true, message: "Campaign created, rehearsing. Read its runs before you send for real." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Pause a campaign, resume it, or take it out of rehearsal.
 *
 * Leaving dry run is the one decision on this page that reaches a real person's
 * inbox, so it is gated like a money decision: the capability plus a typed
 * reason of at least eight characters, recorded on the audit row. Pausing needs
 * no reason — stopping is always allowed to be easy.
 */
export async function setCampaignStateAction(form: FormData): Promise<ReplyActionResult> {
  try {
    const id = String(form.get("id") ?? "");
    if (!id) return { ok: false, error: "Which campaign?" };

    const enabled = String(form.get("enabled") ?? "") === "true";
    const dryRun = String(form.get("dryRun") ?? "") === "true";
    const reason = String(form.get("reason") ?? "");

    // Gate before touching the row. Whether going live needs a reason depends
    // on the row's current `dryRun`, so the step-up cannot be decided until
    // after the read — but the plain capability check can, and a server action
    // that queries first would answer "that campaign no longer exists" to
    // someone who should not be told that it does.
    await requireCapability("automation.manage");

    const before = await prisma.automationRule.findUnique({
      where: { id },
      select: { name: true, enabled: true, dryRun: true, autoDisabledReason: true, trigger: true },
    });
    if (!before) throw new ReplyError("That campaign no longer exists.");

    /**
     * It has to actually be a campaign.
     *
     * The id arrives in a form post, and nothing here checked what it pointed
     * at — so an ordinary automation rule's id could be posted to this action
     * and would be switched on, taken live, and audited as `campaign.go_live`.
     * The audit trail would then describe a campaign decision that was really
     * a change to an unrelated rule, which is worse than no trail: it is a
     * confident wrong answer to "who turned this on?".
     */
    const kind =
      before.trigger && typeof before.trigger === "object" && !Array.isArray(before.trigger)
        ? (before.trigger as { kind?: unknown }).kind
        : null;
    if (kind !== "schedule") {
      throw new ReplyError(
        "That is an automation rule, not a campaign. Change it on the Rules page, where its trigger and conditions are editable.",
      );
    }

    /**
     * Pausing changes `enabled`, and nothing else.
     *
     * The menu posts `dryRun = mode === "live" ? false : true`, so choosing
     * "Paused" on a LIVE campaign also sent `dryRun: true` — quietly putting
     * it back into rehearsal. `goingLive` was false (it was already live), so
     * no reason was required, the message said only "Campaign paused", and
     * re-arming it afterwards then demanded a reason it had not needed a
     * moment earlier. Stopping something must not silently change what it
     * will do when it restarts.
     */
    const nextDryRun = enabled ? dryRun : before.dryRun;
    const goingLive = before.dryRun && !nextDryRun;
    const ctx = goingLive
      ? await requireConfirmed("automation.manage", reason)
      : await requireCapability("automation.manage");

    await mutateAs(ctx, {
      action: goingLive ? "campaign.go_live" : "campaign.update_state",
      entityType: "AutomationRule",
      entityId: id,
      reason: goingLive ? reason : undefined,
      before,
      metadata: { name: before.name, enabled, dryRun: nextDryRun },
      run: (tx) =>
        tx.automationRule.update({
          where: { id },
          data: {
            enabled,
            dryRun: nextDryRun,
            // Re-enabling clears the auto-disable note. Leaving it would make a
            // running campaign display the reason it was once stopped, which
            // reads as still being stopped.
            ...(enabled && before.autoDisabledReason
              ? { autoDisabledAt: null, autoDisabledReason: null }
              : {}),
          },
        }),
    });

    revalidatePath(CAMPAIGNS_PATH);
    if (!enabled) return { ok: true, message: "Campaign paused." };
    return { ok: true, message: dryRun ? "Campaign is rehearsing." : "Campaign is live and will email real people." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
