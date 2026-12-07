import "server-only";

import { prisma } from "@/lib/db";
import { getStaffContext, requireConfirmed } from "./access";
import { mutate } from "./audit";
import type { Capability } from "./capabilities";
import {
  MacroError,
  type MacroAction,
  describeMacro,
  macroToData,
  noteFieldFor,
  parseMacroActions,
  safeParseMacroActions,
} from "./macro-schema";
import { type SurfaceDefinition, getSurface } from "./surfaces";
import { type BulkTarget, type BulkTx, runBulk } from "./bulk";

/**
 * Macros — layer 1 of the automation ladder.
 *
 * A macro is a named bundle of field changes an operator fires from the
 * toolbar or the bulk bar. It deliberately runs through `runBulk` rather than
 * writing rows itself, so a macro gets the same preview count, the same
 * required reason, the same per-row result report and the same seven-day undo
 * as a hand-made bulk action. A macro that could not be undone would be the
 * most dangerous button in the console.
 *
 * The richer trigger/condition engine is Phase 6; nothing here fires on its
 * own, which is why it needs no safety rails beyond the bulk runner's.
 */

/**
 * Which surfaces macros run on: the Prisma delegate name and the capability a
 * run needs, in ONE table.
 *
 * An explicit map, because `prisma[surface.entityType]` driven by a value that
 * came from a URL or a database row is how a macro menu becomes a write to an
 * arbitrary table. Keeping the delegate and the capability together means a
 * surface cannot be made runnable without also deciding who may run it.
 */
const MACRO_SURFACES: Record<string, { model: string; capability: Capability }> = {
  leads: { model: "contactLead", capability: "leads.manage" },
  tutors: { model: "tutor", capability: "tutors.edit" },
};

function macroSurface(surface: SurfaceDefinition): { model: string; capability: Capability } {
  if (!Object.hasOwn(MACRO_SURFACES, surface.key)) {
    throw new MacroError(`Macros are not available on ${surface.label}.`);
  }
  return MACRO_SURFACES[surface.key]!;
}

export type MacroSummary = {
  id: string;
  name: string;
  surface: string;
  actions: MacroAction[];
  description: string[];
  usageCount: number;
  lastUsedAt: Date | null;
  enabled: boolean;
  createdById: string;
};

function toSummary(
  row: {
    id: string;
    name: string;
    surface: string;
    actions: unknown;
    usageCount: number;
    lastUsedAt: Date | null;
    enabled: boolean;
    createdById: string;
  },
  surface: SurfaceDefinition,
): MacroSummary {
  // safeParse on read: a macro written before a field stopped being writable
  // should lose that action, not disappear from the menu entirely.
  const actions = safeParseMacroActions(row.actions, surface);
  return {
    id: row.id,
    name: row.name,
    surface: row.surface,
    actions,
    description: describeMacro(actions, surface),
    usageCount: row.usageCount,
    lastUsedAt: row.lastUsedAt,
    enabled: row.enabled,
    createdById: row.createdById,
  };
}

export async function listMacros(surfaceKey: string): Promise<MacroSummary[]> {
  const surface = getSurface(surfaceKey);
  if (!surface) return [];
  const rows = await prisma.macro.findMany({
    where: { surface: surfaceKey, enabled: true },
    orderBy: [{ usageCount: "desc" }, { name: "asc" }],
  });
  // A macro whose every action has gone stale is hidden rather than offered as
  // a button that would do nothing.
  return rows.map((row) => toSummary(row, surface)).filter((macro) => macro.actions.length > 0);
}

export async function createMacro(input: {
  surfaceKey: string;
  name: string;
  actions: unknown;
  reason: string;
}): Promise<MacroSummary> {
  const surface = getSurface(input.surfaceKey);
  if (!surface) throw new MacroError("That surface does not exist.");

  const ctx = await requireConfirmed("macros.manage", input.reason);
  if (ctx.staffId.startsWith("env:")) {
    throw new MacroError(
      "Your sign-in has no staff record yet, so a macro cannot be attributed to anyone. Ask an owner to add you under Access first.",
    );
  }

  const name = input.name.trim();
  if (name.length < 2 || name.length > 60) {
    throw new MacroError("A macro name must be between 2 and 60 characters.");
  }
  const actions = parseMacroActions(input.actions, surface);

  const created = await mutate({
    action: "macro.create",
    entityType: "Macro",
    reason: input.reason,
    after: { name, surface: surface.key, actions },
    run: async (tx) => {
      const clash = await tx.macro.findFirst({
        where: { surface: surface.key, name },
        select: { id: true },
      });
      if (clash) throw new MacroError(`A macro called "${name}" already exists on this surface.`);
      return tx.macro.create({
        data: {
          name,
          surface: surface.key,
          actions: actions as never,
          createdById: ctx.staffId,
        },
      });
    },
  });

  return toSummary(created, surface);
}

