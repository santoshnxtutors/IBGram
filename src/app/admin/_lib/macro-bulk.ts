import "server-only";

import { prisma } from "@/lib/db";

import type { StaffContext } from "./access";
import { BulkRefusedError, MAX_BULK_ROWS, type BulkTarget, type BulkTx, type BulkUndoRow } from "./bulk";
import type { Capability } from "./capabilities";
import { MACRO_SURFACES } from "./macros";
import { MacroError, describeMacro, noteFieldFor, safeParseMacroActions, writableFieldsFor } from "./macro-schema";
import { type ScopedSurface, scopeWhere, withScope } from "./scope";
import { idsMatching } from "./surface-query";
import { type SurfaceDefinition, getSurface } from "./surfaces";
import type { Selection } from "../_ui/ledger-state";

/**
 * Macros from the bulk bar (gap 16): the pieces `macro-bulk-actions.ts` needs
 * that `macros.ts` does not already provide — resolving "select all matching"
 * to rows, and putting a macro run back.
 *
 * The run itself is still `runMacro`, so a macro fired from the bulk bar gets
 * exactly the per-row transaction, report and seven-day record a toolbar run
 * gets.
 */

/** Which territory rule narrows each macro surface (`scope.ts`). */
const TERRITORY: Record<string, ScopedSurface> = { leads: "leads", tutors: "tutors" };

export type MacroSurface = {
  surface: SurfaceDefinition;
  model: string;
  capability: Capability;
  territory: ScopedSurface;
};

/**
 * The surface a macro runs on, with the model and capability `macros.ts` pairs
 * it with. A surface missing from either map is refused, so adding one to
 * MACRO_SURFACES cannot run unscoped here.
 */
export function macroSurfaceFor(surfaceKey: string): MacroSurface {
  const surface = getSurface(surfaceKey);
  if (!surface || !Object.hasOwn(MACRO_SURFACES, surface.key) || !Object.hasOwn(TERRITORY, surface.key)) {
    throw new MacroError("Macros are not available on that list.");
  }
  return { surface, ...MACRO_SURFACES[surface.key]!, territory: TERRITORY[surface.key]! };
}

export type MacroForRun = MacroSurface & { id: string; name: string; description: string[] };

/** The macro, refused in words when it is gone, off, or has nothing left that runs. */
export async function macroForRun(macroId: unknown): Promise<MacroForRun> {
  if (typeof macroId !== "string" || macroId.length === 0 || macroId.length > 64) {
    throw new MacroError("Which macro should run?");
  }
  const macro = await prisma.macro.findUnique({
    where: { id: macroId },
    select: { id: true, name: true, surface: true, actions: true, enabled: true },
  });
  if (!macro) throw new MacroError("That macro no longer exists.");
  if (!macro.enabled) throw new MacroError("That macro is switched off.");
  const target = macroSurfaceFor(macro.surface);
  const actions = safeParseMacroActions(macro.actions, target.surface);
  if (actions.length === 0) {
    throw new MacroError(
      "Every action in this macro refers to a field that can no longer be set. Edit the macro before running it.",
    );
  }
  return { ...target, id: macro.id, name: macro.name, description: describeMacro(actions, target.surface) };
}

type IdReader = { findMany(args: unknown): Promise<Array<{ id: string }>> };

/**
 * The rows a macro run will change.
 *
 * Ticked ids are read back through the actor's territory, so a crafted id
 * outside it is simply not there. "All matching" goes through `idsMatching`,
 * the ledger's own resolver — same base conditions (a soft-deleted tutor is
 * not on the list, so it is not in the run) and the same territory — and is
 * refused above the cap rather than quietly truncated.
 */
