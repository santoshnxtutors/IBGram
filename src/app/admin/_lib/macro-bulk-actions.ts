"use server";

import { z } from "zod";

import { prisma } from "@/lib/db";
import { AccessDeniedError, getStaffContext, isMissingTableError, requireConfirmed } from "./access";
import { AuditRequiredError } from "./audit";
import { BulkRefusedError, UNDO_WINDOW_DAYS, formatWhen, previewBulk, undoBulk } from "./bulk";
import type { BulkPreviewResult, BulkRunResult, BulkUndoResult } from "./bulk-actions";
import { macroForRun, macroRestore, macroSurfaceFor, macroTargets } from "./macro-bulk";
import { MACRO_RUN_PREFIX, MacroError } from "./macro-schema";
import { runMacro } from "./macros";
import { countMatching } from "./surface-query";
import { heldFields, parseFilters, validateFilters } from "../_ui/ledger-filters";
import type { Selection } from "../_ui/ledger-state";

/**
 * Macros on the bulk bar (gap 16): count, run and undo, with the same result
 * shapes as `bulk-actions.ts` so the bar treats a macro like any bulk action —
 * including "select all matching", which the toolbar's MacroMenu refuses.
 *
 * Each returns `{ ok }` or `{ error }`; a server action that throws reaches
 * the browser as an opaque digest.
 */

type MacroBulkInput = {
  macroId: string;
  selection: Selection;
  /** The serialised `f` filter from the URL, for "select all matching". */
  filters?: string | null;
  reason: string;
};

const UNREADABLE = "The selection could not be read. Reload the page and select the rows again.";
const ROW_ID = z.string({ message: UNREADABLE });
const REASON = z.string({ message: "Write a reason of at least 8 characters — it goes on the audit trail." });

/** A server action is a public endpoint: the browser's payload is checked, not trusted. */
const inputSchema = z.object({
  macroId: z.string({ message: "Which macro should run?" }).min(1, "Which macro should run?").max(64, "Which macro should run?"),
  selection: z.discriminatedUnion(
    "mode",
    [
      z.object({ mode: z.literal("none", { message: UNREADABLE }) }),
      z.object({ mode: z.literal("ids", { message: UNREADABLE }), ids: z.array(ROW_ID, { message: UNREADABLE }) }),
      z.object({
        mode: z.literal("matching", { message: UNREADABLE }),
        excluded: z.array(ROW_ID, { message: UNREADABLE }),
        estimated: z.number({ message: UNREADABLE }).default(0),
      }),
    ],
    { message: UNREADABLE },
  ),
  filters: z.string({ message: "That filter could not be read." }).max(4000, "That filter is too long.").nullish(),
  reason: REASON,
}, { message: UNREADABLE });

const undoSchema = z.object({
  operationId: z.string({ message: "Which macro run should be undone?" }).min(1, "Which macro run should be undone?").max(64, "Which macro run should be undone?"),
  reason: REASON,
}, { message: "Which macro run should be undone?" });

function parsed<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw new BulkRefusedError(result.error.issues[0]?.message ?? UNREADABLE);
  return result.data;
}

function isNextControlFlow(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_");
}

/** A refusal a person can act on becomes a sentence; anything else is logged. */
function failure(error: unknown, what: string): { ok: false; error: string } {
  if (isNextControlFlow(error)) throw error;
  if (error instanceof BulkRefusedError || error instanceof MacroError || error instanceof AuditRequiredError) {
    return { ok: false, error: error.message };
  }
  if (error instanceof AccessDeniedError) {
    return {
      ok: false,
      error:
        error.reason === "no-reason"
          ? "Write a reason of at least 8 characters — it goes on the audit trail."
          : "You do not have the capability for this macro.",
    };
  }
  if (isMissingTableError(error)) {
    return {
      ok: false,
      error: "Macros are not available yet — their tables have not been migrated on this environment.",
    };
  }
  console.error(`[macro-bulk] ${what} failed`, error);
  return { ok: false, error: "Something went wrong running that. Nothing further was changed." };
}

/**
 * The macro and the gate in front of it. Signed in first, so the macro read
 * that decides WHICH capability applies is never open to an anonymous caller.
 */
async function gate(input: MacroBulkInput) {
  if (!(await getStaffContext())) {
    throw new BulkRefusedError("You are not signed in, so this cannot be attributed to anyone.");
  }
  const macro = await macroForRun(input.macroId);
  const actor = await requireConfirmed(macro.capability, input.reason ?? "");
  return { macro, actor };
}