export async function setMacroEnabled(input: {
  id: string;
  enabled: boolean;
  reason: string;
}): Promise<void> {
  await requireConfirmed("macros.manage", input.reason);
  await mutate({
    action: input.enabled ? "macro.enable" : "macro.disable",
    entityType: "Macro",
    entityId: input.id,
    reason: input.reason,
    after: { enabled: input.enabled },
    run: (tx) => tx.macro.update({ where: { id: input.id }, data: { enabled: input.enabled } }),
  });
}

export async function deleteMacro(input: { id: string; reason: string }): Promise<void> {
  await requireConfirmed("macros.manage", input.reason);
  const existing = await prisma.macro.findUnique({
    where: { id: input.id },
    select: { name: true, surface: true, actions: true },
  });
  if (!existing) throw new MacroError("That macro no longer exists.");

  await mutate({
    action: "macro.delete",
    entityType: "Macro",
    entityId: input.id,
    reason: input.reason,
    before: existing,
    run: (tx) => tx.macro.delete({ where: { id: input.id } }),
  });
}

export type MacroRunResult = {
  macroName: string;
  operationId: string;
  total: number;
  succeeded: number;
  failed: number;
  undoableUntil: Date;
};

/**
 * Fire a macro at a set of rows.
 *
 * The note action reads the row's current note INSIDE the per-row transaction
 * so two operators running the same macro at once append rather than
 * overwrite each other — read-modify-write outside the transaction is the
 * classic way to lose one of them.
 */
export async function runMacro(input: {
  macroId: string;
  targets: readonly BulkTarget[];
  reason: string;
  filters?: Parameters<typeof runBulk>[0]["filters"];
  now?: Date;
}): Promise<MacroRunResult> {
  const macro = await prisma.macro.findUnique({ where: { id: input.macroId } });
  if (!macro) throw new MacroError("That macro no longer exists.");
  if (!macro.enabled) throw new MacroError("That macro is switched off.");

  const surface = getSurface(macro.surface);
  if (!surface) throw new MacroError("That macro's surface no longer exists.");

  const actions = safeParseMacroActions(macro.actions, surface);
  if (actions.length === 0) {
    throw new MacroError(
      "Every action in this macro refers to a field that can no longer be set. Edit the macro before running it.",
    );
  }

  const { model: modelKey, capability } = macroSurface(surface);
  const noteField = noteFieldFor(surface);
  const ctx = await getStaffContext();
  const stamp = `[${formatStamp(input.now ?? new Date())} ${ctx?.username ?? "admin"}]`;
  const touched = Array.from(
    new Set(actions.flatMap((action) => (action.type === "setField" ? [action.field] : []))),
  );

  const report = await runBulk({
    surface: surface.key,
    action: `macro.run:${macro.name}`,
    reason: input.reason,
    capability,
    targets: input.targets,
    filters: input.filters,
    now: input.now,
    apply: async (tx: BulkTx, target) => {
      const select: Record<string, boolean> = { id: true };
      for (const field of touched) select[field] = true;
      if (noteField) select[noteField] = true;

      const client = tx as unknown as Record<
        string,
        {
          findUnique: (args: unknown) => Promise<unknown>;
          update: (args: unknown) => Promise<unknown>;
        }
      >;
      const model = client[modelKey]!;
      const before = (await model.findUnique({
        where: { id: target.entityId },
        select,
      })) as Record<string, unknown> | null;
      if (!before) throw new MacroError("That row no longer exists.");

      const data = macroToData(
        actions,
        surface,
        noteField ? ((before[noteField] as string | null) ?? null) : null,
        stamp,
      );
      const after = await model.update({ where: { id: target.entityId }, data: data as never });
      return { before, after };
    },
  });

  // Usage is cosmetic ordering in the menu; never fail a completed run for it.
  await prisma.macro
    .update({
      where: { id: macro.id },
      data: { usageCount: { increment: 1 }, lastUsedAt: new Date() },
    })
    .catch(() => undefined);

  return {
    macroName: macro.name,
    operationId: report.operationId,
    total: report.totalRows,
    succeeded: report.succeeded,
    failed: report.failed,
    undoableUntil: report.undoableUntil,
  };
}

/** `9 Nov` — short, unambiguous, and stable regardless of server locale. */
function formatStamp(when: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "Asia/Kolkata",
  }).format(when);
}
