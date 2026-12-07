import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The logs console, where it can go wrong without anybody noticing.
 *
 * Five properties, none of them visible from the UI:
 *
 *   1. **One door.** `logs.view` is what makes these rows exist. Holding
 *      `data.export` without it must not be a side entrance, and the refusal
 *      says "Not found." rather than confirming the surface is there.
 *   2. **The approval threshold is a boundary, not a vibe.** 500 rows leave on
 *      the spot; 501 raises a request somebody else decides, and nothing is
 *      built until they do.
 *   3. **An approval is spent once.** The claim is a compare-and-swap, so two
 *      tabs cannot both download it, and a lapsed one is dead and recorded.
 *   4. **A capped list knows it is capped**, and an address never reaches a
 *      cell on a surface `logs.view` alone can open.
 *   5. **A missing table is a sentence, not a 500** — matched by error code.
 */

vi.mock("../admin-auth", () => {
  const session = () => ({
    username: "asha",
    email: "asha@ibgram.com",
    role: "owner",
    permissions: [],
    issuedAt: 1,
    expiresAt: 9_999_999_999_999,
  });
  return {
    getAdminSession: vi.fn(async () => session()),
    requireAdminRequest: vi.fn(() => session()),
  };
});

type Rec = Record<string, unknown>;

vi.mock("@/lib/db", () => {
  /** Nothing here reads `db` or `who` at factory time — only inside the call bodies. */
  const guard = () => {
    if (db.fail) throw db.fail;
  };

  const logDelegate = (rows: () => Rec[], total: () => number) => ({
    findMany: vi.fn(async (args: { take?: number } = {}) => {
      guard();
      return rows().slice(0, args.take ?? 200);
    }),
    count: vi.fn(async () => {
      guard();
      return total();
    }),
    groupBy: vi.fn(async () => {
      guard();
      return [];
    }),
  });

  const claim = async (args: { where: Rec; data: Rec }) => {
    const row = db.request;
    if (!row) return { count: 0 };
    if (args.where.id !== row.id) return { count: 0 };
    // The conditional status guard is what makes a double fulfil impossible.
    if (args.where.status && row.status !== args.where.status) return { count: 0 };
    Object.assign(row, args.data);
    return { count: 1 };
  };

  const transactionClient = () => ({
    exportRequest: {
      updateMany: vi.fn(claim),
      create: vi.fn(async (args: { data: Rec }) => {
        db.created.push(args.data);
        return { id: "log-export-1" };
      }),
    },
    auditLog: {
      create: vi.fn(async (args: { data: Rec }) => {
        db.audit.push(args.data);
        return args.data;
      }),
    },
  });

  return {
    prisma: {
      user: {
        findFirst: vi.fn(async () => ({
          id: "user-1",
          username: "asha",
          email: "asha@ibgram.com",
          staffMember: { id: "staff-1", level: who.level, status: "active", grants: who.grants, scopes: [] },
        })),
        findMany: vi.fn(async () => []),
        findUnique: vi.fn(async () => db.person),
      },
      staffMember: { findMany: vi.fn(async () => []) },
      accessLog: logDelegate(
        () => db.access,
        () => db.accessTotal,
      ),
      activityLog: logDelegate(
        () => db.activity,
        () => db.activity.length,
      ),
      searchLog: logDelegate(
        () => [],
        () => 0,
      ),
      workItem: logDelegate(
        () => [],
        () => 0,
      ),
      exportLog: {
        ...logDelegate(
          () => [],
          () => 0,
        ),
        create: vi.fn(async (args: { data: Rec }) => {
          db.exportLogs.push(args.data);
          return args.data;
        }),
      },
      auditLog: logDelegate(
        () => db.audit_,
        () => db.auditTotal,
      ),
      revealLog: logDelegate(
        () => [],
        () => 0,
      ),
      automationRun: logDelegate(
        () => [],
        () => 0,
      ),
      exportRequest: {
        findUnique: vi.fn(async () => db.request),
        findMany: vi.fn(async () => (db.request ? [db.request] : [])),
        count: vi.fn(async () => 0),
        updateMany: vi.fn(claim),
      },
      $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(transactionClient())),
    },
  };
});

