import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Bulk actions and the seven-day undo.
 *
 * The four properties under test are the ones that cannot be seen from the UI
 * and that a careless refactor would quietly break:
 *
 *   1. A 200-row run can be put back *exactly* — every row's recorded
 *      `beforeJson` is the value that ends up on the row, not an approximation
 *      of it and not the batch's most common value.
 *   2. The window is a hard edge. Past `undoableUntil` the undo is refused,
 *      because reversing a week-old change would overwrite everything edited
 *      since.
 *   3. Undoing twice is refused. The second pass would re-apply the same
 *      values over whatever has happened in between.
 *   4. One row failing does not abort the other 199. Each row is its own
 *      transaction; the failure is recorded and the run continues.
 *
 * And the invariant underneath all of them: the per-row record is written
 * inside the same transaction as the change, so a committed change always has
 * the prior state undo needs. The stub tracks transaction depth and the specs
 * assert on it.
 */

/* -------------------------------------------------------------------------- */
/* In-memory database                                                         */
/* -------------------------------------------------------------------------- */

type OperationRow = {
  id: string;
  staffId: string;
  staffLevel: string;
  surface: string;
  action: string;
  reason: string;
  filters: unknown;
  totalRows: number;
  succeeded: number;
  failed: number;
  status: string;
  createdAt: Date;
  undoableUntil: Date;
  undoneAt: Date | null;
  undoneById: string | null;
};

type RecordedRow = {
  id: string;
  operationId: string;
  entityType: string;
  entityId: string;
  beforeJson: unknown;
  afterJson: unknown;
  status: string;
  error: string | null;
  /** Transaction nesting at the moment this row was written. */
  depth: number;
};

const operations: OperationRow[] = [];
const recordedRows: RecordedRow[] = [];
const auditRows: Array<Record<string, unknown> & { depth: number }> = [];
/** The rows the bulk action is editing. The real table, in miniature. */
const entities = new Map<string, { status: string }>();

let txDepth = 0;
let sequence = 0;
const nextId = (prefix: string) => `${prefix}-${(sequence += 1)}`;

function matches(where: Record<string, unknown> | undefined, row: Record<string, unknown>): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

const bulkOperation = {
  create: async ({ data }: { data: Record<string, unknown> }) => {
    const row: OperationRow = {
      id: nextId("op"),
      staffId: String(data.staffId),
      // Carried on the stub row so findUnique can answer the `staff: { level }`
      // include the ownership check needs.
      staffLevel: "lead",
      surface: String(data.surface),
      action: String(data.action),
      reason: String(data.reason),
      filters: data.filters ?? null,
      totalRows: Number(data.totalRows ?? 0),
      succeeded: 0,
      failed: 0,
      status: String(data.status ?? "running"),
      createdAt: (data.createdAt as Date) ?? new Date(),
      undoableUntil: data.undoableUntil as Date,
      undoneAt: null,
      undoneById: null,
    };
    operations.push(row);
    return { ...row, staff: { level: row.staffLevel } };
  },
  findUnique: async ({ where }: { where: { id: string } }) => {
    const row = operations.find((candidate) => candidate.id === where.id);
    return row ? { ...row, staff: { level: row.staffLevel } } : null;
  },
  findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
    const row = operations.find((candidate) => candidate.id === where.id);
    if (!row) throw new Error("No BulkOperation found");
    return { ...row, staff: { level: row.staffLevel } };
  },
  findMany: async ({ where, take }: { where?: Record<string, unknown>; take?: number } = {}) =>
    operations
      .filter((row) => matches(where, row as unknown as Record<string, unknown>))
      .slice()
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, take ?? operations.length)
      .map((row) => ({ ...row })),
  update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
    const row = operations.find((candidate) => candidate.id === where.id);
    if (!row) throw new Error("No BulkOperation found");
    Object.assign(row, data);
    return { ...row };
  },
};

