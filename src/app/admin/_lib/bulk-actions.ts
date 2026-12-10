"use server";

import { prisma } from "@/lib/db";
import { storedProfileVerdict } from "@/lib/tutor/publish-gate";
import {
  AccessDeniedError,
  can,
  getStaffContext,
  isMissingTableError,
  requireConfirmed,
  type StaffContext,
} from "./access";
import { AuditRequiredError } from "./audit";
import type { Capability } from "./capabilities";
import { type ScopedSurface, scopeWhere, withScope } from "./scope";
import { getSurface } from "./surfaces";
import {
  BulkRefusedError,
  MAX_BULK_ROWS,
  UNDO_WINDOW_DAYS,
  formatWhen,
  previewBulk,
  runBulk,
  undoBulk,
  type BulkTarget,
  type BulkTx,
  type BulkUndoRow,
} from "./bulk";
import {
  heldFields,
  parseFilters,
  toPrismaWhere,
  validateFilters,
  type FilterField,
} from "../_ui/ledger-filters";
import type { Selection } from "../_ui/ledger-state";

/**
 * The server actions behind the bulk bar, and the registry of what a bulk
 * action is allowed to be.
 *
 * The registry is the security boundary. A server action's arguments come from
 * the browser, so if the client named the capability, the model or the column,
 * then "change these 200 rows" would be a request to write any column of any
 * table with whatever capability the caller happened to hold. The client names
 * only an action key and a value; everything else — which model, which column,
 * which values are legal, which capability gates it, and which filters a
 * "select all matching" may compile — is looked up here.
 *
 * It also means undo needs nothing from the client but an operation id: the
 * capability and the column to restore are read back out of the registry via
 * the action recorded on the operation.
 */

type BulkActionDef = {
  label: string;
  /** Ledger surface, for the audit row and the confirmation copy. */
  surface: string;
  /** Audit entity type, e.g. "ContactLead". */
  entityType: string;
  /** Prisma delegate name. Never taken from the request. */
  model: string;
  /** The one column this action writes. Never taken from the request. */
  field: string;
  /** The only values it may write, and the only ones undo will restore. */
  options: ReadonlyArray<{ value: string; label: string }>;
  capability: Capability;
  /**
   * Fallback allow-list, used only for a surface that has no entry in
   * `_lib/surfaces.ts`.
   *
   * The surface registry is the source of truth wherever it has one. Keeping a
   * second copy here had already drifted: this file's lead fields were missing
   * `phone`, which `surfaces.ts` publishes. The table would therefore show N
   * rows for a phone filter while "select all matching" silently dropped the
   * clause and resolved a WIDER set — a bulk edit over rows the operator never
   * saw. `fieldsFor` below prefers the registry so the two cannot disagree.
   */
  filterFields: readonly FilterField[];
  /**
   * The surface's own always-on scope, ANDed in after the URL filter. Without
   * `deletedAt: null` here, "select all matching" on tutors would reach
   * soft-deleted rows the list never showed.
   */
  scopeWhere?: Record<string, unknown>;
  /** Which territory rule narrows it for a scoped staff member (`scope.ts`). */
  territory: ScopedSurface;
};

const LEAD_STATUSES = [
  { value: "new", label: "New" },
  { value: "reviewing", label: "Reviewing" },
  { value: "contacted", label: "Contacted" },
  { value: "closed", label: "Closed" },
  { value: "spam", label: "Spam" },
] as const;

const TUTOR_STATUSES = [
  { value: "draft", label: "Draft" },
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
  { value: "archived", label: "Archived" },
] as const;

const STUDENT_STATUSES = [
  { value: "new", label: "New" },
  { value: "contacted", label: "Contacted" },
  { value: "matched", label: "Matched" },
  { value: "closed", label: "Closed" },
] as const;

const CONTENT_STATUSES = [
  { value: "draft", label: "Draft" },
  { value: "review", label: "In review" },
  { value: "published", label: "Published" },
  { value: "archived", label: "Archived" },
] as const;

