import "server-only";

import { prisma } from "@/lib/db";
import { getStaffContext, requireConfirmed } from "./access";
import { mutateAs } from "./audit";
import { outranks, type Capability, type StaffLevelName } from "./capabilities";
import {
  describeFilters,
  toPrismaWhere,
  type FilterClause,
  type FilterField,
} from "../_ui/ledger-filters";
import type { Selection } from "../_ui/ledger-state";

/**
 * Bulk actions, and the seven days in which they can be taken back.
 *
 * Three properties hold this together, and each one exists because the obvious
 * implementation gets it wrong:
 *
 *   1. **The count is checked against the database, not the page.** A toolbar
 *      reading "4,812 selected" above a run that changed the 50 visible rows is
 *      the worst kind of wrong, because it looks like it worked. `previewBulk`
 *      counts through the same filter compiler the run will use.
 *   2. **Every row's prior state is recorded in the same transaction as its
 *      change.** Write the change and then the record and a crash between them
 *      leaves a changed row that undo cannot see. Undo is only honest if the
 *      two commit together.
 *   3. **One row's failure does not roll back the other 199.** Each row gets
 *      its own transaction, failures are recorded and the run continues — a
 *      batch that aborts halfway with no record of where it stopped is harder
 *      to clean up than one that reports 199 done and 1 failed.
 */

/** How long a bulk action can be reversed for. */
export const UNDO_WINDOW_DAYS = 7;
const UNDO_WINDOW_MS = UNDO_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/**
 * The most rows one bulk action may touch.
 *
 * Not a style preference: each row is its own round trip, so an unbounded
 * "select all matching" on a table with half a million rows would hold a
 * request open for hours and exhaust the connection pool the whole app shares.
 * Refusing is recoverable; a wedged pool at 3am is not.
 *
 * The ceiling that remains: rows are processed one at a time and sequentially,
 * so a batch at this cap takes minutes and is held open by one request. If that
 * becomes the complaint, the fix is a queued worker writing the same
 * BulkOperation rows — not a wider cap, and not batching rows into shared
 * transactions, which would give up the per-row isolation undo relies on.
 */
export const MAX_BULK_ROWS = 10_000;

/** Matches `requireConfirmed` in access.ts and `MIN_REASON_LENGTH` in ReasonDialog. */
const MIN_REASON_LENGTH = 8;

/**
 * How often a run writes its running totals to the BulkOperation row, which is
 * what `/admin/api/bulk/progress` reads while the bar shows a progress meter.
 * One extra UPDATE per this many rows: 400 for a run at the cap.
 */
export const PROGRESS_EVERY = 25;

export type BulkTarget = { entityType: string; entityId: string };

/** The transaction handle Prisma hands a callback. Same derivation as audit.ts. */
export type BulkTx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * A refusal with a sentence a person can act on.
 *
 * Separate from AccessDeniedError because these are not access failures — the
 * caller is allowed to be here and is being told why this particular run or
 * undo cannot proceed.
 */
export class BulkRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BulkRefusedError";
  }
}

/** Values a Prisma Json column cannot hold, coerced rather than thrown on. */
function toJsonValue(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    return JSON.parse(
      JSON.stringify(value, (_key, inner) => {
        if (typeof inner === "bigint") return inner.toString();
        if (inner instanceof Date) return inner.toISOString();
        if (typeof inner === "function") return undefined;
        return inner;
      }),
    );
  } catch {
    // A beforeJson that cannot be serialised is worse than useless — undo
    // would read it back and write nonsense — so it is marked, not guessed at.
    return { unserialisable: true };
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "The change failed for an unknown reason.";
}

/** "16 Nov 2026, 6:42 pm" — the house format, IST, no library. */
export function formatWhen(value: Date): string {
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  }).format(value);
}

/* -------------------------------------------------------------------------- */
/* Preview                                                                    */
/* -------------------------------------------------------------------------- */

export type BulkPreview = {
  /** How many rows will actually change. */
  affected: number;
  /** The filter in words, for the confirmation copy. */
  describedFilters: string[];
};

/**
 * How many rows a run would touch, before anything runs.
 *
 * `countMatching` is injected rather than looked up here so this stays free of
 * any per-surface knowledge: the caller owns the model, this owns the rule that
 * the count must come from the database.
 */