const bulkOperationRow = {
  create: async ({ data }: { data: Record<string, unknown> }) => {
    const row: RecordedRow = {
      id: nextId("row"),
      operationId: String(data.operationId),
      entityType: String(data.entityType),
      entityId: String(data.entityId),
      beforeJson: data.beforeJson ?? null,
      afterJson: data.afterJson ?? null,
      status: String(data.status ?? "ok"),
      error: (data.error as string | undefined) ?? null,
      depth: txDepth,
    };
    recordedRows.push(row);
    return { ...row };
  },
  findMany: async ({ where }: { where?: Record<string, unknown> } = {}) =>
    recordedRows
      .filter((row) => matches(where, row as unknown as Record<string, unknown>))
      .map(({ id, entityType, entityId, beforeJson, afterJson }) => ({
        id,
        entityType,
        entityId,
        beforeJson,
        afterJson,
      })),
  update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
    const row = recordedRows.find((candidate) => candidate.id === where.id);
    if (!row) throw new Error("No BulkOperationRow found");
    Object.assign(row, data);
    return { ...row };
  },
};

vi.mock("@/lib/db", () => {
  const auditLog = {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      auditRows.push({ ...data, depth: txDepth });
      return data;
    },
  };

  const client = {
    // The access gate reads this while resolving the staff context.
    user: {
      findFirst: async () => ({
        id: "user-1",
        username: "asha",
        email: "asha@ibgram.com",
        staffMember: { id: "staff-1", level: "lead", status: "active", grants: [], scopes: [] },
      }),
    },
    bulkOperation,
    bulkOperationRow,
    auditLog,
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
      txDepth += 1;
      try {
        return await fn({ bulkOperation, bulkOperationRow, auditLog });
      } finally {
        txDepth -= 1;
      }
    },
  };

  return { prisma: client, default: client };
});

vi.mock("../admin-auth", () => ({
  getAdminSession: vi.fn(async () => ({
    username: "asha",
    email: "asha@ibgram.com",
    role: "admin",
    permissions: [],
    issuedAt: 1,
    expiresAt: 9_999_999_999_999,
  })),
}));