const who: { level: string; grants: Array<{ capability: string; expiresAt: Date | null }> } = {
  level: "owner",
  grants: [],
};

const db: {
  access: Rec[];
  accessTotal: number;
  activity: Rec[];
  audit_: Rec[];
  auditTotal: number;
  request: Rec | null;
  person: Rec | null;
  created: Rec[];
  audit: Rec[];
  exportLogs: Rec[];
  fail: unknown;
} = {
  access: [],
  accessTotal: 0,
  activity: [],
  audit_: [],
  auditTotal: 0,
  request: null,
  person: null,
  created: [],
  audit: [],
  exportLogs: [],
  fail: null,
};

const {
  LOG_EXPORT_THRESHOLD,
  fulfilLogExport,
  isLogSurface,
  isNotMigrated,
  loadLogSurface,
  logFilterHref,
  parseLogFilters,
  requestLogExport,
} = await import("../logs-admin");

const REASON = "Incident review for the 14 November lockouts.";
const NOW = new Date("2026-11-14T00:00:00.000Z");

function auditRow(id: string): Rec {
  return {
    id,
    action: "payment.refund",
    entityType: "Payment",
    entityId: "pay-123456789012",
    ipAddress: "10.0.0.1",
    createdAt: new Date("2026-11-13T10:00:00.000Z"),
    actor: { id: "user-9", username: "ravi@ibgram.com", firstName: null, lastName: null },
  };
}

beforeEach(() => {
  who.level = "owner";
  who.grants = [];
  db.access = [];
  db.accessTotal = 0;
  db.activity = [];
  db.audit_ = [];
  db.auditTotal = 0;
  db.request = null;
  db.person = null;
  db.created.length = 0;
  db.audit.length = 0;
  db.exportLogs.length = 0;
  db.fail = null;
});

const FILTERS = { window: "30", days: 30, q: "", kind: "" };

/* -------------------------------------------------------------------------- */

describe("surface narrowing", () => {
  it("accepts only the seven surfaces", () => {
    expect(isLogSurface("audit")).toBe(true);
    expect(isLogSurface("sign-ins")).toBe(true);
    expect(isLogSurface("tutors")).toBe(false);
  });

  it("rejects an inherited property name", () => {
    // A plain lookup returns Object.prototype for these, which is truthy, and
    // the key arrives from the URL.
    expect(isLogSurface("__proto__")).toBe(false);
    expect(isLogSurface("constructor")).toBe(false);
    expect(isLogSurface("toString")).toBe(false);
  });
});

describe("parseLogFilters", () => {
  it("falls back to the default window for anything unrecognised", () => {
    expect(parseLogFilters({}).window).toBe("30");
    expect(parseLogFilters({ window: "999" }).window).toBe("30");
    expect(parseLogFilters({ window: "all" }).days).toBeNull();
    expect(parseLogFilters({ window: "1" }).days).toBe(1);
  });

  it("only keeps a kind the surface actually offers", () => {
    expect(parseLogFilters({ kind: "zero" }, "searches").kind).toBe("zero");
    // "zero" means nothing on the audit surface, so it is dropped rather than
    // silently compiled into a where-clause nothing matches.
    expect(parseLogFilters({ kind: "zero" }, "audit").kind).toBe("");
    expect(parseLogFilters({ kind: "money" }, "audit").kind).toBe("money");
  });

  it("clamps the search box and ignores a repeated parameter", () => {
    expect(parseLogFilters({ q: "x".repeat(500) }).q).toHaveLength(120);
    expect(parseLogFilters({ q: ["a", "b"] }).q).toBe("");
  });
});