export async function previewBulk(input: {
  surface: string;
  selection: Selection;
  filters: readonly FilterClause[];
  fields: readonly FilterField[];
  countMatching: (where: Record<string, unknown>) => Promise<number>;
}): Promise<BulkPreview> {
  if (input.selection.mode === "none") {
    return { affected: 0, describedFilters: [] };
  }

  if (input.selection.mode === "ids") {
    // Hand-picked rows: the filter is not what selected them, so describing it
    // here would misrepresent what is about to change.
    const unique = new Set(input.selection.ids.filter((id) => typeof id === "string" && id.length > 0));
    return { affected: unique.size, describedFilters: [] };
  }

  const described = input.filters.length
    ? describeFilters(input.filters, input.fields)
    : // The footgun worth spelling out: "select all matching" with no filter
      // matches the whole table, and the person clicking it is usually looking
      // at one screenful.
      [`Every row on the ${input.surface} list — no filter is applied.`];

  const total = await input.countMatching(toPrismaWhere(input.filters, input.fields));
  const excluded = new Set(input.selection.excluded.filter(Boolean));
  return { affected: Math.max(0, total - excluded.size), describedFilters: described };
}

/* -------------------------------------------------------------------------- */
/* Run                                                                        */
/* -------------------------------------------------------------------------- */

export type BulkRowResult = {
  entityType: string;
  entityId: string;
  status: "ok" | "failed";
  error?: string;
};

export type BulkRunReport = {
  operationId: string;
  surface: string;
  action: string;
  totalRows: number;
  succeeded: number;
  failed: number;
  /** "done" when at least one row changed, "failed" when none did. */
  status: "done" | "failed";
  undoableUntil: Date;
  rows: BulkRowResult[];
};

