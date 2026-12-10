"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { runGiveBack } from "@/lib/work/giveback";
import {
  canUndo,
  GIVE_BACK_DAYS,
  giveBackDeadline,
  isWorkType,
  outcomeStatus,
  parsePriority,
  UNDO_WINDOW_MS,
} from "@/lib/work/queue";

import { AccessDeniedError, isMissingTableError, requireCapability } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { inTerritory } from "./record-scope";
import { reachApplies, scopeWhere, withScope } from "./scope";
import { isPlaceholderStaffId } from "./work";

/**
 * Working a work item.
 *
 * Shaped exactly like `lead-actions.ts`: every export returns `{ ok }` or
 * `{ error }` and nothing throws, because a thrown server action reaches the
 * browser as an opaque digest and the operator who just tapped "Done" would
 * have no idea whether it landed.
 *
 * Three things in here are load-bearing rather than cosmetic:
 *
 *   1. **Nothing is ever assigned to a staff member who is not active.**
 *      Assigned work is invisible work — it never appears in an unassigned
 *      queue, and the person holding it has stopped signing in.
 *   2. **Undo is bounded and audited as its own event.** An unbounded undo is
 *      not an undo, it is a silent reversal of a write somebody has already
 *      read in the trail.
 *   3. **A bulk outcome reports what changed, not what was ticked.** The count
 *      comes from the database, so five selected rows of which two were already
 *      closed reports three.
 */

export type WorkActionResult = { ok: true; message: string } | { ok: false; error: string };

const PATHS = ["/admin/work", "/admin/problems", "/admin/cover"] as const;

function refresh(extra?: string): void {
  for (const path of PATHS) revalidatePath(path);
  if (extra) revalidatePath(extra);
}

