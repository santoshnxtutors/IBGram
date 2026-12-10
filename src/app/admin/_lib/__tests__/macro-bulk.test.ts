import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Macros from the bulk bar (gap 16): "select all matching" resolves through
 * the ledger's own resolver, the run is runMacro's, and a macro run can be
 * undone — field by field, re-validated, never from the request.
 */

const state = vi.hoisted(() => ({
  signedIn: true,
  capabilityOk: true,
  /** Held on top of the macro's own capability, e.g. money.rates. */
  extraCapabilities: [] as string[],
  scopes: [] as unknown[],
  macro: null as null | Record<string, unknown>,
  operation: null as null | { action: string; surface: string },
  idsMatching: { ids: [] as string[], truncated: false },
  count: 0,
  territoryIds: [] as string[],
  calls: [] as Array<{ fn: string; args: unknown }>,
  runMacroResult: null as null | Record<string, unknown>,
  undoArgs: null as null | { restore: unknown },
}));

class AccessDeniedError extends Error {
  constructor(
    readonly capability: string,
    readonly reason: string,
  ) {
    super(`Access denied: ${capability} (${reason})`);
  }
}

vi.mock("../access", () => ({
  AccessDeniedError,
  isMissingTableError: () => false,
  getStaffContext: async () => (state.signedIn ? { staffId: "staff-1" } : null),
  requireConfirmed: async (capability: string, reason: string) => {
    state.calls.push({ fn: "requireConfirmed", args: { capability, reason } });
    if (!state.capabilityOk) throw new AccessDeniedError(capability, "missing-capability");
    if (reason.trim().length < 8) throw new AccessDeniedError(capability, "no-reason");
    return { staffId: "staff-1", capabilities: new Set([capability, ...state.extraCapabilities]), scopes: state.scopes };
  },
}));

vi.mock("../surface-query", () => ({
  countMatching: async (surface: string, filters: string | null) => {
    state.calls.push({ fn: "countMatching", args: { surface, filters } });
    return state.count;
  },
  idsMatching: async (surface: string, filters: string | null, options: unknown) => {
    state.calls.push({ fn: "idsMatching", args: { surface, filters, options } });
    return state.idsMatching;
  },
}));

vi.mock("../scope", () => ({
  scopeWhere: (ctx: { scopes: unknown[] }) => (ctx.scopes.length > 0 ? { city: "pune" } : null),
  withScope: (where: object, scope: object | null) => (scope ? { AND: [where, scope] } : where),
}));

vi.mock("../macros", () => ({
  MACRO_SURFACES: {
    leads: { model: "contactLead", capability: "leads.manage" },
    tutors: { model: "tutor", capability: "tutors.edit" },
  },
  runMacro: async (input: unknown) => {
    state.calls.push({ fn: "runMacro", args: input });
    return state.runMacroResult;
  },
}));

vi.mock("../bulk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../bulk")>();
  return {
    ...actual,
    undoBulk: async (input: { restore: unknown; operationId: string }) => {
      state.undoArgs = input;
      return { operationId: input.operationId, restored: 2, failed: 0, complete: true, rows: [] };
    },
  };
});

vi.mock("@/lib/db", () => ({
  prisma: {
    macro: { findUnique: async () => state.macro },
    bulkOperation: { findUnique: async () => state.operation },
    bulkOperationRow: {
      findMany: async () => [{ entityId: "lead-9", error: "This record no longer exists." }],
      count: async () => 1,
    },
    contactLead: {
      findMany: async (args: unknown) => {
        state.calls.push({ fn: "contactLead.findMany", args });
        return state.territoryIds.map((id) => ({ id }));
      },
    },
  },
}));

const { macroRestore, macroSurfaceFor, macroTargets } = await import("../macro-bulk");
const { previewMacroBulkAction, runMacroBulkAction, undoMacroBulkAction } = await import("../macro-bulk-actions");
const { MACRO_RUN_PREFIX } = await import("../macro-schema");

const LEAD_MACRO = {
  id: "macro-1",
  name: "Close as spam",
  surface: "leads",
  enabled: true,
  actions: [
    { type: "setField", field: "status", value: "spam" },
    { type: "addNote", text: "Closed as spam" },
  ],
};
const REASON = "Clearing the spam wave from Monday";

beforeEach(() => {
  state.signedIn = true;
  state.capabilityOk = true;
  state.extraCapabilities = [];
  state.scopes = [];
  state.macro = { ...LEAD_MACRO };
  state.operation = null;
  state.idsMatching = { ids: [], truncated: false };
  state.count = 0;
  state.territoryIds = [];
  state.calls = [];
  state.runMacroResult = null;
  state.undoArgs = null;
});