/** How many rows the macro would change, counted the way the ledger counts. */
export async function previewMacroBulkAction(raw: MacroBulkInput): Promise<BulkPreviewResult> {
  try {
    const input = parsed(inputSchema, raw);
    const { macro, actor } = await gate(input);
    // What the actor may filter by: a money filter would reveal the amount through the count.
    const fields = heldFields(macro.surface.filterFields, actor.capabilities);
    const preview = await previewBulk({
      surface: macro.surface.key,
      selection: input.selection,
      filters: validateFilters(parseFilters(input.filters ?? null), fields),
      fields,
      // The ledger's own count: same base conditions and territory as the table.
      countMatching: () => countMatching(macro.surface.key, input.filters ?? null, actor),
    });
    return {
      ok: true,
      affected: preview.affected,
      describedFilters: preview.describedFilters,
      actionLabel: `Run "${macro.name}"`,
      valueLabel: macro.name,
    };
  } catch (error) {
    return failure(error, "preview");
  }
}

/** Run it through `runMacro`, so it is one BulkOperation, reversible for seven days. */
export async function runMacroBulkAction(raw: MacroBulkInput): Promise<BulkRunResult> {
  try {
    const input = parsed(inputSchema, raw);
    const { macro, actor } = await gate(input);
    const reason = (input.reason ?? "").trim();
    const targets = await macroTargets({
      target: macro,
      selection: input.selection,
      filters: input.filters ?? null,
      actor,
    });
    const result = await runMacro({
      macroId: macro.id,
      targets,
      reason,
      filters:
        input.selection.mode === "matching"
          ? validateFilters(parseFilters(input.filters ?? null), macro.surface.filterFields, actor.capabilities)
          : undefined,
    });

    // runMacro reports totals; the rows that failed are on the operation.
    const [failedRows, failedCount] = await Promise.all([
      prisma.bulkOperationRow.findMany({
        where: { operationId: result.operationId, status: "failed" },
        select: { entityId: true, error: true },
        take: 50,
      }),
      prisma.bulkOperationRow.count({ where: { operationId: result.operationId, status: "failed" } }),
    ]);

    const undoable = result.succeeded > 0;
    return {
      ok: true,
      report: {
        operationId: result.operationId,
        surface: macro.surface.key,
        action: `${MACRO_RUN_PREFIX}${result.macroName}`,
        actionLabel: `Run "${result.macroName}"`,
        valueLabel: result.macroName,
        totalRows: result.total,
        succeeded: result.succeeded,
        failed: result.failed,
        status: result.succeeded === 0 ? "failed" : "done",
        undoable,
        undoNote: undoable
          ? `You can undo this until ${formatWhen(result.undoableUntil)} (${UNDO_WINDOW_DAYS} days).`
          : "Nothing changed, so there is nothing to undo.",
        failures: failedRows.map((row) => ({ entityId: row.entityId, error: row.error ?? "Unknown error." })),
        moreFailures: Math.max(0, failedCount - failedRows.length),
      },
    };
  } catch (error) {
    return failure(error, "run");
  }
}

/**
 * Put a macro run back. `undoBulkAction` cannot: its registry holds the
 * single-field actions, and a macro writes several fields and a note.
 *
 * The capability and the fields to restore come from the operation's surface,
 * never from the request, and `undoBulk` enforces the window and who may undo.
 */
export async function undoMacroBulkAction(raw: { operationId: string; reason: string }): Promise<BulkUndoResult> {
  try {
    const input = parsed(undoSchema, raw);
    const operationId = input.operationId;
    if (!(await getStaffContext())) {
      throw new BulkRefusedError("You are not signed in, so this cannot be attributed to anyone.");
    }

    const operation = await prisma.bulkOperation.findUnique({
      where: { id: operationId },
      select: { action: true, surface: true },
    });
    if (!operation) {
      throw new BulkRefusedError("That bulk action is not in the log any more, so there is nothing to undo.");
    }
    if (!operation.action.startsWith(MACRO_RUN_PREFIX)) {
      throw new BulkRefusedError("That is not a macro run, so it is undone from the bulk action it came from.");
    }

    const target = macroSurfaceFor(operation.surface);
    await requireConfirmed(target.capability, input.reason ?? "");
    const report = await undoBulk({
      operationId,
      reason: (input.reason ?? "").trim(),
      restore: macroRestore(target),
    });

    const failures = report.rows
      .filter((row) => row.status === "failed")
      .map((row) => ({ entityId: row.entityId, error: row.error ?? "Unknown error." }));
    return {
      ok: true,
      restored: report.restored,
      failed: report.failed,
      complete: report.complete,
      failures: failures.slice(0, 50),
      moreFailures: Math.max(0, failures.length - 50),
    };
  } catch (error) {
    return failure(error, "undo");
  }
}