function describe(caught: unknown): string {
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  if (isMissingTableError(caught)) {
    return "The work tables are not available on this environment yet — the Phase 4 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function text(form: FormData, key: string): string {
  return String(form.get(key) ?? "").trim();
}

/**
 * The one guard every assignment goes through.
 *
 * One function rather than a check at each call site, because there are five
 * ways to give somebody work on these screens — create, hand over, take a
 * problem, assign a problem, move a whole queue — and four of them being
 * careful is the same as none. Returns the id when it is safe to write.
 */
async function resolveAssignee(
  staffId: string,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (!staffId) return { ok: false, error: "Choose a person." };
  if (isPlaceholderStaffId(staffId)) {
    return {
      ok: false,
      error: "That sign-in has no staff record yet, so work cannot be assigned to it.",
    };
  }
  const target = await prisma.staffMember.findUnique({
    where: { id: staffId },
    select: { id: true, status: true },
  });
  if (!target) return { ok: false, error: "That person is not on the staff list." };
  if (target.status !== "active") {
    return { ok: false, error: "That person is not active, so they cannot be given work." };
  }
  return { ok: true, id: target.id };
}

/** A datetime-local value, or null. An unparseable date is dropped, not stored as Invalid Date. */
function parseDue(value: string): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Raise a piece of work. Nothing else in the console writes WorkItem rows yet. */
export async function createWorkItemAction(form: FormData): Promise<WorkActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const title = text(form, "title");
    const type = text(form, "type");
    if (!title) return { ok: false, error: "Give it a title — a list of blank rows is not a queue." };
    if (!isWorkType(type)) return { ok: false, error: "Choose what kind of work this is." };

    // Unassigned by default would be work nobody is shown; the person raising
    // it owns it until they hand it on.
    const assignee = await resolveAssignee(text(form, "assigneeId") || ctx.staffId);
    if (!assignee.ok) return assignee;

    const leadId = text(form, "leadId") || null;
    if (leadId && !(await inTerritory(ctx, "demandLead", leadId))) return { ok: false, error: "That lead no longer exists." };

    await mutateAs(ctx, {
      action: "work.create",
      entityType: "WorkItem",
      metadata: { type, assigneeId: assignee.id, leadId },
      run: (tx) =>
        tx.workItem.create({
          data: {
            type,
            title,
            notes: text(form, "notes") || null,
            assigneeId: assignee.id,
            leadId,
            subjectType: leadId ? "Lead" : null,
            subjectId: leadId,
            dueAt: parseDue(text(form, "dueAt")),
            priority: parsePriority(form.get("priority")),
          },
          select: { id: true },
        }),
    });

    refresh();
    return { ok: true, message: "Added." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * One tap, one outcome.
 *
 * The status and `completedAt` are written in the same statement as the
 * outcome. Splitting them is how a row ends up carrying "Done" while still
 * sitting open on somebody's list — the lead equivalent of that bug (closed
 * with the SLA clock still running) is documented in `lead-actions.ts`.
 */
export async function setOutcomeAction(form: FormData): Promise<WorkActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = text(form, "id");
    const outcome = text(form, "outcome");
    if (!id) return { ok: false, error: "Which item?" };

    const status = outcomeStatus(outcome);
    if (!status) return { ok: false, error: "That is not an outcome." };
    if (!(await inTerritory(ctx, "workItem", id))) return { ok: false, error: "That item no longer exists." };

    const before = await prisma.workItem.findUnique({
      where: { id },
      // The same fields the update selects back, so the audit diff compares
      // like with like. A `before` field the `after` select omits reads in the
      // trail as having changed to undefined — a status change nobody made.
      select: { id: true, status: true, outcome: true, completedAt: true },
    });
    if (!before) return { ok: false, error: "That item no longer exists." };
    if (before.status !== "open") return { ok: false, error: "That item is already closed." };

    const now = new Date();
    await mutateAs(ctx, {
      action: "work.outcome",
      entityType: "WorkItem",
      entityId: id,
      before,
      metadata: { outcome, status, undoableUntilMs: UNDO_WINDOW_MS },
      run: (tx) =>
        tx.workItem.update({
          where: { id },
          // `needsHelp` is deliberately NOT touched. A finished item has to
          // leave the Problems queue, but that is the queue's `status: "open"`
          // filter's job: clearing the flag here would be undone by nothing —
          // `undoOutcomeAction` restores the status, not the raised hand — so a
          // mis-tap plus an undo left the item open, out of the queue, and
          // stamped `helpAnsweredAt` as though a lead had answered it.
          data: { outcome, status, completedAt: now },
          select: { id: true, status: true, outcome: true, completedAt: true },
        }),
    });

    refresh();
    return { ok: true, message: "Recorded. You have two minutes to undo." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Take back an outcome, within two minutes, on the record.
 *
 * Bounded deliberately. An undo with no deadline reverses a write other people
 * may already have read, and it does so quietly — which is worse than no undo
 * at all, because the trail then shows an item that was never completed while
 * a report counted it. So: a hard window from `completedAt`, a refusal in plain
 * words past it, and `work.outcome.undo` as its OWN audit row rather than an
 * edit folded back into the original.
 */
export async function undoOutcomeAction(form: FormData): Promise<WorkActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = text(form, "id");
    if (!id) return { ok: false, error: "Which item?" };
    if (!(await inTerritory(ctx, "workItem", id))) return { ok: false, error: "That item no longer exists." };

    const before = await prisma.workItem.findUnique({
      where: { id },
      select: { id: true, status: true, outcome: true, completedAt: true },
    });
    if (!before) return { ok: false, error: "That item no longer exists." };
    if (before.status === "open") return { ok: true, message: "Nothing to undo — it is still open." };

    const now = new Date();
    if (!canUndo(before, now)) {
      return {
        ok: false,
        error: "Too late to undo this. Raise it again as new work so the change is visible.",
      };
    }

    // Guarded on the status we read, so two taps of Undo cannot both reopen —
    // and neither can an undo racing a bulk outcome on the same row.
    const reopened = await mutateAs(ctx, {
      action: "work.outcome.undo",
      entityType: "WorkItem",
      entityId: id,
      before,
      metadata: { undoneOutcome: before.outcome, completedAt: before.completedAt?.toISOString() ?? null },
      run: (tx) =>
        tx.workItem.updateMany({
          where: { id, status: before.status, completedAt: before.completedAt },
          data: { status: "open", outcome: null, completedAt: null },
        }),
    });

    if (reopened.count === 0) return { ok: false, error: "That item changed while you were looking at it." };

    refresh();
    return { ok: true, message: "Undone — it is back on your list." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * The same outcome across a selection.
 *
 * The count comes from `updateMany`, which only touches rows still open, so the
 * message is what actually changed and not how many boxes were ticked. The
 * difference is the whole value of the message: "4 updated" when two of them
 * were closed an hour ago by somebody else is a lie an operator will act on.
 *
 * Deliberately NOT undoable. Undo exists for the mis-tap of a single row; a
 * blanket reversal of a batch is a bigger, slower decision that belongs in the
 * open, one row at a time.
 */
export async function bulkOutcomeAction(form: FormData): Promise<WorkActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const outcome = text(form, "outcome");
    const status = outcomeStatus(outcome);
    if (!status) return { ok: false, error: "That is not an outcome." };

    const ids = form
      .getAll("ids")
      .map((value) => String(value).trim())
      .filter(Boolean);
    if (ids.length === 0) return { ok: false, error: "Tick at least one row first." };

    const now = new Date();
    const changed = await mutateAs(ctx, {
      action: "work.outcome.bulk",
      entityType: "WorkItem",
      metadata: { outcome, status, selected: ids.length, ids },
      run: (tx) =>
        tx.workItem.updateMany({
          // Inside the actor's reach: a ticked id they cannot see is skipped,
          // exactly like one somebody already closed.
          where: withScope({ id: { in: ids }, status: "open" }, scopeWhere(ctx, "work")),
          // No `needsHelp: false` here either, and for a second reason on top of
          // the one in `setOutcomeAction`: one statement covers rows that never
          // raised a hand, so a blanket write would mean the same field for
          // every row whatever its history.
          data: { outcome, status, completedAt: now },
        }),
    });

    refresh();
    const skipped = ids.length - changed.count;
    return {
      ok: true,
      message:
        skipped > 0
          ? `${changed.count} of ${ids.length} updated — ${skipped} had already been dealt with.`
          : `${changed.count} updated.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/** Notes. Replaces rather than appends, so the field is editable, not a log. */
export async function setNotesAction(form: FormData): Promise<WorkActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = text(form, "id");
    if (!id) return { ok: false, error: "Which item?" };
    if (!(await inTerritory(ctx, "workItem", id))) return { ok: false, error: "That item no longer exists." };

    const before = await prisma.workItem.findUnique({ where: { id }, select: { id: true, notes: true } });
    if (!before) return { ok: false, error: "That item no longer exists." };

    const notes = text(form, "notes");
    await mutateAs(ctx, {
      action: "work.notes",
      entityType: "WorkItem",
      entityId: id,
      before,
      run: (tx) =>
        tx.workItem.update({
          where: { id },
          data: { notes: notes || null },
          select: { id: true, notes: true },
        }),
    });

    refresh();
    return { ok: true, message: "Saved." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Hand one item to a named person — spec bullet 6.
 *
 * `handedFromId` records who it came from, which is what makes the hand-over
 * reversible and the question "why is this on my list?" answerable. No
 * `giveBackAt`: a single hand-over is a transfer. Only "move all work to…"
 * stamps a return date, because only that one is cover.
 */
export async function handOverWorkAction(form: FormData): Promise<WorkActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = text(form, "id");
    if (!id) return { ok: false, error: "Which item?" };
    // Handing on is only for work the actor can see.
    if (!(await inTerritory(ctx, "workItem", id))) return { ok: false, error: "That item no longer exists." };

    const before = await prisma.workItem.findUnique({
      where: { id },
      select: { id: true, assigneeId: true, handedFromId: true, status: true },
    });
    if (!before) return { ok: false, error: "That item no longer exists." };
    if (before.status !== "open") return { ok: false, error: "That item is closed, so there is nothing to hand on." };

    const assignee = await resolveAssignee(text(form, "assigneeId"));
    if (!assignee.ok) return assignee;
    if (assignee.id === before.assigneeId) return { ok: true, message: "They already have it." };

    await mutateAs(ctx, {
      action: "work.handover",
      entityType: "WorkItem",
      entityId: id,
      before,
      metadata: { from: before.assigneeId, to: assignee.id },
      run: (tx) =>
        tx.workItem.update({
          where: { id },
          data: { assigneeId: assignee.id, handedFromId: before.assigneeId },
          select: { id: true, assigneeId: true, handedFromId: true, status: true },
        }),
    });

    refresh();
    return { ok: true, message: "Handed over." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/** "I'm stuck" — raises the item into the Problems queue. */
export async function needHelpAction(form: FormData): Promise<WorkActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const id = text(form, "id");
    if (!id) return { ok: false, error: "Which item?" };
    if (!(await inTerritory(ctx, "workItem", id))) return { ok: false, error: "That item no longer exists." };

    const before = await prisma.workItem.findUnique({
      where: { id },
      select: { id: true, needsHelp: true, notes: true, status: true },
    });
    if (!before) return { ok: false, error: "That item no longer exists." };
    if (before.status !== "open") return { ok: false, error: "That item is closed." };
    if (before.needsHelp) return { ok: true, message: "Already in the Problems queue." };

    const question = text(form, "question");
    await mutateAs(ctx, {
      action: "work.help.raise",
      entityType: "WorkItem",
      entityId: id,
      before,
      metadata: { question: question || null },
      run: (tx) =>
        tx.workItem.update({
          where: { id },
          data: {
            needsHelp: true,
            // A new question clears the old answer stamp, or the queue would
            // show the item as already answered and nobody would look at it.
            helpAnsweredAt: null,
            notes: question ? appendNote(before.notes, `Asked: ${question}`) : before.notes,
          },
          select: { id: true, needsHelp: true, notes: true, status: true },
        }),
    });

    refresh();
    return { ok: true, message: "Raised. A lead will pick this up." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Answering a problem — reply, take, assign or close, in one action.
 *
 * Four buttons, one write, because all four are the same event: a lead has
 * looked at this and it is no longer waiting on them. Splitting them into four
 * actions would mean four chances for one of them to forget to clear
 * `needsHelp`, and an item left raised after it was answered is a queue that
 * grows and never shrinks.
 *
 * A reply is required unless the item is being reassigned, because "closed, no
 * comment" tells the person who raised their hand nothing at all.
 */
export async function answerProblemAction(form: FormData): Promise<WorkActionResult> {
  try {
    const ctx = await requireCapability("people.edit");
    const id = text(form, "id");
    if (!id) return { ok: false, error: "Which problem?" };
    if (!(await inTerritory(ctx, "workItem", id))) return { ok: false, error: "That item no longer exists." };

    const before = await prisma.workItem.findUnique({
      where: { id },
      select: { id: true, assigneeId: true, needsHelp: true, notes: true, helpAnsweredAt: true },
    });
    if (!before) return { ok: false, error: "That item no longer exists." };

    const reply = text(form, "reply");
    const take = text(form, "take") === "1";
    const requested = take ? ctx.staffId : text(form, "assigneeId");

    let assigneeId: string | null = null;
    if (requested) {
      const assignee = await resolveAssignee(requested);
      if (!assignee.ok) return assignee;
      assigneeId = assignee.id;
    }

    if (!reply && !assigneeId) {
      return {
        ok: false,
        error: "Write an answer, or hand it to somebody. Closing a problem in silence answers nothing.",
      };
    }

    const now = new Date();
    await mutateAs(ctx, {
      action: "work.help.answer",
      entityType: "WorkItem",
      entityId: id,
      before,
      metadata: { reply: reply || null, reassignedTo: assigneeId, took: take },
      run: (tx) =>
        tx.workItem.update({
          where: { id },
          data: {
            needsHelp: false,
            helpAnsweredAt: now,
            ...(assigneeId ? { assigneeId, handedFromId: before.assigneeId } : {}),
            notes: reply ? appendNote(before.notes, `Answered: ${reply}`) : before.notes,
          },
          select: { id: true, needsHelp: true, assigneeId: true, helpAnsweredAt: true, notes: true },
        }),
    });

    refresh();
    if (take) return { ok: true, message: "Taken." };
    if (assigneeId) return { ok: true, message: "Answered and reassigned." };
    return { ok: true, message: "Answered." };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * "Move all work to…" — spec bullet 7.
 *
 * COVER, not transfer. Both tables are stamped with `handedFromId` and a
 * `giveBackAt` seven days out in the same transaction, and `runGiveBack` walks
 * them home. Leads and work items move together on purpose: covering half of
 * somebody's queue is not covering their queue.
 *
 * The target is checked for being active by `resolveAssignee`, which is the
 * single most important line in this file — moving thirty leads onto an
 * offboarded account hides thirty pieces of live business behind an owner who
 * will never log in, and none of them show as unassigned.
 */
export async function moveAllWorkAction(form: FormData): Promise<WorkActionResult> {
  try {
    const ctx = await requireCapability("people.edit");
    const fromStaffId = text(form, "fromStaffId");
    if (!fromStaffId) return { ok: false, error: "Whose queue?" };

    const assignee = await resolveAssignee(text(form, "toStaffId"));
    if (!assignee.ok) return assignee;
    if (assignee.id === fromStaffId) {
      return { ok: false, error: "That is the same person. Pick somebody else to cover them." };
    }

    const from = await prisma.staffMember.findUnique({
      where: { id: fromStaffId },
      select: { id: true },
    });
    if (!from) return { ok: false, error: "That person is not on the staff list." };

    const now = new Date();
    const giveBackAt = giveBackDeadline(now);
    // Only rows inside the actor's reach move: a team lead covers their own
    // team's queue, and someone else's leads stay where they are.
    const leads = scopeWhere(ctx, "demand");
    const work = scopeWhere(ctx, "work");

    // Both tables in one transaction: a half-moved queue is worse than an
    // unmoved one, because nobody can tell which half they are responsible for.
    const moved = await mutateAs(ctx, {
      action: "queue.cover",
      entityType: "StaffMember",
      entityId: fromStaffId,
      metadata: {
        from: fromStaffId,
        to: assignee.id,
        giveBackAt: giveBackAt.toISOString(),
        // Rows that were already out on cover keep their ORIGINAL holder, so
        // the audit row says how many passed through rather than started here.
        note: "rows already on cover keep their original holder",
      },
      // A longer budget than the 5s default, chosen rather than inherited: this
      // is two unbounded `updateMany`s over one person's whole queue, and a
      // P2028 halfway through would leave the leads moved and the work items
      // not — exactly the half-moved queue the single transaction prevents.
      transaction: { timeout: 20_000, maxWait: 20_000 },
      run: async (tx) => {
        /**
         * Two passes, because cover can chain.
         *
         * A is on leave and B covers; B then goes on leave and C covers. A
         * single `updateMany` would overwrite `handedFromId` with B on rows
         * that still belong to A, and the give-back would hand A's queue to B
         * — who is also away. The original holder is the one the work must
         * return to, so rows already carrying a live cover stamp keep theirs
         * and only have the date extended.
         *
         * Split on `handedFromId: null` rather than on `giveBackAt`, because
         * that is the field being protected and a row can only have one.
         */
        const [freshLeads, chainedLeads, freshWork, chainedWork] = await Promise.all([
          tx.lead.updateMany({
            where: withScope({ ownerId: fromStaffId, closedAt: null, handedFromId: null }, leads),
            data: { ownerId: assignee.id, handedFromId: fromStaffId, giveBackAt },
          }),
          tx.lead.updateMany({
            where: withScope({ ownerId: fromStaffId, closedAt: null, handedFromId: { not: null } }, leads),
            data: { ownerId: assignee.id, giveBackAt },
          }),
          tx.workItem.updateMany({
            where: withScope({ assigneeId: fromStaffId, status: "open", handedFromId: null }, work),
            data: { assigneeId: assignee.id, handedFromId: fromStaffId, giveBackAt },
          }),
          tx.workItem.updateMany({
            where: withScope({ assigneeId: fromStaffId, status: "open", handedFromId: { not: null } }, work),
            data: { assigneeId: assignee.id, giveBackAt },
          }),
        ]);
        return {
          leads: freshLeads.count + chainedLeads.count,
          work: freshWork.count + chainedWork.count,
          chained: chainedLeads.count + chainedWork.count,
        };
      },
    });

    refresh("/admin/demand");
    if (moved.leads === 0 && moved.work === 0) {
      return { ok: true, message: "Nothing open to move — that queue is already clear." };
    }
    return {
      ok: true,
      message: `Covered ${moved.leads} lead${moved.leads === 1 ? "" : "s"} and ${moved.work} work item${moved.work === 1 ? "" : "s"}. Due back in ${GIVE_BACK_DAYS} days.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Run the give-back now.
 *
 * The sweep itself attributes its row-by-row writes to nobody, because the
 * return is the rule firing rather than a decision. This action records the
 * fact that a person asked for it, with the counts, so a queue that moved back
 * mid-afternoon is explainable.
 *
 * Idempotent: see `runGiveBack`. Pressing the button twice returns nothing the
 * second time.
 */
export async function returnDueWorkAction(): Promise<WorkActionResult> {
  try {
    const ctx = await requireCapability("people.edit");
    // The sweep hands back rows from every queue, most of which a team or own
    // reach cannot see. It runs on its own schedule anyway, so running it early
    // is for someone who sees every record.
    if (reachApplies(ctx, "work")) {
      return {
        ok: false,
        error: "This returns work from every queue, so it needs access to all records. It also runs on its own schedule.",
      };
    }
    const result = await runGiveBack();

    await mutateAs(ctx, {
      action: "queue.giveback.run",
      entityType: "WorkItem",
      metadata: { ...result },
      run: async () => result,
    });

    refresh("/admin/demand");
    if (result.scanned === 0) return { ok: true, message: "Nothing is due back yet." };
    const returned = result.leadsReturned + result.workReturned;
    const keptNote =
      result.kept > 0 ? ` ${result.kept} stayed put — whoever held them first is no longer active.` : "";
    const failedNote = result.failed > 0 ? ` ${result.failed} could not be moved; run it again.` : "";
    return { ok: true, message: `Returned ${returned}.${keptNote}${failedNote}` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Notes are a short running record, newest last.
 *
 * Capped, because `notes` is an unbounded text column on a row an operator can
 * append to all day, and a 200kB note is a page that will not render.
 */
const NOTES_LIMIT = 4000;

function appendNote(existing: string | null, line: string): string {
  const next = existing ? `${existing}\n${line}` : line;
  return next.length <= NOTES_LIMIT ? next : next.slice(next.length - NOTES_LIMIT);
}

const routingSchema = z.object({
  mode: z.enum(["on-today", "off", "always", "pause", "resume"], { message: "Choose on duty, off duty, always available, pause or resume." }),
  until: z.string({ message: "When does your duty end?" }).trim().max(40, { message: "When does your duty end?" }),
});

/** "On duty today" ends tonight; anything further out is not today. */
const DUTY_MAX_AHEAD_MS = 36 * 60 * 60_000;

/**
 * The signed-in person's own routing switches: on duty until tonight, off duty
 * now, back to no duty window, and pause or resume the queue. The router already honours both
 * (`isAvailable`); until now nothing but offboarding could set them.
 *
 * Self only. Whose duty it is comes from the session, never from the form, so
 * nobody can take a colleague off the rota by editing a request.
 */
export async function setMyRoutingAction(form: FormData): Promise<WorkActionResult> {
  try {
    const ctx = await requireCapability("leads.manage");
    const parsed = routingSchema.safeParse({ mode: form.get("mode"), until: form.get("until") ?? "" });
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
    const { mode } = parsed.data;

    if (isPlaceholderStaffId(ctx.staffId)) {
      return { ok: false, error: "That sign-in has no staff record yet, so nothing is routed to it." };
    }
    const self = await prisma.staffMember.findUnique({
      where: { id: ctx.staffId },
      select: { id: true, status: true, onDutyUntil: true, queuePaused: true },
    });
    if (!self) return { ok: false, error: "Your staff record was not found." };
    if (self.status !== "active") {
      return { ok: false, error: "Your account is not active, so nothing is routed to you anyway." };
    }

    const now = new Date();
    let data: { onDutyUntil: Date | null } | { queuePaused: boolean };
    if (mode === "pause" || mode === "resume") {
      data = { queuePaused: mode === "pause" };
    } else if (mode === "off") {
      // A window that has already ended: `isAvailable` skips it from now on.
      data = { onDutyUntil: now };
    } else if (mode === "always") {
      // No window at all, or one ended window keeps you out of routing for good.
      data = { onDutyUntil: null };
    } else {
      const until = new Date(parsed.data.until);
      if (Number.isNaN(until.getTime()) || until <= now || until.getTime() - now.getTime() > DUTY_MAX_AHEAD_MS) {
        return { ok: false, error: "Your duty has to end later today." };
      }
      data = { onDutyUntil: until };
    }

    await mutateAs(ctx, {
      action: mode === "pause" ? "staff.queue.pause" : mode === "resume" ? "staff.queue.resume" : "staff.duty",
      entityType: "StaffMember",
      entityId: self.id,
      before: { onDutyUntil: self.onDutyUntil?.toISOString() ?? null, queuePaused: self.queuePaused },
      after: "onDutyUntil" in data ? { onDutyUntil: data.onDutyUntil?.toISOString() ?? null } : data,
      run: (tx) => tx.staffMember.update({ where: { id: self.id }, data, select: { id: true } }),
    });

    refresh();
    const message = {
      "on-today": "On duty until tonight. New leads can be routed to you.",
      off: "Off duty. New leads go to someone else.",
      always: "Duty window cleared. You are available whenever your queue is not paused.",
      pause: "Queue paused. New leads go to someone else until you resume.",
      resume: "Queue resumed. New leads can be routed to you.",
    }[mode];
    return { ok: true, message };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