/**
 * Filter fields are declared here rather than imported from the surface pages
 * on purpose. This copy is the allow-list a bulk `where` is compiled against,
 * and it is deliberately narrower than what a surface shows: a field a bulk
 * action has no business selecting on simply is not listed, and a surface
 * widening its own filter row cannot widen what a bulk run can reach.
 */
const LEAD_FILTER_FIELDS: readonly FilterField[] = [
  { key: "status", label: "Status", type: "enum", options: [...LEAD_STATUSES] },
  { key: "inquiryType", label: "Enquiry type", type: "text" },
  { key: "sourcePage", label: "Source page", type: "text" },
  { key: "createdAt", label: "Received", type: "date" },
  { key: "name", label: "Name", type: "text", pii: true },
  { key: "email", label: "Email", type: "text", pii: true },
];

const TUTOR_FILTER_FIELDS: readonly FilterField[] = [
  { key: "status", label: "Status", type: "enum", options: [...TUTOR_STATUSES] },
  { key: "verified", label: "Verified", type: "boolean" },
  { key: "approved", label: "Approved", type: "boolean" },
  { key: "currency", label: "Currency", type: "text" },
  { key: "createdAt", label: "Added", type: "date" },
  { key: "displayName", label: "Name", type: "text", pii: true },
];

const STUDENT_FILTER_FIELDS: readonly FilterField[] = [
  { key: "status", label: "Status", type: "enum", options: [...STUDENT_STATUSES] },
  { key: "curriculum", label: "Curriculum", type: "enum", options: [{ value: "IB", label: "IB" }, { value: "IGCSE", label: "IGCSE" }] },
  { key: "city", label: "City", type: "text" },
  { key: "grade", label: "Grade", type: "text" },
  { key: "createdAt", label: "Signed up", type: "date" },
];

const REVIEW_FILTER_FIELDS: readonly FilterField[] = [
  { key: "status", label: "Status", type: "enum", options: [...CONTENT_STATUSES] },
  { key: "featured", label: "Featured", type: "boolean" },
  { key: "rating", label: "Rating", type: "number" },
  { key: "tutorId", label: "Tutor", type: "relation" },
  { key: "createdAt", label: "Left", type: "date" },
];

const ACTIONS: Record<string, BulkActionDef> = {
  "lead.status": {
    label: "Set lead status",
    surface: "leads",
    entityType: "ContactLead",
    model: "contactLead",
    field: "status",
    options: LEAD_STATUSES,
    capability: "leads.manage",
    filterFields: LEAD_FILTER_FIELDS,
    territory: "leads",
  },
  "tutor.status": {
    label: "Set tutor status",
    surface: "tutors",
    entityType: "Tutor",
    model: "tutor",
    field: "status",
    options: TUTOR_STATUSES,
    capability: "tutors.edit",
    filterFields: TUTOR_FILTER_FIELDS,
    scopeWhere: { deletedAt: null },
    territory: "tutors",
  },
  "student.status": {
    label: "Set student status",
    surface: "students",
    entityType: "StudentProfile",
    model: "studentProfile",
    field: "status",
    options: STUDENT_STATUSES,
    capability: "students.edit",
    filterFields: STUDENT_FILTER_FIELDS,
    territory: "students",
  },
  "review.status": {
    label: "Set review status",
    surface: "reviews",
    entityType: "TutorReview",
    model: "tutorReview",
    field: "status",
    options: CONTENT_STATUSES,
    capability: "reviews.moderate",
    filterFields: REVIEW_FILTER_FIELDS,
    territory: "reviews",
  },
};

/**
 * The filter allow-list a "select all matching" is compiled against.
 *
 * Reads `_lib/surfaces.ts` first so the set of rows a bulk action resolves is
 * the same set the table counted. Falls back to the action's own list only for
 * a surface the registry does not describe (today: reviews).
 *
 * Narrowed to what the actor may filter by: "select all where value > 50,000"
 * would otherwise tell someone without money access which leads are worth
 * that, through the count in the preview.
 */