export async function macroTargets(input: {
  target: MacroSurface;
  selection: Selection;
  filters: string | null;
  actor: StaffContext;
}): Promise<BulkTarget[]> {
  const { target, selection, actor } = input;
  const entityType = target.surface.entityType;
  if (!selection || selection.mode === "none") {
    throw new BulkRefusedError("Nothing is selected, so there is nothing to change.");
  }

  if (selection.mode === "ids") {
    const ids = [
      ...new Set((selection.ids ?? []).filter((id) => typeof id === "string" && id.length > 0 && id.length <= 64)),
    ];
    if (ids.length > MAX_BULK_ROWS) {
      throw new BulkRefusedError(
        `${ids.length.toLocaleString("en-IN")} rows is more than one bulk action may change (${MAX_BULK_ROWS.toLocaleString("en-IN")}).`,
      );
    }
    const territory = scopeWhere(actor, target.territory);
    const allowed =
      territory && ids.length > 0
        ? (
            await (prisma as unknown as Record<string, IdReader>)[target.model]!.findMany({
              where: withScope({ id: { in: ids } }, territory),
              select: { id: true },
            })
          ).map((row) => row.id)
        : ids;
    if (allowed.length === 0) throw new BulkRefusedError("Nothing is selected, so there is nothing to change.");
    return allowed.map((id) => ({ entityType, entityId: id }));
  }

  const excluded = (selection.excluded ?? []).filter((id): id is string => typeof id === "string" && id.length > 0);
  const { ids, truncated } = await idsMatching(target.surface.key, input.filters, {
    limit: MAX_BULK_ROWS,
    excluded,
    viewer: actor,
  });
  if (truncated) {
    throw new BulkRefusedError(
      `More than ${MAX_BULK_ROWS.toLocaleString("en-IN")} rows match this filter, which is more than one bulk action may change. Narrow the filter and run it in batches.`,
    );
  }
  if (ids.length === 0) {
    throw new BulkRefusedError("Nothing matches this filter any more, so there is nothing to change.");
  }
  return ids.map((id) => ({ entityType, entityId: id }));
}

type Updater = { update(args: unknown): Promise<unknown> };

/**
 * Put one row a macro changed back.
 *
 * `runMacro` records exactly the fields it touched (plus the id) as `before`,
 * so this writes those back — and only fields a macro may write on this
 * surface, each re-validated: `before` comes out of a Json column, and an enum
 * value the field no longer accepts is reported on the row, never forced in.
 */
export function macroRestore(target: MacroSurface): (tx: BulkTx, row: BulkUndoRow) => Promise<void> {
  const writable = new Set(writableFieldsFor(target.surface));
  const noteField = noteFieldFor(target.surface);
  const fields = new Map(target.surface.filterFields.map((field) => [field.key, field]));

  return async (tx, row) => {
    const before = row.beforeJson;
    if (!before || typeof before !== "object" || Array.isArray(before)) {
      throw new Error("What this row held before could not be read, so it cannot be put back automatically.");
    }

    const data: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(before as Record<string, unknown>)) {
      if (key === noteField) {
        if (value !== null && typeof value !== "string") {
          throw new Error(`The recorded ${key} is not text, so it cannot be put back automatically.`);
        }
        data[key] = value;
        continue;
      }
      // `id` and anything else a macro cannot write stays as it is.
      if (!writable.has(key)) continue;
      const field = fields.get(key);
      const label = field?.label ?? key;
      if (field?.type === "enum") {
        if (typeof value !== "string" || !(field.options ?? []).some((option) => option.value === value)) {
          throw new Error(
            `The recorded ${label} "${String(value)}" is not a value this field accepts any more, so it cannot be put back automatically.`,
          );
        }
      } else if (field?.type === "boolean") {
        if (typeof value !== "boolean") {
          throw new Error(`The recorded ${label} is not true or false, so it cannot be put back automatically.`);
        }
      } else if (value !== null && typeof value !== "string") {
        throw new Error(`The recorded ${label} is not text, so it cannot be put back automatically.`);
      }
      data[key] = value;
    }

    if (Object.keys(data).length === 0) {
      throw new Error("Nothing this macro recorded for the row can be put back.");
    }
    await (tx as unknown as Record<string, Updater>)[target.model]!.update({ where: { id: row.entityId }, data });
  };
}