describe("logFilterHref", () => {
  it("leaves the defaults out, so the bare path is the default view", () => {
    expect(logFilterHref("audit", parseLogFilters({}))).toBe("/admin/logs/audit/");
    expect(logFilterHref("sign-ins", parseLogFilters({}), { kind: "failed" })).toBe(
      "/admin/logs/sign-ins/?kind=failed",
    );
  });

  it("round-trips through the parser", () => {
    const href = logFilterHref("searches", parseLogFilters({}), { window: "1", kind: "zero", q: "ib maths" });
    const query = Object.fromEntries(new URLSearchParams(href.split("?")[1]));
    expect(parseLogFilters(query, "searches")).toEqual({ window: "1", days: 1, q: "ib maths", kind: "zero" });
  });
});

/* -------------------------------------------------------------------------- */

describe("loadLogSurface", () => {
  it("masks the address on a surface logs.view alone can open", async () => {
    db.access = [
      {
        id: "a1",
        userId: null,
        email: "priya.menon@gmail.com",
        kind: "login",
        outcome: "failed",
        ipAddress: "1.2.3.4",
        createdAt: NOW,
      },
    ];
    db.accessTotal = 1;

    const page = await loadLogSurface("sign-ins", FILTERS);

    expect(page.rows[0]!.who).not.toContain("priya.menon");
    expect(page.rows[0]!.who).toContain("@gmail.com");
    // A failed attempt is not a quiet row.
    expect(page.rows[0]!.tone).toBe("danger");
  });

  it("says it is capped rather than reading as complete", async () => {
    db.audit_ = [auditRow("x1"), auditRow("x2"), auditRow("x3")];
    db.auditTotal = 3;

    const capped = await loadLogSurface("audit", FILTERS, 2);
    expect(capped.rows).toHaveLength(2);
    expect(capped.capped).toBe(true);
    expect(capped.matched).toBe(3);

    const whole = await loadLogSurface("audit", FILTERS, 10);
    expect(whole.capped).toBe(false);
  });

  it("answers a missing table and a missing column by code, not by message", async () => {
    db.fail = Object.assign(new Error("relation does not exist"), { code: "P2021" });
    expect((await loadLogSurface("audit", FILTERS)).notMigrated).toBe(true);

    db.fail = Object.assign(new Error("column does not exist"), { code: "P2022" });
    expect((await loadLogSurface("audit", FILTERS)).notMigrated).toBe(true);

    db.fail = Object.assign(new Error("42703"), { meta: { code: "42703" } });
    expect(isNotMigrated(db.fail)).toBe(true);
  });

  it("does not mistake an unrelated database failure for a pending migration", async () => {
    db.fail = Object.assign(new Error("connection lost"), { code: "P1001" });
    const page = await loadLogSurface("audit", FILTERS);
    expect(page.notMigrated).toBe(false);
    expect(page.error).toBe("connection lost");
  });
});

/* -------------------------------------------------------------------------- */

describe("the export gate", () => {
  it("treats the threshold as the last size that leaves on the spot", async () => {
    db.audit_ = [auditRow("x1")];
    db.auditTotal = LOG_EXPORT_THRESHOLD;

    const result = await requestLogExport({ surface: "audit", filters: FILTERS, reason: REASON, now: NOW });

    expect(result).toMatchObject({ ok: true, immediate: true });
    if (result.ok && result.immediate) {
      expect(result.filename).toBe("logs-audit-2026-11-14.csv");
      expect(result.csv).toContain("When,Who,What,Detail,From");
      expect(result.csv).toContain("payment.refund");
    }
    // Nothing leaves unlogged.
    expect(db.exportLogs).toHaveLength(1);
    expect(db.exportLogs[0]).toMatchObject({ surface: "logs:audit", containsPii: false });
    expect(db.created).toHaveLength(0);
  });

  it("queues one row over the threshold for sign-off, and builds nothing", async () => {
    db.audit_ = [auditRow("x1")];
    db.auditTotal = LOG_EXPORT_THRESHOLD + 1;

    const result = await requestLogExport({ surface: "audit", filters: FILTERS, reason: REASON, now: NOW });

    expect(result).toMatchObject({ ok: true, immediate: false, requestId: "log-export-1" });
    expect(db.created[0]).toMatchObject({
      status: "pending",
      surface: "logs:audit",
      rowCount: LOG_EXPORT_THRESHOLD + 1,
      reason: REASON,
    });
    // Seven days, and the request row is raised inside an audited transaction.
    expect((db.created[0]!.expiresAt as Date).toISOString()).toBe("2026-11-21T00:00:00.000Z");
    expect(db.audit.some((row) => row.action === "export.request")).toBe(true);
    expect(db.exportLogs).toHaveLength(0);
  });

  it("is not a side entrance for data.export without logs.view", async () => {
    who.level = "manager";
    who.grants = [{ capability: "data.export", expiresAt: null }];
    db.auditTotal = 3;

    const result = await requestLogExport({ surface: "audit", filters: FILTERS, reason: REASON, now: NOW });

    // "Not found.", not "forbidden": a 403 would confirm the surface is there.
    expect(result).toEqual({ ok: false, error: "Not found." });
    expect(db.exportLogs).toHaveLength(0);
    expect(db.created).toHaveLength(0);
  });

  it("refuses a log that is not on this environment", async () => {
    db.fail = Object.assign(new Error("relation does not exist"), { code: "P2021" });
    const result = await requestLogExport({ surface: "audit", filters: FILTERS, reason: REASON, now: NOW });
    expect(result).toEqual({ ok: false, error: "That log is not on this environment yet." });
  });
});