function fieldsFor(def: BulkActionDef, actor: StaffContext): FilterField[] {
  return heldFields(getSurface(def.surface)?.filterFields ?? def.filterFields, actor.capabilities);
}

/** `Object.hasOwn`, because `ACTIONS["__proto__"]` is truthy on a plain object. */
function defFor(action: unknown): BulkActionDef {
  if (typeof action !== "string" || !Object.hasOwn(ACTIONS, action)) {
    throw new BulkRefusedError("That is not a bulk action this console knows how to run.");
  }
  return ACTIONS[action]!;
}

type ReadDelegate = {
  findMany(args: unknown): Promise<Array<{ id: string }>>;
  count(args: unknown): Promise<number>;
};
type WriteDelegate = {
  findUnique(args: unknown): Promise<Record<string, unknown> | null>;
  update(args: unknown): Promise<Record<string, unknown>>;
};

function readDelegate(model: string): ReadDelegate {
  const delegate = (prisma as unknown as Record<string, ReadDelegate | undefined>)[model];
  if (!delegate) throw new BulkRefusedError(`The ${model} list cannot be bulk-edited on this build.`);
  return delegate;
}

function writeDelegate(tx: BulkTx, model: string): WriteDelegate {
  const delegate = (tx as unknown as Record<string, WriteDelegate | undefined>)[model];
  if (!delegate) throw new BulkRefusedError(`The ${model} list cannot be bulk-edited on this build.`);
  return delegate;
}

/** The surface's always-on conditions plus the actor's territory, on top of `where`. */
function scoped(def: BulkActionDef, where: Record<string, unknown>, actor: StaffContext): Record<string, unknown> {
  const base = !def.scopeWhere
    ? where
    : Object.keys(where).length === 0
      ? { ...def.scopeWhere }
      : { AND: [def.scopeWhere, where] };
  return withScope(base, scopeWhere(actor, def.territory));
}

function whereFor(
  def: BulkActionDef,
  filterText: string | null | undefined,
  actor: StaffContext,
): Record<string, unknown> {
  const fields = fieldsFor(def, actor);
  const clauses = validateFilters(parseFilters(filterText ?? null), fields);
  return scoped(def, toPrismaWhere(clauses, fields), actor);
}

/**
 * Resolve a selection into the rows that will actually change.
 *
 * "All matching" is read back from the database rather than inferred, and is
 * refused outright above the cap instead of being truncated: a run that
 * silently changed the first 10,000 of 40,000 rows would leave nobody able to
 * say which 10,000.
 */
async function targetsFor(
  def: BulkActionDef,
  selection: Selection,
  filterText: string | null | undefined,
  actor: StaffContext,
): Promise<BulkTarget[]> {
  if (!selection || selection.mode === "none") {
    throw new BulkRefusedError("Nothing is selected, so there is nothing to change.");
  }

  if (selection.mode === "ids") {
    const ids = [
      ...new Set((selection.ids ?? []).filter((id) => typeof id === "string" && id.length > 0 && id.length <= 64)),
    ];
    if (ids.length === 0) throw new BulkRefusedError("Nothing is selected, so there is nothing to change.");
    if (ids.length > MAX_BULK_ROWS) {
      throw new BulkRefusedError(
        `${ids.length.toLocaleString("en-IN")} rows is more than one bulk action may change (${MAX_BULK_ROWS.toLocaleString(
          "en-IN",
        )}).`,
      );
    }
    // Ticked ids come from the browser. For a scoped actor they are read back
    // through their territory, so a crafted id outside it is simply not there.
    const territory = scopeWhere(actor, def.territory);
    const allowed = territory
      ? (
          await readDelegate(def.model).findMany({
            where: withScope({ id: { in: ids } }, territory),
            select: { id: true },
          })
        ).map((row) => row.id)
      : ids;
    if (allowed.length === 0) throw new BulkRefusedError("Nothing is selected, so there is nothing to change.");
    return allowed.map((id) => ({ entityType: def.entityType, entityId: id }));
  }

  const excluded = new Set((selection.excluded ?? []).filter(Boolean));
  const found = await readDelegate(def.model).findMany({
    where: whereFor(def, filterText, actor),
    select: { id: true },
    // One over the cap, so "too many" is a refusal rather than a quiet truncation.
    take: MAX_BULK_ROWS + 1,
  });
  if (found.length > MAX_BULK_ROWS) {
    throw new BulkRefusedError(
      `More than ${MAX_BULK_ROWS.toLocaleString("en-IN")} rows match this filter, which is more than one bulk action may change. Narrow the filter and run it in batches.`,
    );
  }

  const targets = found
    .map((row) => row.id)
    .filter((id) => !excluded.has(id))
    .map((id) => ({ entityType: def.entityType, entityId: id }));
  if (targets.length === 0) {
    throw new BulkRefusedError("Nothing matches this filter any more, so there is nothing to change.");
  }
  return targets;
}

