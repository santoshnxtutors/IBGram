"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { dispatchEvent } from "@/lib/notifications/event";
import { recordFirstResponse } from "@/lib/leads/ingest";

import { AccessDeniedError, isMissingTableError, requireCapability, type StaffContext } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { OUTCOMES, STAGES } from "./lead-stages";
import { inTerritory } from "./record-scope";
import { scopeWhere, withScope } from "./scope";
import { isPlaceholderStaffId } from "./work";

/**
 * Working a lead.
 *
 * The demand desk shipped read-only: an operator could see the queue and not
 * touch it, which is a report, not a desk. These are the four things somebody
 * actually does — take it, move it, reply to it, finish it.
 *
 * Every one returns `{ ok }` or `{ error }` and nothing throws, for the same
 * reason the other action modules do it: a thrown server action reaches the
 * browser as an opaque digest, so the operator who just clicked "Take" would
 * not know whether it ran.
 */

export type LeadActionResult = { ok: true; message: string } | { ok: false; error: string };

const STAGE_VALUES = new Set(STAGES.map((s) => s.value));

/** Stages that end the pipeline. Reaching one stops the clock. */
const CLOSING_STAGES = new Set(["won", "lost"]);

const OUTCOME_VALUES = new Set<string>(OUTCOMES);

const PATH = "/admin/demand";