describe("macroTargets", () => {
  const actor = (scopes: unknown[] = []) => ({ staffId: "staff-1", scopes }) as never;

  it("resolves every matching row through the ledger's resolver, minus the excluded", async () => {
    state.idsMatching = { ids: ["lead-1", "lead-2"], truncated: false };
    const targets = await macroTargets({
      target: macroSurfaceFor("leads"),
      selection: { mode: "matching", excluded: ["lead-3"], estimated: 3 },
      filters: "status:is:new",
      actor: actor(),
    });

    expect(targets).toEqual([
      { entityType: "ContactLead", entityId: "lead-1" },
      { entityType: "ContactLead", entityId: "lead-2" },
    ]);
    expect(state.calls).toContainEqual({
      fn: "idsMatching",
      args: { surface: "leads", filters: "status:is:new", options: expect.objectContaining({ excluded: ["lead-3"] }) },
    });
  });

  it("refuses above the cap instead of quietly running on the first 10,000", async () => {
    state.idsMatching = { ids: ["lead-1"], truncated: true };
    await expect(
      macroTargets({
        target: macroSurfaceFor("leads"),
        selection: { mode: "matching", excluded: [], estimated: 20_000 },
        filters: null,
        actor: actor(),
      }),
    ).rejects.toThrow(/More than 10,000 rows match/);
  });

  it("reads ticked ids back through a scoped actor's territory", async () => {
    state.territoryIds = ["lead-1"];
    const targets = await macroTargets({
      target: macroSurfaceFor("leads"),
      selection: { mode: "ids", ids: ["lead-1", "lead-elsewhere"] },
      filters: null,
      actor: actor([{ kind: "city", value: "pune" }]),
    });
    expect(targets.map((row) => row.entityId)).toEqual(["lead-1"]);
  });

  it("only runs on surfaces macros.ts pairs with a model and capability", () => {
    expect(() => macroSurfaceFor("students")).toThrow(/not available/);
  });
});

describe("macroRestore", () => {
  const restoreWith = async (beforeJson: unknown) => {
    const update = vi.fn(async () => ({}));
    await macroRestore(macroSurfaceFor("leads"))({ contactLead: { update } } as never, {
      id: "row-1",
      entityType: "ContactLead",
      entityId: "lead-1",
      beforeJson,
      afterJson: null,
    });
    return update;
  };

  it("writes back exactly the fields the macro recorded", async () => {
    const update = await restoreWith({ id: "lead-1", status: "new", adminNotes: null });
    expect(update).toHaveBeenCalledWith({ where: { id: "lead-1" }, data: { status: "new", adminNotes: null } });
  });

  it("refuses an enum value the field no longer accepts", async () => {
    await expect(restoreWith({ id: "lead-1", status: "archived-forever" })).rejects.toThrow(
      /is not a value this field accepts/,
    );
  });

  it("never writes a field a macro cannot write, even if it was recorded", async () => {
    const update = await restoreWith({ id: "lead-1", status: "new", email: "attacker@example.com" });
    expect(update).toHaveBeenCalledWith({ where: { id: "lead-1" }, data: { status: "new" } });
  });

  it("refuses a record with nothing restorable in it", async () => {
    await expect(restoreWith({ id: "lead-1" })).rejects.toThrow(/Nothing this macro recorded/);
    await expect(restoreWith("garbage")).rejects.toThrow(/could not be read/);
  });
});