function applyFor(def: BulkActionDef, value: string) {
  return async (tx: BulkTx, target: BulkTarget): Promise<{ before: unknown; after: unknown }> => {
    const delegate = writeDelegate(tx, def.model);
    const before = await delegate.findUnique({
      where: { id: target.entityId },
      select: { [def.field]: true },
    });
    if (!before) throw new Error("This record no longer exists.");

    // Going public passes the same completeness bar as every other publish path.
    if (def.model === "tutor" && value === "active" && (before as { status?: unknown }).status !== "active") {
      const verdict = await storedProfileVerdict(tx as unknown as Parameters<typeof storedProfileVerdict>[0], target.entityId);
      if (!verdict?.canPublish) {
        throw new Error(`Not published: ${verdict?.summary ?? "the profile could not be read."}`);
      }
    }

    // Only the one field is read and written, so undo restores exactly what
    // this action changed and nothing edited alongside it in the meantime.
    const after = await delegate.update({
      where: { id: target.entityId },
      data: { [def.field]: value },
      select: { [def.field]: true },
    });
    return { before, after };
  };
}

function restoreFor(def: BulkActionDef) {
  return async (tx: BulkTx, row: BulkUndoRow): Promise<void> => {
    const before = row.beforeJson;
    const previous =
      before && typeof before === "object" && !Array.isArray(before)
        ? (before as Record<string, unknown>)[def.field]
        : undefined;

    // The recorded value is read back out of a Json column and written into an
    // enum column, so it is re-validated against the same allow-list the run
    // used. A row written by an older build with a value this field no longer
    // accepts is reported, never forced in.
    if (typeof previous !== "string" || !def.options.some((option) => option.value === previous)) {
      throw new Error(
        `The recorded ${def.field} "${String(previous)}" is not a value this field accepts any more, so it cannot be put back automatically.`,
      );
    }

    await writeDelegate(tx, def.model).update({
      where: { id: row.entityId },
      data: { [def.field]: previous },
    });
  };
}

/* -------------------------------------------------------------------------- */
/* Results                                                                    */
/* -------------------------------------------------------------------------- */

export type BulkPreviewResult =
  | { ok: true; affected: number; describedFilters: string[]; actionLabel: string; valueLabel: string }
  | { ok: false; error: string };

export type BulkReportForClient = {
  operationId: string;
  surface: string;
  action: string;
  actionLabel: string;
  valueLabel: string;
  totalRows: number;
  succeeded: number;
  failed: number;
  status: "done" | "failed";
  undoable: boolean;
  /** Written here so the bar never has to touch a date on the client. */
  undoNote: string;
  /** Only the rows that failed; the successful ones are identical and numerous. */
  failures: Array<{ entityId: string; error: string }>;
  /** How many failures were trimmed off the list above. */
  moreFailures: number;
};