function describe(caught: unknown): string {
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  if (isMissingTableError(caught)) {
    return "The demand tables are not available on this environment yet — the Phase 4 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/**
 * Take ownership.
 *
 * Reassignment is allowed and recorded: a lead sitting with somebody on leave
 * must be claimable, and refusing would leave the queue stuck behind one
 * person's absence. The audit row names both owners so it is never a mystery.
 */
export async function claimLeadAction(form: FormData): Promise<LeadActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = String(form.get("id") ?? "");
    if (!id) return { ok: false, error: "Which lead?" };
    if (!(await inTerritory(ctx, "demandLead", id))) return { ok: false, error: "That lead no longer exists." };

    /**
     * The cutover owner signs in with a synthetic `env:<username>` staff id
     * that has no StaffMember row. Writing it into `Lead.ownerId` violates the
     * foreign key, so "Take" would fail with raw driver text for the one
     * account that holds every capability. Refused in words instead.
     */
    if (isPlaceholderStaffId(ctx.staffId)) {
      return {
        ok: false,
        error: "That sign-in has no staff record yet, so a lead cannot be assigned to it.",
      };
    }

    const before = await prisma.lead.findUnique({
      where: { id },
      select: { id: true, ownerId: true, stage: true },
    });
    if (!before) return { ok: false, error: "That lead no longer exists." };
    if (before.ownerId === ctx.staffId) return { ok: true, message: "Already yours." };

    await mutateAs(ctx, {
      action: "lead.claim",
      entityType: "Lead",
      entityId: id,
      before,
      metadata: { from: before.ownerId, to: ctx.staffId },
      run: (tx) => tx.lead.update({ where: { id }, data: { ownerId: ctx.staffId } }),
    });

    revalidatePath(PATH);
    return { ok: true, message: before.ownerId ? "Taken over." : "Taken." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/** Hand a lead to a named person. */
export async function assignLeadAction(form: FormData): Promise<LeadActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = String(form.get("id") ?? "");
    const ownerId = String(form.get("ownerId") ?? "");
    if (!id) return { ok: false, error: "Which lead?" };
    if (!(await inTerritory(ctx, "demandLead", id))) return { ok: false, error: "That lead no longer exists." };

    const before = await prisma.lead.findUnique({
      where: { id },
      select: { id: true, ownerId: true },
    });
    if (!before) return { ok: false, error: "That lead no longer exists." };

    if (ownerId) {
      // Only an active staff member may be given work. Assigning to somebody
      // offboarded creates invisible work: the lead has an owner, so it never
      // shows as unassigned, and that owner never opens the console again.
      const target = await prisma.staffMember.findUnique({
        where: { id: ownerId },
        select: { id: true, status: true },
      });
      if (!target) return { ok: false, error: "That person is not on the staff list." };
      if (target.status !== "active") {
        return { ok: false, error: "That person is not active, so they cannot be given work." };
      }
    }

    await mutateAs(ctx, {
      action: ownerId ? "lead.assign" : "lead.unassign",
      entityType: "Lead",
      entityId: id,
      before,
      metadata: { from: before.ownerId, to: ownerId || null },
      run: (tx) => tx.lead.update({ where: { id }, data: { ownerId: ownerId || null } }),
    });

    if (ownerId && before.ownerId) {
      await dispatchEvent({
        type: "lead.reassigned",
        subjectType: "Lead",
        subjectId: id,
        payload: { userIds: [ownerId] },
      }).catch(() => {});
    } else if (ownerId) {
      await dispatchEvent({
        type: "lead.assigned",
        subjectType: "Lead",
        subjectId: id,
        payload: { userIds: [ownerId] },
      }).catch(() => {});
    }

    revalidatePath(PATH);
    return { ok: true, message: ownerId ? "Assigned." : "Returned to the unassigned queue." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Move a lead along the pipeline.
 *
 * Reaching a closing stage stamps `closedAt` and an outcome in the same write.
 * Leaving them to a second action is how a lead ends up marked "won" with its
 * SLA clock still running.
 */
export async function setStageAction(form: FormData): Promise<LeadActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = String(form.get("id") ?? "");
    const stage = String(form.get("stage") ?? "");
    if (!id) return { ok: false, error: "Which lead?" };
    if (!(await inTerritory(ctx, "demandLead", id))) return { ok: false, error: "That lead no longer exists." };
    if (!STAGE_VALUES.has(stage as (typeof STAGES)[number]["value"])) {
      return { ok: false, error: "That is not a stage." };
    }

    const before = await prisma.lead.findUnique({
      where: { id },
      select: { id: true, stage: true, closedAt: true, outcome: true, firstResponseAt: true },
    });
    if (!before) return { ok: false, error: "That lead no longer exists." };
    if (before.stage === stage) return { ok: true, message: "Already there." };

    const closing = CLOSING_STAGES.has(stage);
    const now = new Date();

    await mutateAs(ctx, {
      action: "lead.stage",
      entityType: "Lead",
      entityId: id,
      before,
      metadata: { from: before.stage, to: stage },
      run: (tx) =>
        tx.lead.update({
          where: { id },
          data: {
            stage,
            closedAt: closing ? (before.closedAt ?? now) : null,
            outcome: closing ? stage : null,
            // Moving off "new" IS a response. Stamped only if absent, so the
            // measured response time is the first one, not the latest.
            firstResponseAt: before.firstResponseAt ?? (stage === "new" ? null : now),
          },
        }),
    });

    revalidatePath(PATH);
    return { ok: true, message: closing ? `Closed as ${stage}.` : "Stage updated." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Stop the SLA clock.
 *
 * Separate from the stage change because the two are genuinely different
 * events: somebody can reply without qualifying the lead, and an SLA measures
 * time to first reply, not time to progress.
 */
export async function markRespondedAction(form: FormData): Promise<LeadActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = String(form.get("id") ?? "");
    if (!id) return { ok: false, error: "Which lead?" };
    if (!(await inTerritory(ctx, "demandLead", id))) return { ok: false, error: "That lead no longer exists." };

    const stopped = await recordFirstResponse(id);
    if (!stopped) return { ok: true, message: "Already answered — the clock was already stopped." };

    await mutateAs(ctx, {
      action: "lead.responded",
      entityType: "Lead",
      entityId: id,
      run: async (tx) => tx.lead.findUnique({ where: { id }, select: { id: true } }),
    });

    revalidatePath(PATH);
    return { ok: true, message: "Marked as answered. The clock has stopped." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/** Close a lead with an explicit outcome, without implying a pipeline stage. */
export async function closeLeadAction(form: FormData): Promise<LeadActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = String(form.get("id") ?? "");
    const outcome = String(form.get("outcome") ?? "");
    if (!id) return { ok: false, error: "Which lead?" };
    if (!(await inTerritory(ctx, "demandLead", id))) return { ok: false, error: "That lead no longer exists." };
    if (!OUTCOME_VALUES.has(outcome)) return { ok: false, error: "Choose an outcome." };

    const before = await prisma.lead.findUnique({
      where: { id },
      select: { id: true, stage: true, closedAt: true, outcome: true },
    });
    if (!before) return { ok: false, error: "That lead no longer exists." };

    const now = new Date();
    await mutateAs(ctx, {
      action: "lead.close",
      entityType: "Lead",
      entityId: id,
      before,
      metadata: { outcome },
      run: (tx) =>
        tx.lead.update({
          where: { id },
          data: {
            outcome,
            closedAt: before.closedAt ?? now,
            // "won" and "lost" are also stages; duplicate and spam are not, so
            // those keep whatever stage the lead had reached.
            stage: outcome === "won" || outcome === "lost" ? outcome : before.stage,
          },
        }),
    });

    revalidatePath(PATH);
    return { ok: true, message: `Closed as ${outcome}.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

const leadIdSchema = z
  .string({ message: "Which lead?" })
  .trim()
  .min(1, { message: "Which lead?" })
  .max(64, { message: "That is not a lead id." });

const valueSchema = z.object({
  id: leadIdSchema,
  value: z
    .string({ message: "Give the value as a number." })
    .trim()
    .regex(/^(\d{1,10}(\.\d{1,2})?)?$/, {
      message: "Give the value as a number with up to 2 decimal places, or leave it blank.",
    }),
});

const nextActionSchema = z.object({
  id: leadIdSchema,
  at: z
    .string({ message: "Pick when the next action is due." })
    .trim()
    .max(40, { message: "Pick a valid date and time." })
    .refine((value) => value === "" || !Number.isNaN(Date.parse(value)), {
      message: "Pick a valid date and time.",
    }),
});

/** Within a day back (a slightly late entry) to a year ahead. */
const NEXT_ACTION_PAST_MS = 24 * 60 * 60_000;
const NEXT_ACTION_FUTURE_MS = 366 * 24 * 60 * 60_000;

function firstProblem(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}

/**
 * The lead, read through the operator's territory: an id typed into a crafted
 * request for a lead outside it is simply not found.
 */
function leadInScope(ctx: StaffContext, id: string) {
  return prisma.lead.findFirst({
    where: withScope({ id }, scopeWhere(ctx, "demand")),
    select: { id: true, value: true, currency: true, nextActionAt: true },
  });
}

/**
 * What the lead is expected to be worth, in its own currency. Blank clears it:
 * unknown is null, never zero, which would read as "worth nothing".
 */
export async function setLeadValueAction(form: FormData): Promise<LeadActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    // The value is money. Someone who may not see it may not set it either,
    // or "Value unchanged." would answer their guesses at it.
    if (!ctx.capabilities.has("money.view")) return { ok: false, error: "You do not have access to do that." };
    const parsed = valueSchema.safeParse({
      id: form.get("id"),
      // "45,000" is how people type it.
      value: String(form.get("value") ?? "").replaceAll(",", ""),
    });
    if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
    const { id } = parsed.data;
    const value = parsed.data.value === "" ? null : parsed.data.value;

    const lead = await leadInScope(ctx, id);
    if (!lead) return { ok: false, error: "That lead no longer exists." };
    const from = lead.value === null ? null : lead.value.toString();
    const unchanged = from === null || value === null ? from === value : Number(from) === Number(value);
    if (unchanged) return { ok: true, message: "Value unchanged." };

    await mutateAs(ctx, {
      action: "lead.value",
      entityType: "Lead",
      entityId: id,
      before: { value: from, currency: lead.currency },
      after: { value, currency: lead.currency },
      run: (tx) => tx.lead.update({ where: { id }, data: { value } }),
    });

    revalidatePath(PATH);
    return { ok: true, message: value === null ? "Value cleared." : "Value saved." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * When somebody must next touch the lead. `at` is an ISO instant, converted
 * from the operator's own clock in the browser; blank clears it.
 */
export async function setNextActionAction(form: FormData): Promise<LeadActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const parsed = nextActionSchema.safeParse({ id: form.get("id"), at: form.get("at") ?? "" });
    if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
    const { id } = parsed.data;
    const at = parsed.data.at === "" ? null : new Date(parsed.data.at);

    if (at) {
      const now = Date.now();
      if (at.getTime() < now - NEXT_ACTION_PAST_MS) return { ok: false, error: "Pick a time from today onwards." };
      if (at.getTime() > now + NEXT_ACTION_FUTURE_MS) return { ok: false, error: "Pick a time within the next year." };
    }

    const lead = await leadInScope(ctx, id);
    if (!lead) return { ok: false, error: "That lead no longer exists." };

    await mutateAs(ctx, {
      action: "lead.next_action",
      entityType: "Lead",
      entityId: id,
      before: { nextActionAt: lead.nextActionAt?.toISOString() ?? null },
      after: { nextActionAt: at?.toISOString() ?? null },
      run: (tx) => tx.lead.update({ where: { id }, data: { nextActionAt: at } }),
    });

    revalidatePath(PATH);
    return { ok: true, message: at ? "Next action set." : "Next action cleared." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * The next thing to work on, optionally within one queue.
 *
 * Work-order mode: the operator presses "next" rather than choosing a row,
 * which is the difference between working a queue and browsing a table.
 *
 * Order: breached first (already late), then by deadline, then oldest. Their
 * own leads before unowned ones — finishing what you started beats starting
 * something new.
 *
 * `scope` is the compiled `where` of the saved view or filter the desk is
 * showing, so "next" means next in THIS queue. Without it an operator working
 * the "Breached, Gurgaon" view is handed a lead that view does not contain,
 * and loses the place they deliberately opened.
 *
 * Omitting `scope`, or passing the `{}` that `toPrismaWhere` returns for no
 * filters, reproduces the unfiltered behaviour exactly: both queries keep the
 * shape they had, rather than gaining an `AND` wrapper that would mean the
 * same rows but break every caller asserting on them.
 *
 * The viewer's own territory and reach are ANDed here, never taken from the
 * caller: this is a server action, so `scope` can arrive from a browser. With
 * "own" reach the unowned pass finds nothing, which is the rule: unassigned
 * leads reach people through routing and their lead, not through "next".
 */
export async function nextLeadId(scope?: Record<string, unknown> | null): Promise<string | null> {
  const ctx = await requireCapability("leads.view");

  const reachable = withScope(scope ?? {}, scopeWhere(ctx, "demand"));
  const narrow = Object.keys(reachable).length > 0 ? reachable : null;
  // AND rather than a merged object: the view's filter may already constrain
  // `ownerId` or `closedAt`, and spreading would let one silently overwrite
  // the other — a "next" that hands over a closed lead.
  const within = (base: Record<string, unknown>): Record<string, unknown> =>
    narrow ? { AND: [narrow, base] } : base;

  const mine = await prisma.lead.findFirst({
    where: within({ ownerId: ctx.staffId, closedAt: null, firstResponseAt: null }),
    orderBy: [{ slaBreachedAt: "asc" }, { slaDueAt: "asc" }, { createdAt: "asc" }],
    select: { id: true },
  });
  if (mine) return mine.id;

  const unowned = await prisma.lead.findFirst({
    where: within({ ownerId: null, closedAt: null }),
    orderBy: [{ slaDueAt: "asc" }, { createdAt: "asc" }],
    select: { id: true },
  });
  return unowned?.id ?? null;
}