/** Two targets naming the same row would record the second `before` post-change. */
function dedupe(targets: readonly BulkTarget[]): BulkTarget[] {
  const seen = new Set<string>();
  const out: BulkTarget[] = [];
  for (const target of targets) {
    if (!target?.entityId || !target.entityType) continue;
    const key = `${target.entityType}:${target.entityId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ entityType: target.entityType, entityId: target.entityId });
  }
  return out;
}

/**
 * Run `apply` against every target, recording each row so the whole thing can
 * be reversed for the next seven days.
 *
 * `apply` returns the fields it touched, before and after. Returning the whole
 * record would be tempting and wrong: undo re-applies `before` verbatim, so a
 * wide snapshot would also revert every unrelated edit made in between.
 */
export async function runBulk(input: {
  surface: string;
  action: string;
  reason: string;
  targets: readonly BulkTarget[];
  apply: (tx: BulkTx, target: BulkTarget) => Promise<{ before: unknown; after: unknown }>;
  capability: Capability;
  /** Recorded on the operation when the rows came from "select all matching". */
  filters?: readonly FilterClause[];
  /** Injected by tests so the seven-day window can be crossed without fake timers. */
  now?: Date;
}): Promise<BulkRunReport> {
  const reason = input.reason?.trim() ?? "";
  // Gated here as well as in the server action: this is the function that does
  // the writing, and a library that trusts its caller to have checked is one
  // refactor away from an ungated bulk edit. getStaffContext is request-cached,
  // so the second check costs nothing.
  const ctx = await requireConfirmed(input.capability, reason);

  const targets = dedupe(input.targets);
  if (targets.length === 0) {
    throw new BulkRefusedError("Nothing is selected, so there is nothing to change.");
  }
  if (targets.length > MAX_BULK_ROWS) {
    throw new BulkRefusedError(
      `${targets.length.toLocaleString("en-IN")} rows is more than one bulk action may change (${MAX_BULK_ROWS.toLocaleString(
        "en-IN",
      )}). Narrow the filter and run it in batches.`,
    );
  }
  if (ctx.staffId.startsWith("env:")) {
    // BulkOperation.staffId is a foreign key to StaffMember; the cutover
    // owner's `env:` id has no row, so the insert would fail with a foreign
    // key violation nobody could interpret.
    throw new BulkRefusedError(
      "Your sign-in has no staff record yet, so a bulk action cannot be attributed to anyone. Ask an owner to add you under Access first.",
    );
  }

  const now = input.now ?? new Date();
  const undoableUntil = new Date(now.getTime() + UNDO_WINDOW_MS);

  const operation = await prisma.bulkOperation.create({
    data: {
      staffId: ctx.staffId,
      surface: input.surface,
      action: input.action,
      reason,
      filters: (input.filters?.length ? toJsonValue(input.filters) : undefined) as never,
      totalRows: targets.length,
      status: "running",
      // Set explicitly rather than left to @default(now()) so that
      // `undoableUntil === createdAt + 7 days` is exact and not off by the
      // round trip.
      createdAt: now,
      undoableUntil,
    },
    select: { id: true, undoableUntil: true },
  });

  const rows: BulkRowResult[] = [];
  let succeededSoFar = 0;
  for (const target of targets) {
    if (rows.length > 0 && rows.length % PROGRESS_EVERY === 0) {
      try {
        // Status stays "running"; only the closing update below finishes it.
        await prisma.bulkOperation.update({
          where: { id: operation.id },
          data: { succeeded: succeededSoFar, failed: rows.length - succeededSoFar },
        });
      } catch (error) {
        // A progress meter that stalls is cosmetic; stopping the batch over it
        // would not be. Every row is still recorded and reported.
        console.error(`[bulk] progress totals not saved for ${operation.id}`, error);
      }
    }
    try {
      await prisma.$transaction(async (tx) => {
        const { before, after } = await input.apply(tx, target);
        // Inside the same transaction as the change, deliberately: a committed
        // change whose beforeJson never landed is a change undo cannot reverse.
        await tx.bulkOperationRow.create({
          data: {
            operationId: operation.id,
            entityType: target.entityType,
            entityId: target.entityId,
            beforeJson: toJsonValue(before) as never,
            afterJson: toJsonValue(after) as never,
            status: "ok",
          },
        });
      });
      rows.push({ ...target, status: "ok" });
      succeededSoFar += 1;
    } catch (error) {
      const message = messageOf(error);
      rows.push({ ...target, status: "failed", error: message });
      try {
        // Outside a transaction: the one that failed has already rolled back.
        await prisma.bulkOperationRow.create({
          data: {
            operationId: operation.id,
            entityType: target.entityType,
            entityId: target.entityId,
            status: "failed",
            error: message.slice(0, 500),
          },
        });
      } catch {
        // The batch must not stop because the note about a failure failed; the
        // returned report still carries it.
      }
    }
  }

  const succeeded = rows.filter((row) => row.status === "ok").length;
  const failed = rows.length - succeeded;
  const status: "done" | "failed" = succeeded === 0 ? "failed" : "done";

  await mutateAs(ctx, {
    action: `bulk.${input.action}`,
    entityType: "BulkOperation",
    entityId: operation.id,
    reason,
    before: { status: "running", succeeded: 0, failed: 0 },
    after: { status, succeeded, failed },
    metadata: {
      surface: input.surface,
      bulkAction: input.action,
      totalRows: targets.length,
      undoableUntil: undoableUntil.toISOString(),
      undoWindowDays: UNDO_WINDOW_DAYS,
      // Enough to see what went wrong without copying a 10,000-row report into
      // the audit trail.
      failures: rows
        .filter((row) => row.status === "failed")
        .slice(0, 20)
        .map((row) => ({ entityId: row.entityId, error: row.error })),
    },
    run: (tx) =>
      tx.bulkOperation.update({
        where: { id: operation.id },
        data: { succeeded, failed, status },
      }),
  });

  return {
    operationId: operation.id,
    surface: input.surface,
    action: input.action,
    totalRows: targets.length,
    succeeded,
    failed,
    status,
    undoableUntil: operation.undoableUntil,
    rows,
  };
}

/* -------------------------------------------------------------------------- */
/* Undo                                                                       */
/* -------------------------------------------------------------------------- */

export type BulkUndoRow = {
  id: string;
  entityType: string;
  entityId: string;
  beforeJson: unknown;
  afterJson: unknown;
};

export type BulkUndoReport = {
  operationId: string;
  restored: number;
  failed: number;
  /** False when some rows could not be put back; the operation stays undoable. */
  complete: boolean;
  rows: BulkRowResult[];
};

/**
 * Put every row a bulk action changed back the way it was.
 *
 * Only rows still marked "ok" are restored, so a partial undo can be retried
 * without re-applying the ones that already went back.
 */
export async function undoBulk(input: {
  operationId: string;
  reason: string;
  restore: (tx: BulkTx, row: BulkUndoRow) => Promise<void>;
  now?: Date;
}): Promise<BulkUndoReport> {
  const reason = input.reason?.trim() ?? "";
  if (reason.length < MIN_REASON_LENGTH) {
    throw new BulkRefusedError(
      `Undoing a bulk action needs a written reason of at least ${MIN_REASON_LENGTH} characters.`,
    );
  }

  const ctx = await getStaffContext();
  if (!ctx) throw new BulkRefusedError("You are not signed in, so this cannot be attributed to anyone.");

  const operation = await prisma.bulkOperation.findUnique({
    where: { id: input.operationId },
    select: {
      id: true,
      staffId: true,
      surface: true,
      action: true,
      status: true,
      succeeded: true,
      undoableUntil: true,
      undoneAt: true,
      staff: { select: { level: true } },
    },
  });

  if (!operation) {
    throw new BulkRefusedError("That bulk action is not in the log any more, so there is nothing to undo.");
  }

  // Each refusal says which rule stopped it — "cannot undo" with no reason is
  // the message that generates the support ticket.
  if (operation.status === "undone") {
    throw new BulkRefusedError(
      operation.undoneAt
        ? `This was already undone on ${formatWhen(operation.undoneAt)}. Undoing it twice would re-apply the same values.`
        : "This has already been undone. Undoing it twice would re-apply the same values.",
    );
  }

  const now = input.now ?? new Date();
  if (now.getTime() > operation.undoableUntil.getTime()) {
    throw new BulkRefusedError(
      `The ${UNDO_WINDOW_DAYS}-day undo window closed on ${formatWhen(operation.undoableUntil)}. ` +
        "Change these rows forward instead — putting them back now would overwrite anything edited since.",
    );
  }

  const mine = operation.staffId === ctx.staffId;
  if (!mine && !outranks(ctx.level, operation.staff.level as StaffLevelName)) {
    throw new BulkRefusedError(
      "Only the person who ran this, or someone more senior than them, can undo it.",
    );
  }

  const pending = await prisma.bulkOperationRow.findMany({
    where: { operationId: operation.id, status: "ok" },
    select: { id: true, entityType: true, entityId: true, beforeJson: true, afterJson: true },
  });

  if (pending.length === 0) {
    throw new BulkRefusedError(
      operation.succeeded === 0
        ? "Nothing in this bulk action succeeded, so there is nothing to put back."
        : "Every row in this bulk action has already been put back.",
    );
  }

  const rows: BulkRowResult[] = [];
  for (const row of pending) {
    try {
      await prisma.$transaction(async (tx) => {
        await input.restore(tx, row);
        // Same transaction as the restore: if this mark fails the restore rolls
        // back too, so the row stays "ok" and a retry picks it up rather than
        // the row being silently skipped forever.
        await tx.bulkOperationRow.update({
          where: { id: row.id },
          data: { status: "restored", error: null },
        });
      });
      rows.push({ entityType: row.entityType, entityId: row.entityId, status: "ok" });
    } catch (error) {
      rows.push({
        entityType: row.entityType,
        entityId: row.entityId,
        status: "failed",
        error: messageOf(error),
      });
    }
  }

  const restored = rows.filter((row) => row.status === "ok").length;
  const failed = rows.length - restored;
  const complete = failed === 0;

  await mutateAs(ctx, {
    action: "bulk.undo",
    entityType: "BulkOperation",
    entityId: operation.id,
    reason,
    before: { status: operation.status },
    after: { status: complete ? "undone" : operation.status, restored, failed },
    metadata: {
      surface: operation.surface,
      bulkAction: operation.action,
      restored,
      failed,
      partial: !complete,
      // Worth knowing on the audit row: a senior reversing someone else's work.
      onBehalfOfStaffId: mine ? null : operation.staffId,
      failures: rows
        .filter((row) => row.status === "failed")
        .slice(0, 20)
        .map((row) => ({ entityId: row.entityId, error: row.error })),
    },
    run: async (tx) => {
      if (!complete) {
        // The operation is deliberately left alone: marking it "undone" with
        // rows still changed would make the retry impossible, and the rows
        // carry the truth either way.
        return tx.bulkOperation.findUniqueOrThrow({
          where: { id: operation.id },
          select: { id: true, status: true },
        });
      }
      return tx.bulkOperation.update({
        where: { id: operation.id },
        data: { status: "undone", undoneAt: now, undoneById: ctx.staffId },
      });
    },
  });

  return { operationId: operation.id, restored, failed, complete, rows };
}

/* -------------------------------------------------------------------------- */
/* History                                                                    */
/* -------------------------------------------------------------------------- */

export type BulkOperationSummary = {
  id: string;
  staffId: string;
  surface: string;
  action: string;
  reason: string;
  totalRows: number;
  succeeded: number;
  failed: number;
  status: string;
  createdAt: Date;
  undoableUntil: Date;
  undoneAt: Date | null;
  /** Whether the Undo button should be offered at all. */
  undoable: boolean;
};

export async function listOperations(
  input: { staffId?: string; limit?: number; now?: Date } = {},
): Promise<BulkOperationSummary[]> {
  const now = input.now ?? new Date();
  // Clamped rather than trusted: this number reaches Prisma's `take`.
  const limit = Math.min(100, Math.max(1, Math.trunc(input.limit ?? 25) || 25));

  const operations = await prisma.bulkOperation.findMany({
    where: input.staffId ? { staffId: input.staffId } : undefined,
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      staffId: true,
      surface: true,
      action: true,
      reason: true,
      totalRows: true,
      succeeded: true,
      failed: true,
      status: true,
      createdAt: true,
      undoableUntil: true,
      undoneAt: true,
    },
  });

  return operations.map((operation) => ({
    ...operation,
    undoable:
      operation.status !== "undone" &&
      operation.succeeded > 0 &&
      operation.undoableUntil.getTime() >= now.getTime(),
  }));
}