export type BulkRunResult = { ok: true; report: BulkReportForClient } | { ok: false; error: string };

export type BulkUndoResult =
  | {
      ok: true;
      restored: number;
      failed: number;
      complete: boolean;
      failures: Array<{ entityId: string; error: string }>;
      moreFailures: number;
    }
  | { ok: false; error: string };

/**
 * Turn anything thrown into a sentence, or re-throw.
 *
 * Next's own control-flow throws (`notFound()` from the access gate, a
 * redirect) carry a `NEXT_` digest and must keep propagating — swallowing one
 * would replace the console's deny-by-404 with a generic error box. An
 * unexpected error is logged server-side and reported as a failure rather than
 * thrown at the client, which would surface as an unhandled server-action
 * rejection with no message.
 */
function isNextControlFlow(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_");
}

function failure(error: unknown, what: string): { ok: false; error: string } {
  if (isNextControlFlow(error)) throw error;
  if (error instanceof BulkRefusedError) return { ok: false, error: error.message };
  if (error instanceof AuditRequiredError) return { ok: false, error: error.message };
  if (error instanceof AccessDeniedError) {
    return {
      ok: false,
      error:
        error.reason === "no-reason"
          ? "Write a reason of at least 8 characters — it goes on the audit trail."
          : "You do not have the capability for this action.",
    };
  }
  if (isMissingTableError(error)) {
    return {
      ok: false,
      error: "Bulk actions are not available yet — the Phase 2 tables have not been migrated on this environment.",
    };
  }
  console.error(`[bulk] ${what} failed`, error);
  return { ok: false, error: "Something went wrong running that. Nothing further was changed." };
}

function trimFailures(rows: Array<{ entityId: string; status: string; error?: string }>) {
  const all = rows
    .filter((row) => row.status === "failed")
    .map((row) => ({ entityId: row.entityId, error: row.error ?? "Unknown error." }));
  return { failures: all.slice(0, 50), moreFailures: Math.max(0, all.length - 50) };
}

function labelFor(def: BulkActionDef, value: string): string {
  return def.options.find((option) => option.value === value)?.label ?? value;
}

function requireValue(def: BulkActionDef, value: unknown): string {
  if (typeof value !== "string" || !def.options.some((option) => option.value === value)) {
    throw new BulkRefusedError(`"${String(value)}" is not a value ${def.label.toLowerCase()} can set.`);
  }
  return value;
}

/* -------------------------------------------------------------------------- */
/* Server actions                                                             */
/* -------------------------------------------------------------------------- */

/**
 * How many rows this would change, counted in the database.
 *
 * Reason-gated like the run it precedes: the bar asks for the reason first and
 * uses it for both calls, so confirming is one sentence and two clicks rather
 * than two sentences.
 */
export async function previewBulkAction(input: {
  action: string;
  value: string;
  selection: Selection;
  filters?: string | null;
  reason: string;
}): Promise<BulkPreviewResult> {
  try {
    // Gated before the value is validated and before anything is counted: the
    // refusal must not depend on, or reveal, what was asked for.
    const def = defFor(input.action);
    const actor = await requireConfirmed(def.capability, input.reason ?? "");
    const value = requireValue(def, input.value);

    const fields = fieldsFor(def, actor);
    const clauses = validateFilters(parseFilters(input.filters ?? null), fields);
    const preview = await previewBulk({
      surface: def.surface,
      selection: input.selection,
      filters: clauses,
      fields,
      countMatching: (where) => readDelegate(def.model).count({ where: scoped(def, where, actor) }),
    });

    return {
      ok: true,
      affected: preview.affected,
      describedFilters: preview.describedFilters,
      actionLabel: def.label,
      valueLabel: labelFor(def, value),
    };
  } catch (error) {
    return failure(error, "preview");
  }
}