/* -------------------------------------------------------------------------- */

describe("redeeming an approved logs export", () => {
  const approved = (over: Rec = {}): Rec => ({
    id: "req-1",
    staffId: "staff-1",
    surface: "logs:audit",
    filters: { window: "30", q: "", kind: "" },
    columns: ["at", "who", "what", "detail", "from"],
    rowCount: 900,
    containsPii: false,
    format: "csv",
    reason: REASON,
    status: "approved",
    decidedById: "staff-2",
    decidedAt: new Date("2026-11-10T00:00:00.000Z"),
    decisionNote: null,
    expiresAt: new Date("2026-11-17T00:00:00.000Z"),
    fulfilledAt: null,
    createdAt: new Date("2026-11-10T00:00:00.000Z"),
    ...over,
  });

  it("writes the export log row and hands over the file, once", async () => {
    db.request = approved();
    db.audit_ = [auditRow("x1")];
    db.auditTotal = 900;

    const first = await fulfilLogExport({ id: "req-1", now: NOW });
    const second = await fulfilLogExport({ id: "req-1", now: NOW });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    expect(db.request!.status).toBe("fulfilled");
    expect(db.exportLogs).toHaveLength(1);
    expect(db.exportLogs[0]).toMatchObject({ surface: "logs:audit", approvedById: "staff-2" });
    expect(db.audit.some((row) => row.action === "export.fulfil")).toBe(true);
  });

  it("refuses a lapsed approval, records the lapse, and streams nothing", async () => {
    db.request = approved({ expiresAt: new Date("2026-01-01T00:00:00.000Z") });

    const result = await fulfilLogExport({ id: "req-1", now: NOW });

    expect(result).toEqual({ ok: false, error: "That approval lapsed. Ask for the export again." });
    expect(db.request!.status).toBe("expired");
    expect(db.exportLogs).toHaveLength(0);
  });

  it("refuses one that has not been approved", async () => {
    db.request = approved({ status: "pending" });
    const result = await fulfilLogExport({ id: "req-1", now: NOW });
    expect(result.ok).toBe(false);
    expect(db.exportLogs).toHaveLength(0);
  });

  it("will not redeem a data-surface request through the logs path", async () => {
    // Its rows live behind a different gate and a different fulfilment path.
    db.request = approved({ surface: "leads" });
    expect(await fulfilLogExport({ id: "req-1", now: NOW })).toEqual({ ok: false, error: "Not found." });
    expect(db.request!.status).toBe("approved");
  });

  it("answers 404 for an id that does not exist, so nothing is disclosed", async () => {
    db.request = null;
    expect(await fulfilLogExport({ id: "nope", now: NOW })).toEqual({ ok: false, error: "Not found." });
  });
});
