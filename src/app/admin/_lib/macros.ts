import "server-only";

import { automationBody, automationTemplateOptions } from "@/lib/automation/actions";
import { prisma } from "@/lib/db";
import { sendGuardedEmail } from "@/lib/notifications/send";
import { getStaffContext, requireConfirmed, type StaffContext } from "./access";
import { mutate } from "./audit";
import type { Capability } from "./capabilities";
import {
  MacroError,
  type MacroAction,
  describeMacro,
  emailFieldFor,
  macroToData,
  noteFieldFor,
  parseMacroActions,
  parseMacroScope,
  safeParseMacroActions,
} from "./macro-schema";
import { type ScopeRow, type ScopedSurface, scopeWhere, withScope } from "./scope";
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
export const MACRO_SURFACES: Record<string, { model: string; capability: Capability; territory: ScopedSurface }> = {
  leads: { model: "contactLead", capability: "leads.manage", territory: "leads" },
  tutors: { model: "tutor", capability: "tutors.edit", territory: "tutors" },
};

/** The record's own name, for the greeting of a macro's email. */
const NAME_FIELD: Record<string, string> = { leads: "name", tutors: "displayName" };

/**
 * Rows one emailing run may cover. Each email is sent inside the request, one
 * by one through the volume guard; a run past this is a campaign, and belongs
 * on the campaigns page where it is paced and sent once per address.
 */
export const MAX_EMAIL_ROWS = 50;

function macroSurface(surface: SurfaceDefinition): { model: string; capability: Capability; territory: ScopedSurface } {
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
  /** Optional territory limit; both or neither (`parseMacroScope`). */
  scopeKind?: unknown;
  scopeRef?: unknown;
}): Promise<MacroSummary> {
  const surface = getSurface(input.surfaceKey);
  if (!surface) throw new MacroError("That surface does not exist.");
  // A macro on a surface nothing can run it on would sit in the list for ever.
  macroSurface(surface);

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
  const scope = parseMacroScope(surface, input.scopeKind, input.scopeRef);
  await assertTemplatesExist(actions);

  const created = await mutate({
    action: "macro.create",
    entityType: "Macro",
    reason: input.reason,
    after: { name, surface: surface.key, actions, scope },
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
          ...(scope ?? {}),
          createdById: ctx.staffId,
        },
      });
    },
  });

  return toSummary(created, surface);
}

/** Every email action names a body that exists: a coded one, or an enabled template row. */
async function assertTemplatesExist(actions: readonly MacroAction[]): Promise<void> {
  const coded = new Set(automationTemplateOptions().map((option) => option.key));
  for (const action of actions) {
    if (action.type !== "email" || coded.has(action.templateKey)) continue;
    const row = await prisma.emailTemplate.findFirst({
      where: { key: action.templateKey, enabled: true },
      select: { id: true },
    });
    if (!row) throw new MacroError(`There is no enabled email template "${action.templateKey}".`);
  }
}

type IdReader = { findMany(args: unknown): Promise<Array<{ id: string }>> };

/**
 * The targets inside one territory clause, or null when the clause is no limit.
 *
 * Asked of the database with the same `scopeWhere` the lists use, so a row a
 * scoped operator cannot see in the ledger cannot be changed by posting its id
 * to the toolbar instead.
 */
async function idsWithin(
  modelKey: string,
  territory: ScopedSurface,
  scopes: readonly ScopeRow[],
  targets: readonly BulkTarget[],
): Promise<Set<string> | null> {
  const clause = scopeWhere({ scopes }, territory);
  if (!clause) return null;
  const rows = await (prisma as unknown as Record<string, IdReader>)[modelKey]!.findMany({
    where: withScope({ id: { in: targets.map((target) => target.entityId) } }, clause),
    select: { id: true },
  });
  return new Set(rows.map((row) => row.id));
}

/**
 * The contact-form ids whose demand-desk lead the runner can see (territory
 * and own/team reach), or null when nothing narrows it.
 */