/** Run it. One BulkOperation, one row per target, reversible for seven days. */
export async function runBulkAction(input: {
  action: string;
  value: string;
  selection: Selection;
  filters?: string | null;
  reason: string;
}): Promise<BulkRunResult> {
  try {
    const def = defFor(input.action);
    const reason = (input.reason ?? "").trim();
    // Gated before `targetsFor` runs a filtered query. runBulk gates again —
    // the context is request-cached, so the second check is free — but this one
    // is what stops an unprivileged caller probing the table through the
    // "more than 10,000 rows match" refusal.
    const actor = await requireConfirmed(def.capability, reason);
    const value = requireValue(def, input.value);

    const targets = await targetsFor(def, input.selection, input.filters, actor);
    const report = await runBulk({
      surface: def.surface,
      action: input.action,
      reason,
      targets,
      apply: applyFor(def, value),
      capability: def.capability,
      filters: validateFilters(parseFilters(input.filters ?? null), fieldsFor(def, actor)),
    });

    const { failures, moreFailures } = trimFailures(report.rows);
    const undoable = report.succeeded > 0;
    return {
      ok: true,
      report: {
        operationId: report.operationId,
        surface: report.surface,
        action: report.action,
        actionLabel: def.label,
        valueLabel: labelFor(def, value),
        totalRows: report.totalRows,
        succeeded: report.succeeded,
        failed: report.failed,
        status: report.status,
        undoable,
        undoNote: undoable
          ? `You can undo this until ${formatWhen(report.undoableUntil)} (${UNDO_WINDOW_DAYS} days).`
          : "Nothing changed, so there is nothing to undo.",
        failures,
        moreFailures,
      },
    };
  } catch (error) {
    return failure(error, "run");
  }
}

/**
 * Put a bulk action back.
 *
 * Takes nothing but the operation id and a reason: the column to restore and
 * the capability that gates it are read out of the registry via the action
 * recorded on the operation, so a crafted request cannot undo a money change
 * under a capability it happens to hold.
 */
export async function undoBulkAction(input: {
  operationId: string;
  reason: string;
}): Promise<BulkUndoResult> {
  try {
    const operationId = typeof input.operationId === "string" ? input.operationId : "";
    if (!operationId) throw new BulkRefusedError("Which bulk action should be undone?");

    // Which capability gates this undo is only knowable from the operation, so
    // the read has to come first — but it is still a read, so it is behind a
    // signed-in staff member rather than open to anyone with an id to guess.
    if (!(await getStaffContext())) {
      throw new BulkRefusedError("You are not signed in, so this cannot be attributed to anyone.");
    }

    const operation = await prisma.bulkOperation.findUnique({
      where: { id: operationId },
      select: { action: true },
    });
    if (!operation) {
      throw new BulkRefusedError("That bulk action is not in the log any more, so there is nothing to undo.");
    }

    const def = defFor(operation.action);
    await requireConfirmed(def.capability, input.reason ?? "");

    const report = await undoBulk({
      operationId,
      reason: (input.reason ?? "").trim(),
      restore: restoreFor(def),
    });

    const { failures, moreFailures } = trimFailures(report.rows);
    return {
      ok: true,
      restored: report.restored,
      failed: report.failed,
      complete: report.complete,
      failures,
      moreFailures,
    };
  } catch (error) {
    return failure(error, "undo");
  }
}

/**
 * The action menu for a surface: what this person may run, and with what values.
 *
 * Filtered by capability, so the menu does not advertise an action the caller
 * would be refused for — and so a viewer cannot enumerate what the console can
 * do in bulk.
 */
export async function bulkActionsForSurface(
  surface: string,
): Promise<Array<{ action: string; label: string; value: string; valueLabel: string }>> {
  const out: Array<{ action: string; label: string; value: string; valueLabel: string }> = [];
  for (const [action, def] of Object.entries(ACTIONS)) {
    if (def.surface !== surface) continue;
    if (!(await can(def.capability))) continue;
    for (const option of def.options) {
      out.push({ action, label: def.label, value: option.value, valueLabel: option.label });
    }
  }
  return out;
}