vi.mock("next/headers", () => ({
  headers: async () => ({ get: () => null }),
  cookies: async () => ({ get: () => undefined, set: () => undefined }),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const { UNDO_WINDOW_DAYS, listOperations, previewBulk, runBulk, undoBulk } = await import("../bulk");
import type { BulkTarget, BulkTx, BulkUndoRow } from "../bulk";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const RUN_REASON = "Closing the September enquiry backlog — ticket 4120.";
const UNDO_REASON = "Wrong filter: it caught October too. Putting them back.";
const START = new Date("2026-11-09T09:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const SEEDED_STATUSES = ["new", "reviewing", "contacted"] as const;

/** 200 leads with three different starting statuses, so a restore cannot pass by luck. */
function seedLeads(count: number): Map<string, string> {
  entities.clear();
  const original = new Map<string, string>();
  for (let index = 0; index < count; index += 1) {
    const id = `lead-${index}`;
    const status = SEEDED_STATUSES[index % SEEDED_STATUSES.length]!;
    entities.set(id, { status });
    original.set(id, status);
  }
  return original;
}

function targetsFrom(ids: Iterable<string>): BulkTarget[] {
  return [...ids].map((entityId) => ({ entityType: "ContactLead", entityId }));
}

/** Sets status to "closed", recording only the field it touched. */
function closeLeads(options: { failOn?: string } = {}) {
  return async (_tx: BulkTx, target: BulkTarget) => {
    if (target.entityId === options.failOn) {
      throw new Error("Row is locked by another process.");
    }
    const row = entities.get(target.entityId);
    if (!row) throw new Error("This record no longer exists.");
    const before = { status: row.status };
    entities.set(target.entityId, { status: "closed" });
    return { before, after: { status: "closed" } };
  };
}

function restoreLeads(options: { failOn?: Set<string> } = {}) {
  return async (_tx: BulkTx, row: BulkUndoRow) => {
    if (options.failOn?.has(row.entityId)) {
      options.failOn.delete(row.entityId);
      throw new Error("Row is locked by another process.");
    }
    const before = row.beforeJson as { status?: unknown } | null;
    if (!before || typeof before.status !== "string") {
      throw new Error("No recorded status to put back.");
    }
    entities.set(row.entityId, { status: before.status });
  };
}

async function runCloseAll(options: { count?: number; failOn?: string; now?: Date } = {}) {
  const original = seedLeads(options.count ?? 200);
  const report = await runBulk({
    surface: "leads",
    action: "lead.status",
    reason: RUN_REASON,
    targets: targetsFrom(original.keys()),
    apply: closeLeads({ failOn: options.failOn }),
    capability: "leads.manage",
    now: options.now ?? START,
  });
  return { original, report };
}

const rowsFor = (operationId: string) => recordedRows.filter((row) => row.operationId === operationId);

beforeEach(() => {
  operations.length = 0;
  recordedRows.length = 0;
  auditRows.length = 0;
  entities.clear();
  txDepth = 0;
  sequence = 0;
});

/* -------------------------------------------------------------------------- */
/* Specs                                                                      */
/* -------------------------------------------------------------------------- */

describe("a 200-row bulk action", () => {
  it("changes every row and records the prior state of each", async () => {
    const { original, report } = await runCloseAll();

    expect(report.totalRows).toBe(200);
    expect(report.succeeded).toBe(200);
    expect(report.failed).toBe(0);
    expect(report.status).toBe("done");

    for (const id of original.keys()) {
      expect(entities.get(id)).toEqual({ status: "closed" });
    }

    const rows = rowsFor(report.operationId);
    expect(rows).toHaveLength(200);
    for (const row of rows) {
      expect(row.status).toBe("ok");
      expect(row.beforeJson).toEqual({ status: original.get(row.entityId) });
      expect(row.afterJson).toEqual({ status: "closed" });
    }
  });

  it("writes each row's record inside the same transaction as its change", async () => {
    // The invariant undo depends on: a committed change whose beforeJson never
    // landed is a change nothing can reverse.
    const { report } = await runCloseAll();
    for (const row of rowsFor(report.operationId)) {
      expect(row.depth, `${row.entityId} was recorded outside a transaction`).toBeGreaterThan(0);
    }
  });

  it("opens the undo window exactly seven days from the operation's own timestamp", async () => {
    const { report } = await runCloseAll();
    const operation = operations.find((row) => row.id === report.operationId)!;

    expect(operation.createdAt.getTime()).toBe(START.getTime());
    expect(report.undoableUntil.getTime() - operation.createdAt.getTime()).toBe(UNDO_WINDOW_DAYS * DAY_MS);
  });

  it("writes one audit row for the operation, carrying the reason", async () => {
    const { report } = await runCloseAll();

    const audit = auditRows.filter((row) => row.action === "bulk.lead.status");
    expect(audit).toHaveLength(1);
    expect(audit[0]!.entityId).toBe(report.operationId);
    expect((audit[0]!.metadata as Record<string, unknown>).reason).toBe(RUN_REASON);
    expect((audit[0]!.metadata as Record<string, unknown>).totalRows).toBe(200);
    // Written in the same transaction as the operation's closing update.
    expect(audit[0]!.depth).toBeGreaterThan(0);
  });

  it("closes the operation with the counts it actually achieved", async () => {
    const { report } = await runCloseAll();
    const operation = operations.find((row) => row.id === report.operationId)!;
    expect(operation.status).toBe("done");
    expect(operation.succeeded).toBe(200);
    expect(operation.failed).toBe(0);
  });
});

describe("undo", () => {
  it("restores every one of the 200 rows exactly as it was", async () => {
    const { original, report } = await runCloseAll();

    const undone = await undoBulk({
      operationId: report.operationId,
      reason: UNDO_REASON,
      restore: restoreLeads(),
      now: new Date(START.getTime() + DAY_MS),
    });

    expect(undone.restored).toBe(200);
    expect(undone.failed).toBe(0);
    expect(undone.complete).toBe(true);

    // The literal requirement: every recorded beforeJson was reapplied.
    const rows = rowsFor(report.operationId);
    expect(rows).toHaveLength(200);
    for (const row of rows) {
      const recorded = (row.beforeJson as { status: string }).status;
      expect(entities.get(row.entityId)!.status, `${row.entityId} was not put back`).toBe(recorded);
      expect(row.status).toBe("restored");
    }

    // And independently: the table is byte-for-byte the three-way mix it started as.
    for (const [id, status] of original) {
      expect(entities.get(id)!.status).toBe(status);
    }
    expect(new Set([...entities.values()].map((row) => row.status))).toEqual(
      new Set(SEEDED_STATUSES),
    );
  });

  it("marks the operation undone, by whom and when", async () => {
    const { report } = await runCloseAll();
    const at = new Date(START.getTime() + DAY_MS);

    await undoBulk({
      operationId: report.operationId,
      reason: UNDO_REASON,
      restore: restoreLeads(),
      now: at,
    });

    const operation = operations.find((row) => row.id === report.operationId)!;
    expect(operation.status).toBe("undone");
    expect(operation.undoneAt).toEqual(at);
    expect(operation.undoneById).toBe("staff-1");

    const audit = auditRows.filter((row) => row.action === "bulk.undo");
    expect(audit).toHaveLength(1);
    expect((audit[0]!.metadata as Record<string, unknown>).reason).toBe(UNDO_REASON);
    expect((audit[0]!.metadata as Record<string, unknown>).restored).toBe(200);
  });

  it("is refused once the seven-day window has closed, and changes nothing", async () => {
    const { report } = await runCloseAll();

    await expect(
      undoBulk({
        operationId: report.operationId,
        reason: UNDO_REASON,
        restore: restoreLeads(),
        // One millisecond past the deadline.
        now: new Date(report.undoableUntil.getTime() + 1),
      }),
    ).rejects.toThrow(/undo window closed/i);

    // Refused means refused: nothing restored, nothing marked.
    for (const row of rowsFor(report.operationId)) {
      expect(row.status).toBe("ok");
      expect(entities.get(row.entityId)!.status).toBe("closed");
    }
    expect(operations.find((row) => row.id === report.operationId)!.status).toBe("done");
    expect(auditRows.filter((row) => row.action === "bulk.undo")).toHaveLength(0);
  });

  it("still allows the undo at the very last instant of the window", async () => {
    // The boundary is `>`, not `>=` — the deadline itself is inside the window.
    const { report } = await runCloseAll({ count: 3 });

    const undone = await undoBulk({
      operationId: report.operationId,
      reason: UNDO_REASON,
      restore: restoreLeads(),
      now: new Date(report.undoableUntil.getTime()),
    });
    expect(undone.restored).toBe(3);
  });

  it("refuses the second undo, naming when the first happened", async () => {
    const { original, report } = await runCloseAll({ count: 25 });
    const at = new Date(START.getTime() + DAY_MS);

    await undoBulk({
      operationId: report.operationId,
      reason: UNDO_REASON,
      restore: restoreLeads(),
      now: at,
    });

    // Someone edits a row after the undo. A second undo would overwrite it.
    entities.set("lead-0", { status: "spam" });

    await expect(
      undoBulk({
        operationId: report.operationId,
        reason: UNDO_REASON,
        restore: restoreLeads(),
        now: new Date(at.getTime() + 60_000),
      }),
    ).rejects.toThrow(/already undone/i);

    expect(entities.get("lead-0")).toEqual({ status: "spam" });
    for (const [id, status] of original) {
      if (id === "lead-0") continue;
      expect(entities.get(id)!.status).toBe(status);
    }
    expect(auditRows.filter((row) => row.action === "bulk.undo")).toHaveLength(1);
  });

  it("refuses an operation that is not in the log", async () => {
    await expect(
      undoBulk({ operationId: "op-nope", reason: UNDO_REASON, restore: restoreLeads(), now: START }),
    ).rejects.toThrow(/not in the log/i);
  });

  it("refuses a reason too short to explain anything", async () => {
    const { report } = await runCloseAll({ count: 2 });
    await expect(
      undoBulk({ operationId: report.operationId, reason: "oops", restore: restoreLeads(), now: START }),
    ).rejects.toThrow(/at least 8 characters/i);
    expect(rowsFor(report.operationId).every((row) => row.status === "ok")).toBe(true);
  });

  it("refuses someone else's operation when the caller does not outrank them", async () => {
    const { report } = await runCloseAll({ count: 5 });
    const operation = operations.find((row) => row.id === report.operationId)!;
    // Run by an owner, and the signed-in caller is a lead.
    operation.staffId = "staff-9";
    operation.staffLevel = "owner";

    await expect(
      undoBulk({
        operationId: report.operationId,
        reason: UNDO_REASON,
        restore: restoreLeads(),
        now: new Date(START.getTime() + DAY_MS),
      }),
    ).rejects.toThrow(/more senior/i);
  });

  it("leaves a partial undo retryable instead of marking it done", async () => {
    const { original, report } = await runCloseAll({ count: 10 });
    const stubborn = new Set(["lead-4"]);

    const first = await undoBulk({
      operationId: report.operationId,
      reason: UNDO_REASON,
      restore: restoreLeads({ failOn: stubborn }),
      now: new Date(START.getTime() + DAY_MS),
    });

    expect(first.restored).toBe(9);
    expect(first.failed).toBe(1);
    expect(first.complete).toBe(false);
    // Not "undone": the row that did not go back is still changed, and marking
    // the operation undone would refuse the retry below.
    expect(operations.find((row) => row.id === report.operationId)!.status).toBe("done");
    expect(entities.get("lead-4")).toEqual({ status: "closed" });

    const second = await undoBulk({
      operationId: report.operationId,
      reason: UNDO_REASON,
      restore: restoreLeads(),
      now: new Date(START.getTime() + 2 * DAY_MS),
    });

    expect(second.restored).toBe(1);
    expect(second.complete).toBe(true);
    for (const [id, status] of original) {
      expect(entities.get(id)!.status).toBe(status);
    }
  });
});

describe("a row that fails mid-batch", () => {
  it("does not abort the other 199, and is reported as failed", async () => {
    const { original, report } = await runCloseAll({ failOn: "lead-100" });

    expect(report.totalRows).toBe(200);
    expect(report.succeeded).toBe(199);
    expect(report.failed).toBe(1);
    expect(report.status).toBe("done");

    const failed = report.rows.filter((row) => row.status === "failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]!.entityId).toBe("lead-100");
    expect(failed[0]!.error).toMatch(/locked by another process/i);

    // The 199 that came after the failure were still processed.
    for (const id of original.keys()) {
      if (id === "lead-100") continue;
      expect(entities.get(id)).toEqual({ status: "closed" });
    }
    expect(entities.get("lead-100")).toEqual({ status: original.get("lead-100") });

    const rows = rowsFor(report.operationId);
    expect(rows).toHaveLength(200);
    const failedRow = rows.find((row) => row.entityId === "lead-100")!;
    expect(failedRow.status).toBe("failed");
    expect(failedRow.error).toMatch(/locked by another process/i);
    // No prior state, because nothing changed — undo must not try to "restore" it.
    expect(failedRow.beforeJson).toBeNull();

    const operation = operations.find((row) => row.id === report.operationId)!;
    expect(operation.succeeded).toBe(199);
    expect(operation.failed).toBe(1);
  });

  it("undoes only the rows that actually changed", async () => {
    const { original, report } = await runCloseAll({ failOn: "lead-100" });

    const undone = await undoBulk({
      operationId: report.operationId,
      reason: UNDO_REASON,
      restore: restoreLeads(),
      now: new Date(START.getTime() + DAY_MS),
    });

    expect(undone.restored).toBe(199);
    expect(undone.failed).toBe(0);
    for (const [id, status] of original) {
      expect(entities.get(id)!.status).toBe(status);
    }
  });

  it("marks the operation failed when no row succeeded", async () => {
    seedLeads(0);
    const report = await runBulk({
      surface: "leads",
      action: "lead.status",
      reason: RUN_REASON,
      targets: targetsFrom(["gone-1", "gone-2"]),
      apply: closeLeads(),
      capability: "leads.manage",
      now: START,
    });

    expect(report.succeeded).toBe(0);
    expect(report.failed).toBe(2);
    expect(report.status).toBe("failed");

    await expect(
      undoBulk({
        operationId: report.operationId,
        reason: UNDO_REASON,
        restore: restoreLeads(),
        now: START,
      }),
    ).rejects.toThrow(/nothing to put back/i);
  });
});

describe("guards on the run itself", () => {
  it("refuses an empty selection rather than creating an empty operation", async () => {
    await expect(
      runBulk({
        surface: "leads",
        action: "lead.status",
        reason: RUN_REASON,
        targets: [],
        apply: closeLeads(),
        capability: "leads.manage",
        now: START,
      }),
    ).rejects.toThrow(/nothing to change/i);
    expect(operations).toHaveLength(0);
  });

  it("refuses a reason too short to explain anything", async () => {
    seedLeads(2);
    await expect(
      runBulk({
        surface: "leads",
        action: "lead.status",
        reason: "fix",
        targets: targetsFrom(entities.keys()),
        apply: closeLeads(),
        capability: "leads.manage",
        now: START,
      }),
    ).rejects.toThrow(/Access denied/i);
    expect(operations).toHaveLength(0);
    expect([...entities.values()].every((row) => row.status !== "closed")).toBe(true);
  });

  it("applies a duplicated row once, so its prior state is the real one", async () => {
    // Applied twice, the second `before` would read "closed" — and undo would
    // then put the row back to the value this action had just written.
    const original = seedLeads(3);
    const duplicated = [...targetsFrom(original.keys()), { entityType: "ContactLead", entityId: "lead-1" }];

    const report = await runBulk({
      surface: "leads",
      action: "lead.status",
      reason: RUN_REASON,
      targets: duplicated,
      apply: closeLeads(),
      capability: "leads.manage",
      now: START,
    });

    expect(report.totalRows).toBe(3);
    expect(rowsFor(report.operationId).filter((row) => row.entityId === "lead-1")).toHaveLength(1);

    await undoBulk({
      operationId: report.operationId,
      reason: UNDO_REASON,
      restore: restoreLeads(),
      now: new Date(START.getTime() + DAY_MS),
    });
    expect(entities.get("lead-1")!.status).toBe(original.get("lead-1"));
  });
});

describe("the preview", () => {
  it("counts hand-picked rows without touching the database", async () => {
    const countMatching = vi.fn(async () => 9_999);
    const preview = await previewBulk({
      surface: "leads",
      selection: { mode: "ids", ids: ["a", "b", "b", ""] },
      filters: [],
      fields: [],
      countMatching,
    });

    expect(preview.affected).toBe(2);
    expect(countMatching).not.toHaveBeenCalled();
  });

  it("counts 'all matching' from the database, minus the excluded rows", async () => {
    const countMatching = vi.fn(async () => 4_812);
    const preview = await previewBulk({
      surface: "leads",
      selection: { mode: "matching", excluded: ["x", "y"], estimated: 50 },
      filters: [{ key: "status", op: "is", value: "new" }],
      fields: [
        {
          key: "status",
          label: "Status",
          type: "enum",
          options: [{ value: "new", label: "New" }],
        },
      ],
      countMatching,
    });

    // Never the 50 rows on screen.
    expect(preview.affected).toBe(4_810);
    expect(countMatching).toHaveBeenCalledWith({ AND: [{ status: "new" }] });
    expect(preview.describedFilters).toEqual(["Status is New"]);
  });

  it("says so in words when 'all matching' carries no filter at all", async () => {
    const preview = await previewBulk({
      surface: "leads",
      selection: { mode: "matching", excluded: [], estimated: 50 },
      filters: [],
      fields: [],
      countMatching: async () => 120_000,
    });

    expect(preview.affected).toBe(120_000);
    expect(preview.describedFilters.join(" ")).toMatch(/no filter is applied/i);
  });
});

describe("the history view", () => {
  it("reports whether each operation can still be undone", async () => {
    const { report } = await runCloseAll({ count: 2 });

    const fresh = await listOperations({ limit: 10, now: new Date(START.getTime() + DAY_MS) });
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.id).toBe(report.operationId);
    expect(fresh[0]!.undoable).toBe(true);
    expect(fresh[0]!.reason).toBe(RUN_REASON);

    const stale = await listOperations({ limit: 10, now: new Date(report.undoableUntil.getTime() + 1) });
    expect(stale[0]!.undoable).toBe(false);

    await undoBulk({
      operationId: report.operationId,
      reason: UNDO_REASON,
      restore: restoreLeads(),
      now: new Date(START.getTime() + DAY_MS),
    });
    const after = await listOperations({ limit: 10, now: new Date(START.getTime() + 2 * DAY_MS) });
    expect(after[0]!.undoable).toBe(false);
  });
});