async function demandLeadsWithin(ctx: StaffContext, targets: readonly BulkTarget[]): Promise<Set<string> | null> {
  const clause = scopeWhere(ctx, "demand");
  if (!clause) return null;
  const rows = await prisma.lead.findMany({
    where: withScope({ sourceType: "ContactLead", sourceId: { in: targets.map((target) => target.entityId) } }, clause),
    select: { sourceId: true },
  });
  return new Set(rows.map((row) => row.sourceId));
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
  /** Emails the macro's email actions sent, and ones it could not (no address, refused). */
  emailed: number;
  notEmailed: number;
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

  const { model: modelKey, capability, territory } = macroSurface(surface);
  const noteField = noteFieldFor(surface);
  const ctx = await getStaffContext();
  if (!ctx) throw new MacroError("You are not signed in, so this cannot be attributed to anyone.");
  const stamp = `[${formatStamp(input.now ?? new Date())} ${ctx.username}]`;
  const now = input.now ?? new Date();
  const touched = Array.from(
    new Set(actions.flatMap((action) => (action.type === "setField" ? [action.field] : []))),
  );

  const emails = actions.flatMap((action) => (action.type === "email" ? [action] : []));
  const emailField = emails.length > 0 ? emailFieldFor(surface) : null;
  const nameField = NAME_FIELD[surface.key] ?? null;
  if (emails.length > 0 && input.targets.length > MAX_EMAIL_ROWS) {
    throw new MacroError(
      `A macro that sends email runs on at most ${MAX_EMAIL_ROWS} rows at a time. Narrow the selection, or send it as a campaign.`,
    );
  }
  // A job and an ownership need a real staff row to point at.
  const runner = ctx.staffId.startsWith("env:") ? null : ctx.staffId;
  if (!runner && actions.some((action) => action.type === "createJob" || action.type === "assignToMe")) {
    throw new MacroError(
      "Your sign-in has no staff record yet, so a job or an ownership cannot be put in your name. Ask an owner to add you under Access first.",
    );
  }

  // Two limits, each asked of the database: the runner's own territory, and
  // the macro's (`Macro.scopeKind` / `scopeRef`). A row outside either is
  // reported as a failed row with the reason, never changed.
  const yours = await idsWithin(modelKey, territory, ctx.scopes, input.targets);
  const macroScope = macro.scopeKind && macro.scopeRef ? `${macro.scopeKind}: ${macro.scopeRef}` : null;
  const limited = macroScope
    ? await idsWithin(modelKey, territory, [{ kind: macro.scopeKind!, refId: macro.scopeRef! }], input.targets)
    : null;
  // Taking the lead or tying a job to it touches the demand desk's own row,
  // so that row must be inside the runner's territory and reach as well.
  const touchesLead =
    surface.key === "leads" && actions.some((action) => action.type === "createJob" || action.type === "assignToMe");
  const leadsInReach = touchesLead ? await demandLeadsWithin(ctx, input.targets) : null;

  /** Filled in by `apply`; read only for rows whose change committed. */
  const recipients = new Map<string, { email: string; name: string }>();

  const report = await runBulk({
    surface: surface.key,
    action: `macro.run:${macro.name}`,
    reason: input.reason,
    capability,
    targets: input.targets,
    filters: input.filters,
    now: input.now,
    apply: async (tx: BulkTx, target) => {
      if (yours && !yours.has(target.entityId)) {
        throw new MacroError("Outside your territory, so it was not changed.");
      }
      if (limited && !limited.has(target.entityId)) {
        throw new MacroError(`Outside this macro's limit (${macroScope}), so it was not changed.`);
      }

      const select: Record<string, boolean> = { id: true };
      for (const field of touched) select[field] = true;
      if (noteField) select[noteField] = true;
      if (emailField) select[emailField] = true;
      if (emailField && nameField) select[nameField] = true;

      const client = tx as unknown as Record<
        string,
        {
          findUnique: (args: unknown) => Promise<unknown>;
          update: (args: unknown) => Promise<unknown>;
        }
      >;
      const model = client[modelKey]!;
      const read = (await model.findUnique({
        where: { id: target.entityId },
        select,
      })) as Record<string, unknown> | null;
      if (!read) throw new MacroError("That row no longer exists.");

      // The address and name ride along with the read but are not part of
      // `before`: undo writes `before` back, and they were never changed.
      const before = { ...read };
      if (emailField) {
        delete before[emailField];
        if (nameField) delete before[nameField];
        const email = typeof read[emailField] === "string" ? (read[emailField] as string).trim() : "";
        const name = nameField && typeof read[nameField] === "string" ? (read[nameField] as string) : "";
        if (email) recipients.set(target.entityId, { email, name });
      }

      const data = macroToData(
        actions,
        surface,
        noteField ? ((before[noteField] as string | null) ?? null) : null,
        stamp,
      );
      const after =
        Object.keys(data).length > 0
          ? ((await model.update({ where: { id: target.entityId }, data: data as never })) as Record<string, unknown>)
          : { ...before };

      // Jobs and ownership go in the same transaction as the row's change, so
      // a row that fails leaves neither behind. Undo puts fields back; it does
      // not delete a job or hand a lead back, and the row's record says so.
      const effects: Record<string, unknown> = {};
      const lead = touchesLead
        ? await tx.lead.findUnique({
            where: { sourceType_sourceId: { sourceType: "ContactLead", sourceId: target.entityId } },
            select: { id: true, ownerId: true },
          })
        : null;
      // Thrown inside the row's transaction, so its field changes roll back too.
      if (lead && leadsInReach && !leadsInReach.has(target.entityId)) {
        throw new MacroError("Its lead on the demand desk is outside your reach, so it was not changed.");
      }

      for (const action of actions) {
        if (action.type === "assignToMe") {
          if (!lead) throw new MacroError("This enquiry is not on the demand desk yet, so there is no lead to take.");
          if (lead.ownerId !== runner) await tx.lead.update({ where: { id: lead.id }, data: { ownerId: runner } });
          effects.assigned = { leadId: lead.id, from: lead.ownerId, to: runner };
        }
        if (action.type === "createJob") {
          const job = await tx.workItem.create({
            data: {
              type: action.jobType,
              title: action.title,
              subjectType: surface.entityType,
              subjectId: target.entityId,
              leadId: lead?.id ?? null,
              assigneeId: runner,
              dueAt: action.dueInMinutes ? new Date(now.getTime() + action.dueInMinutes * 60_000) : null,
            },
            select: { id: true },
          });
          effects.jobs = [...((effects.jobs as string[] | undefined) ?? []), job.id];
        }
      }

      return { before, after: Object.keys(effects).length > 0 ? { ...after, macroEffects: effects } : after };
    },
  });

  // After the run, and only for rows whose change committed: an email cannot
  // be rolled back with a transaction, so it is never sent from inside one.
  let emailed = 0;
  let notEmailed = 0;
  for (const row of emails.length > 0 ? report.rows : []) {
    if (row.status !== "ok") continue;
    const recipient = recipients.get(row.entityId);
    for (const action of emails) {
      if (!recipient) {
        notEmailed += 1;
        continue;
      }
      try {
        const body = await automationBody(action.templateKey, recipient.name, recipient.email);
        const sent = body
          ? await sendGuardedEmail({
              eventType: "automation.email",
              templateKey: action.templateKey,
              to: recipient.email,
              subject: body.subject,
              html: body.html,
              text: body.text,
            })
          : null;
        if (sent?.ok) emailed += 1;
        else notEmailed += 1;
      } catch (caught) {
        notEmailed += 1;
        console.error(`[macros] "${macro.name}" could not email ${row.entityId}:`, caught);
      }
    }
  }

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
    emailed,
    notEmailed,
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