describe("macro bulk actions", () => {
  it("counts all-matching rows the way the ledger counts them", async () => {
    state.count = 7;
    const result = await previewMacroBulkAction({
      macroId: "macro-1",
      selection: { mode: "matching", excluded: ["lead-1"], estimated: 7 },
      filters: "status:is:new",
      reason: REASON,
    });

    expect(result).toEqual(
      expect.objectContaining({ ok: true, affected: 6, actionLabel: 'Run "Close as spam"', valueLabel: "Close as spam" }),
    );
    expect(state.calls).toContainEqual({ fn: "requireConfirmed", args: { capability: "leads.manage", reason: REASON } });
    expect(state.calls).toContainEqual({ fn: "countMatching", args: { surface: "leads", filters: "status:is:new" } });
  });

  it("refuses without the surface's capability, and before counting anything", async () => {
    state.capabilityOk = false;
    const result = await previewMacroBulkAction({
      macroId: "macro-1",
      selection: { mode: "matching", excluded: [], estimated: 7 },
      reason: REASON,
    });
    expect(result).toEqual({ ok: false, error: "You do not have the capability for this macro." });
    expect(state.calls.some((call) => call.fn === "countMatching")).toBe(false);
  });

  it("refuses a malformed payload in words, before any gate or read", async () => {
    const result = await runMacroBulkAction({
      macroId: "macro-1",
      selection: { mode: "ids", ids: "lead-1" } as unknown as { mode: "ids"; ids: string[] },
      reason: REASON,
    });
    expect(result).toEqual({
      ok: false,
      error: "The selection could not be read. Reload the page and select the rows again.",
    });
    expect(state.calls).toEqual([]);
  });

  it("refuses a switched-off macro in words", async () => {
    state.macro = { ...LEAD_MACRO, enabled: false };
    const result = await previewMacroBulkAction({ macroId: "macro-1", selection: { mode: "ids", ids: ["a"] }, reason: REASON });
    expect(result).toEqual({ ok: false, error: "That macro is switched off." });
  });

  it("runs through runMacro and reports in the bulk bar's shape", async () => {
    state.idsMatching = { ids: ["lead-1", "lead-9"], truncated: false };
    state.runMacroResult = {
      macroName: "Close as spam",
      operationId: "op-1",
      total: 2,
      succeeded: 1,
      failed: 1,
      undoableUntil: new Date("2026-12-15T10:00:00.000Z"),
    };

    const result = await runMacroBulkAction({
      macroId: "macro-1",
      selection: { mode: "matching", excluded: [], estimated: 2 },
      filters: "status:is:new",
      reason: REASON,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.report).toEqual(
      expect.objectContaining({
        operationId: "op-1",
        action: `${MACRO_RUN_PREFIX}Close as spam`,
        succeeded: 1,
        failed: 1,
        undoable: true,
        failures: [{ entityId: "lead-9", error: "This record no longer exists." }],
        moreFailures: 0,
      }),
    );
    const run = state.calls.find((call) => call.fn === "runMacro")?.args as { targets: unknown[]; filters: unknown[] };
    expect(run.targets).toHaveLength(2);
    expect(run.filters).toEqual([{ key: "status", op: "is", value: "new" }]);
  });

  /** A tutor's rate is money.rates: "run on everyone over 500" would reveal who charges that. */
  it("drops a rate filter from the run unless the actor holds money.rates", async () => {
    const runOverRate = async () => {
      state.calls = [];
      await runMacroBulkAction({
        macroId: "macro-1",
        selection: { mode: "matching", excluded: [], estimated: 1 },
        filters: "hourlyRate:gt:500~status:is:active",
        reason: REASON,
      });
      return (state.calls.find((call) => call.fn === "runMacro")?.args as { filters: unknown[] }).filters;
    };
    state.macro = { ...LEAD_MACRO, surface: "tutors", actions: [{ type: "setField", field: "status", value: "paused" }] };
    state.idsMatching = { ids: ["tutor-1"], truncated: false };
    state.runMacroResult = {
      macroName: "Close as spam",
      operationId: "op-2",
      total: 1,
      succeeded: 1,
      failed: 0,
      undoableUntil: new Date("2026-12-15T10:00:00.000Z"),
    };

    expect(await runOverRate()).toEqual([{ key: "status", op: "is", value: "active" }]);
    state.extraCapabilities = ["money.rates"];
    expect(await runOverRate()).toHaveLength(2);
  });

  it("undoes a macro run under the surface's capability, with the macro restore", async () => {
    state.operation = { action: `${MACRO_RUN_PREFIX}Close as spam`, surface: "leads" };
    const result = await undoMacroBulkAction({ operationId: "op-1", reason: REASON });

    expect(result).toEqual(expect.objectContaining({ ok: true, restored: 2, complete: true }));
    expect(state.calls).toContainEqual({ fn: "requireConfirmed", args: { capability: "leads.manage", reason: REASON } });
    expect(typeof state.undoArgs?.restore).toBe("function");
  });

  it("will not undo an operation that is not a macro run", async () => {
    state.operation = { action: "lead.status", surface: "leads" };
    const result = await undoMacroBulkAction({ operationId: "op-2", reason: REASON });
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/not a macro run/) });
    expect(state.undoArgs).toBeNull();
  });

  it("refuses a signed-out caller before reading the operation", async () => {
    state.signedIn = false;
    const result = await undoMacroBulkAction({ operationId: "op-1", reason: REASON });
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/not signed in/) });
  });
});

describe("the recorded action", () => {
  it("is what runMacro writes, so undo and the progress poll can recognise a macro run", () => {
    const source = readFileSync(path.join(process.cwd(), "src", "app", "admin", "_lib", "macros.ts"), "utf8");
    const recorded = source.match(/action: `([^`$]*)\$\{macro\.name\}`/)?.[1];
    expect(recorded).toBe(MACRO_RUN_PREFIX);
  });
});
