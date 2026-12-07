import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The export gate, end to end.
 *
 * Six properties, none of them visible from the UI:
 *
 *   1. **The approval threshold is a boundary, not a vibe.** 500 rows is fine,
 *      501 is not, and any personal data needs sign-off at any size.
 *   2. **The caller never decides whether approval applies.** The row count and
 *      the PII answer are recomputed server-side, so a client posting
 *      `rowCount: 1` gets the real number.
 *   3. **A CSV is data, never a program.** A lead who types `=HYPERLINK(...)`
 *      into the contact form must not get code execution on the machine of
 *      whoever opens the export.
 *   4. **Approving releases nothing.** It flips a status; the data moves only
 *      when the request is claimed, once.
 *   5. **A lapsed approval is dead**, and the lapse is recorded rather than
 *      left to be rediscovered.
 *   6. **Nothing leaves unlogged, and nothing leaves unmasked** unless the
 *      caller holds `pii.reveal`.
 */

/**
 * The real access gate runs in these specs: its *dependencies* are mocked (the
 * session and the user row) rather than `getStaffContext` itself, because a spy
 * on the export object never reaches the module-local binding that
 * `requireCapability` actually calls.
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
    getAdminSession: vi.fn(async () => (who.sessionOk ? session() : null)),
    requireAdminRequest: vi.fn(() =>
      who.sessionOk
        ? session()
        : new Response(JSON.stringify({ error: "Admin session required." }), { status: 401 }),
    ),
  };
});

type Rec = Record<string, unknown>;

vi.mock("@/lib/db", () => {
  /**
   * Nothing in here reads `db` or `who` at factory time — only inside the call
   * bodies — because the factory is hoisted above those declarations and would
   * otherwise hit their temporal dead zone.
   */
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
        return { id: "export-request-new" };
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
      // Read by getStaffContext, not by the export itself.
      user: {
        /**
         * `null` puts `getStaffContext` on its cutover-owner branch, where the
         * signed-in owner has no `User`/`StaffMember` row and the context is
         * built with `staffId: "env:<username>"`. That is a real production
         * state, not a contrivance — it is how the console behaves between
         * deploying Phase 1A and every admin having a row — and it is the state
         * in which exports used to go unlogged entirely.
         */
        findFirst: vi.fn(async () =>
          who.hasStaffRow
            ? {
                id: "user-1",
                username: "asha",
                email: "asha@ibgram.com",
                staffMember: { id: "staff-1", level: who.level, status: "active", grants: who.grants, scopes: [] },
              }
            : null,
        ),
      },
      exportRequest: {
        findUnique: vi.fn(async () => db.request),
        findMany: vi.fn(async () => (db.request ? [db.request] : [])),
        updateMany: vi.fn(claim),
      },
      exportLog: {
        create: vi.fn(async (args: { data: Rec }) => {
          db.exportLogs.push(args.data);
          return args.data;
        }),
      },
      contactLead: {
        count: vi.fn(async () => db.count),
        findMany: vi.fn(async () => db.rows),
      },
      tutor: {
        count: vi.fn(async () => 0),
        findMany: vi.fn(async () => []),
      },
      $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(transactionClient())),
    },
  };
});

const who: {
  level: string;
  grants: Array<{ capability: string; expiresAt: Date | null }>;
  sessionOk: boolean;
  /** False puts the viewer on the `env:` cutover-owner path. */
  hasStaffRow: boolean;
} = {
  level: "owner",
  grants: [],
  sessionOk: true,
  hasStaffRow: true,
};

const db: {
  request: Rec | null;
  rows: Rec[];
  count: number;
  created: Rec[];
  audit: Rec[];
  exportLogs: Rec[];
} = { request: null, rows: [], count: 0, created: [], audit: [], exportLogs: [] };

const {
  EXPORT_APPROVAL_THRESHOLD,
  buildExport,
  countExportRows,
  decideExportRequest,
  exportFilename,
  exportNeedsApproval,
  fetchExportRows,
  fulfilExportRequest,
  listExportRequests,
  requestExport,
  toCsv,
  toXlsx,
} = await import("../export");

const { decideExportRequestAction, fulfilExportRequestAction, requestExportAction } = await import(
  "../export-actions"
);

const { GET } = await import("../../api/export/route");

const { prisma } = (await import("@/lib/db")) as unknown as {
  prisma: Record<string, Record<string, { mock: { calls: unknown[][] } }>>;
};

const REASON = "Finance asked for the March leads list.";
const NOW = new Date("2026-11-09T00:00:00.000Z");
// The route and the server actions read the real clock. Pin it, or every
// approval fixture below lapses on the calendar date it names.
vi.useFakeTimers({ now: NOW, toFake: ["Date"] });

function approvedRequest(expiresAt: Date, over: Rec = {}): Rec {
  return {
    id: "req-1",
    staffId: "staff-1",
    surface: "leads",
    filters: [],
    columns: ["id", "email"],
    rowCount: 12,
    containsPii: true,
    format: "csv",
    reason: REASON,
    status: "approved",
    decidedById: "staff-2",
    decidedAt: new Date("2026-01-01T00:00:00.000Z"),
    decisionNote: null,
    expiresAt,
    fulfilledAt: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...over,
  };
}

type Req = Parameters<typeof GET>[0];

function req(query: string, headers: Record<string, string> = {}): Req {
  return {
    url: `http://localhost:3000/admin/api/export${query}`,
    headers: new Headers(headers),
    cookies: { get: () => undefined },
  } as unknown as Req;
}

/** The arguments of the last call a delegate method received. */
function lastCall(model: string, method: string): Rec {
  const calls = prisma[model]![method]!.mock.calls;
  return calls.at(-1)![0] as Rec;
}

beforeEach(() => {
  vi.unstubAllEnvs();
  who.level = "owner";
  who.grants = [];
  who.sessionOk = true;
  who.hasStaffRow = true;
  db.request = null;
  db.rows = [];
  db.count = 0;
  db.created.length = 0;
  db.audit.length = 0;
  db.exportLogs.length = 0;
});

/* -------------------------------------------------------------------------- */

describe("exportNeedsApproval", () => {
  it("treats the threshold as the last allowed size", () => {
    expect(EXPORT_APPROVAL_THRESHOLD).toBe(500);
    expect(exportNeedsApproval(499, false)).toBe(false);
    expect(exportNeedsApproval(500, false)).toBe(false);
    expect(exportNeedsApproval(501, false)).toBe(true);
  });

  it("needs approval for personal data at any size", () => {
    for (const rowCount of [0, 1, 499, 500, 501, 100_000]) {
      expect(exportNeedsApproval(rowCount, true), `${rowCount} rows of PII`).toBe(true);
    }
  });
});

/* -------------------------------------------------------------------------- */

describe("toCsv", () => {
  const columns = [{ key: "name", label: "Name" }, { key: "note", label: "Note" }];

  it("writes a header row and CRLF line endings", () => {
    const csv = toCsv([{ name: "Asha", note: "ok" }], columns);
    expect(csv).toBe("Name,Note\r\nAsha,ok\r\n");
  });

  it("quotes a field containing the delimiter", () => {
    const csv = toCsv([{ name: "Menon, Priya", note: "" }], columns);
    expect(csv).toContain('"Menon, Priya",');
  });

  it("doubles an embedded quote and wraps the field", () => {
    const csv = toCsv([{ name: 'He said "hi"', note: "" }], columns);
    expect(csv).toContain('"He said ""hi""",');
  });

  it("quotes a field containing a line break", () => {
    const csv = toCsv([{ name: "line one\nline two", note: "carriage\rreturn" }], columns);
    expect(csv).toContain('"line one\nline two"');
    expect(csv).toContain('carriage\rreturn"');
    // The record separator is still the CRLF that ends the row.
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("leaves unicode intact", () => {
    const csv = toCsv([{ name: "प्रिया मेनन", note: "Zoë — café" }], [
      { key: "name", label: "नाम" },
      { key: "note", label: "Note" },
    ]);
    expect(csv).toContain("नाम");
    expect(csv).toContain("प्रिया मेनन");
    expect(csv).toContain("Zoë — café");
  });

  it("renders null, undefined, dates and booleans predictably", () => {
    const csv = toCsv(
      [{ a: null, b: undefined, c: new Date("2026-03-04T05:06:07.000Z"), d: false }],
      ["a", "b", "c", "d"],
    );
    expect(csv).toBe("a,b,c,d\r\n,,2026-03-04T05:06:07.000Z,false\r\n");
  });
});

/* -------------------------------------------------------------------------- */

describe("spreadsheet formula injection", () => {
  // Each of these opens as a live formula in Excel, Sheets and LibreOffice
  // unless the cell is neutralised.
  const hostile: Array<[string, string]> = [
    ["=cmd()", "'=cmd()"],
    ['=HYPERLINK("http://evil.test","Click")', '\'=HYPERLINK("http://evil.test","Click")'],
    ["+1", "'+1"],
    ["-1", "'-1"],
    ["@SUM(A1:A9)", "'@SUM(A1:A9)"],
    ["\tseparator smuggled", "'\tseparator smuggled"],
  ];

  it.each(hostile)("neutralises %j", (raw, expected) => {
    const csv = toCsv([{ v: raw }], ["v"]);
    const cell = csv.split("\r\n")[1]!;
    // The cell may also be quoted (the HYPERLINK case contains quotes), so the
    // assertion is on the unquoted payload.
    const unquoted = cell.startsWith('"') ? cell.slice(1, -1).replace(/""/g, '"') : cell;
    expect(unquoted).toBe(expected);
  });

  it("neutralises a leading carriage return, and still quotes the field", () => {
    const csv = toCsv([{ v: "\r=cmd()" }], ["v"]);
    const body = csv.slice(csv.indexOf("\r\n") + 2);
    expect(body).toBe('"\'\r=cmd()"\r\n');
  });

  it("leaves a real negative number numeric", () => {
    // The carve-out that keeps money columns usable: a JS number is formatted
    // by us and cannot carry a formula, so it is never prefixed.
    expect(toCsv([{ amount: -1 }], ["amount"])).toBe("amount\r\n-1\r\n");
    expect(toCsv([{ amount: -1250.5 }], ["amount"])).toBe("amount\r\n-1250.5\r\n");
  });

  it("does not prefix a string that merely contains an operator", () => {
    expect(toCsv([{ v: "a=b" }], ["v"])).toBe("v\r\na=b\r\n");
  });
});

/* -------------------------------------------------------------------------- */

describe("toXlsx", () => {
  it("emits a SpreadsheetML workbook Excel will open", () => {
    const xml = toXlsx([{ n: 5, s: "Asha" }], [{ key: "n", label: "N" }, { key: "s", label: "Name" }], "Leads");
    expect(xml).toContain('<?mso-application progid="Excel.Sheet"?>');
    expect(xml).toContain('<Worksheet ss:Name="Leads">');
    expect(xml).toContain('<Data ss:Type="Number">5</Data>');
    expect(xml).toContain('<Data ss:Type="String">Asha</Data>');
  });

  it("escapes markup rather than letting a cell close a tag", () => {
    const xml = toXlsx([{ s: '</Data><Cell ss:Formula="=1+1"/>' }], ["s"]);
    expect(xml).toContain("&lt;/Data&gt;");
    // The text is escaped, so `ss:Formula` survives as characters inside the
    // cell. What must not survive is a real attribute on a real element.
    expect(xml).not.toMatch(/<Cell[^>]*ss:Formula/);
    expect(xml.match(/<Cell\b/g)).toHaveLength(2);
  });

  it("drops the control characters XML 1.0 forbids", () => {
    const xml = toXlsx([{ s: "a\u0000b\u0008c" }], ["s"]);
    expect(xml).toContain(">abc<");
  });
});

/* -------------------------------------------------------------------------- */

describe("buildExport", () => {
  it("masks personal data when the caller may not see it", () => {
    const built = buildExport({
      surface: "leads",
      columns: [{ key: "email", label: "Email", pii: "email" }, { key: "phone", label: "Phone", pii: "phone" }],
      rows: [{ email: "priya.menon@gmail.com", phone: "+91 98765 43210" }],
      format: "csv",
      maskPii: true,
      now: NOW,
    });
    expect(built.body).not.toContain("priya.menon@gmail.com");
    expect(built.body).not.toContain("98765");
    expect(built.body).toContain("@gmail.com");
    expect(built.filename).toBe("leads-2026-11-09.csv");
  });

  it("passes the real values through when the caller holds pii.reveal", () => {
    const built = buildExport({
      surface: "leads",
      columns: [{ key: "email", label: "Email", pii: "email" }],
      rows: [{ email: "priya.menon@gmail.com" }],
      format: "csv",
      maskPii: false,
    });
    expect(built.body).toContain("priya.menon@gmail.com");
  });

  it("names an Excel export .xls, because SpreadsheetML is not a zip", () => {
    const built = buildExport({
      surface: "payments",
      columns: ["id"],
      rows: [],
      format: "xlsx",
      maskPii: false,
      now: NOW,
    });
    expect(built.filename).toBe("payments-2026-11-09.xls");
    expect(built.contentType).toContain("vnd.ms-excel");
  });

  it("leaves no character in the filename that could inject a header", () => {
    const name = exportFilename('leads"; attachment; filename="pwned.sh\r\n', "csv", new Date("2026-11-09"));
    expect(name).toBe("leads-attachment-filename-pwned-sh-2026-11-09.csv");
    expect(name).not.toMatch(/["\r\n;]/);
  });
});

/* -------------------------------------------------------------------------- */

describe("reading rows", () => {
  it("never hands out a soft-deleted tutor", async () => {
    await countExportRows("tutors");
    await fetchExportRows({ surface: "tutors", columns: ["id"] });
    expect(lastCall("tutor", "count").where).toMatchObject({ deletedAt: null });
    expect(lastCall("tutor", "findMany").where).toMatchObject({ deletedAt: null });
  });

  it("compiles a filter and selects only the columns the surface publishes", async () => {
    db.rows = [{ id: "l1" }];
    await fetchExportRows({
      surface: "leads",
      columns: ["id", "status", "ipAddress", "userAgent"],
      filters: "status:is:closed",
    });
    const args = lastCall("contactLead", "findMany");
    expect(args.where).toEqual({ AND: [{ status: "closed" }] });
    expect(args.select).toEqual({ id: true, status: true });
  });

  it("reports an empty result as empty rather than truncated", async () => {
    db.rows = [];
    const result = await fetchExportRows({ surface: "leads", columns: ["id"], limit: 0 });
    expect(result.rows).toEqual([]);
    expect(result.truncated).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */

describe("requestExport", () => {
  it("runs a small impersonal export immediately", async () => {
    db.count = 10;
    const result = await requestExport(
      { surface: "leads", columns: ["id", "status"], reason: REASON, rowCount: 10 },
      NOW,
    );
    expect(result).toEqual({ ok: true, immediate: true, rowCount: 10, containsPii: false });
    expect(db.created).toHaveLength(0);
  });

  it("queues a large export for approval with a seven-day window", async () => {
    db.count = 900;
    const result = await requestExport({ surface: "leads", columns: ["id", "status"], reason: REASON }, NOW);
    expect(result).toMatchObject({ ok: true, immediate: false, requestId: "export-request-new", rowCount: 900 });
    expect(db.created[0]).toMatchObject({ status: "pending", rowCount: 900, surface: "leads", reason: REASON });
    expect((db.created[0]!.expiresAt as Date).toISOString()).toBe("2026-11-16T00:00:00.000Z");
  });

  it("queues a one-row PII export too", async () => {
    db.count = 1;
    const result = await requestExport({ surface: "leads", columns: ["id", "email"], reason: REASON }, NOW);
    expect(result).toMatchObject({ ok: true, immediate: false, containsPii: true, rowCount: 1 });
  });

  it("ignores a client that under-reports the row count", async () => {
    db.count = 5_000;
    const result = await requestExport(
      { surface: "leads", columns: ["id", "status"], reason: REASON, rowCount: 1 },
      NOW,
    );
    expect(result).toMatchObject({ ok: true, immediate: false, rowCount: 5_000 });
  });

  it("treats a filter on a PII field as a PII export", async () => {
    db.count = 2;
    const result = await requestExport(
      { surface: "leads", columns: ["id", "status"], filters: "email:contains:gmail", reason: REASON },
      NOW,
    );
    expect(result).toMatchObject({ ok: true, immediate: false, containsPii: true });
  });

  it("refuses an unknown surface", async () => {
    const result = await requestExport({ surface: "secrets", reason: REASON }, NOW);
    expect(result).toEqual({ ok: false, error: "That export surface does not exist." });
  });
});

/* -------------------------------------------------------------------------- */

describe("decideExportRequest", () => {
  const pending = (staffId = "staff-9") =>
    approvedRequest(new Date("2026-11-16T00:00:00.000Z"), {
      staffId,
      status: "pending",
      containsPii: false,
      rowCount: 900,
      decidedById: null,
    });

  it("lets an owner approve someone else's request", async () => {
    db.request = pending();
    expect(await decideExportRequest({ id: "req-1", approve: true, reason: REASON })).toEqual({
      ok: true,
      status: "approved",
    });
    expect(db.request!.status).toBe("approved");
    expect(db.request!.decidedById).toBe("staff-1");
  });

  it("records a denial with its note", async () => {
    db.request = pending();
    expect(await decideExportRequest({ id: "req-1", approve: false, note: "Ask first.", reason: REASON })).toEqual({
      ok: true,
      status: "denied",
    });
    expect(db.request!.decisionNote).toBe("Ask first.");
  });

  it("refuses a manager, who cannot decide even holding the capability", async () => {
    who.level = "manager";
    who.grants = [{ capability: "data.export", expiresAt: null }];
    db.request = pending();
    expect(await decideExportRequest({ id: "req-1", approve: true, reason: REASON })).toEqual({
      ok: false,
      error: "Only an owner or a lead can decide an export request.",
    });
    expect(db.request!.status).toBe("pending");
  });

  it("refuses a lead approving their own request", async () => {
    who.level = "lead";
    who.grants = [{ capability: "data.export", expiresAt: null }];
    db.request = pending("staff-1");
    expect(await decideExportRequest({ id: "req-1", approve: true, reason: REASON })).toEqual({
      ok: false,
      error: "Someone else has to approve your own export request.",
    });
  });

  it("refuses a request that is already decided", async () => {
    db.request = { ...pending(), status: "approved" };
    expect(await decideExportRequest({ id: "req-1", approve: true, reason: REASON })).toEqual({
      ok: false,
      error: "That request is already approved.",
    });
  });

  it("does not release data by approving", async () => {
    db.request = pending();
    await decideExportRequest({ id: "req-1", approve: true, reason: REASON });
    expect(db.exportLogs).toHaveLength(0);
  });
});

/* -------------------------------------------------------------------------- */

describe("fulfilExportRequest", () => {
  it("refuses an approved request that has lapsed, and logs nothing", async () => {
    db.request = approvedRequest(new Date("2020-01-01T00:00:00.000Z"));

    const result = await fulfilExportRequest({ id: "req-1" }, NOW);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.httpStatus).toBe(410);
    expect(db.exportLogs).toHaveLength(0);
    // The lapse is recorded on the row rather than left to be rediscovered.
    expect(db.request!.status).toBe("expired");
  });

  it("writes an ExportLog row when it succeeds", async () => {
    db.request = approvedRequest(new Date("2026-12-01T00:00:00.000Z"));

    const result = await fulfilExportRequest({ id: "req-1" }, NOW);

    expect(result.ok).toBe(true);
    expect(db.exportLogs).toHaveLength(1);
    expect(db.exportLogs[0]).toMatchObject({
      staffId: "staff-1",
      surface: "leads",
      rowCount: 12,
      containsPii: true,
      approvedById: "staff-2",
    });
    expect(db.request!.status).toBe("fulfilled");
    // Every mutation carries an audit row from the same transaction.
    expect(db.audit.some((row) => row.action === "export.fulfil")).toBe(true);
  });

  it("logs the cutover owner's export instead of silently skipping it", async () => {
    /**
     * The account with every capability was the one account with no export
     * trail. `recordExport` opened with:
     *
     *     const staffId = ctx.staffId.startsWith("env:") ? null : ctx.staffId;
     *     if (!staffId) return;
     *
     * so an `env:` owner could download a PII-bearing CSV of any size and
     * **no row was written** — not an anonymous one, none. The export board,
     * the per-person 360° view and any question about who took data out of the
     * building all came back empty for the most privileged login there is.
     *
     * The shape was borrowed from `recordAudit`, where dropping to null is
     * right because `AuditLog.actorId` is a foreign key the cutover owner
     * cannot satisfy. `ExportLog.staffId` is a bare indexed `String` with no
     * relation, so the guard protected no constraint and only lost the record.
     */
    who.hasStaffRow = false;
    // The cutover fallback admits the ADMIN_USERNAME account only.
    vi.stubEnv("ADMIN_USERNAME", "asha");
    // Only the requester redeems an approval, so it is the cutover owner's own.
    db.request = approvedRequest(new Date("2026-12-01T00:00:00.000Z"), { staffId: "env:asha" });

    const result = await fulfilExportRequest({ id: "req-1" }, NOW);

    expect(result.ok, "the export itself should still succeed").toBe(true);
    expect(db.exportLogs, "the cutover owner's export was not recorded at all").toHaveLength(1);
    expect(db.exportLogs[0]).toMatchObject({
      staffId: "env:asha",
      surface: "leads",
      containsPii: true,
    });
  });

  it("cannot be redeemed twice", async () => {
    db.request = approvedRequest(new Date("2026-12-01T00:00:00.000Z"));

    const first = await fulfilExportRequest({ id: "req-1" }, NOW);
    const second = await fulfilExportRequest({ id: "req-1" }, NOW);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.httpStatus).toBe(409);
    expect(db.exportLogs).toHaveLength(1);
  });

  it("refuses a request that has not been approved", async () => {
    db.request = approvedRequest(new Date("2026-12-01T00:00:00.000Z"), { status: "pending" });

    const result = await fulfilExportRequest({ id: "req-1" }, NOW);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.httpStatus).toBe(409);
    expect(db.exportLogs).toHaveLength(0);
  });

  it("answers 404 for an id that does not exist, so nothing is disclosed", async () => {
    db.request = null;

    const result = await fulfilExportRequest({ id: "nope" }, NOW);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.httpStatus).toBe(404);
      expect(result.error).toBe("Not found.");
    }
  });

  it("answers 404 for someone else's request when the caller cannot read logs", async () => {
    who.level = "manager";
    who.grants = [{ capability: "data.export", expiresAt: null }];
    db.request = approvedRequest(new Date("2026-12-01T00:00:00.000Z"), { staffId: "staff-9" });

    const result = await fulfilExportRequest({ id: "req-1" }, NOW);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.httpStatus).toBe(404);
    expect(db.exportLogs).toHaveLength(0);
  });
});

/* -------------------------------------------------------------------------- */

describe("listExportRequests", () => {
  const queued = () =>
    approvedRequest(new Date("2026-11-16T00:00:00.000Z"), {
      staffId: "staff-9",
      status: "pending",
      containsPii: false,
      rowCount: 900,
    });

  it("shows an owner everything and narrows the query for someone who cannot decide", async () => {
    db.request = queued();

    const asOwner = await listExportRequests({ status: "pending" });
    expect(asOwner).toHaveLength(1);
    expect(asOwner[0]).toMatchObject({ surfaceLabel: "Leads", mine: false, canDecide: true });
    expect(lastCall("exportRequest", "findMany").where).toEqual({ status: "pending" });

    who.level = "manager";
    who.grants = [{ capability: "data.export", expiresAt: null }];
    const asManager = await listExportRequests();
    expect(asManager[0]!.canDecide).toBe(false);
    expect(lastCall("exportRequest", "findMany").where).toEqual({ staffId: "staff-1" });
  });

  it("returns nothing without the capability", async () => {
    who.level = "operator";
    who.grants = [];
    expect(await listExportRequests()).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */

describe("the server actions", () => {
  it("refuses a reason under eight characters before touching the database", async () => {
    db.count = 10;
    expect(await requestExportAction({ surface: "leads", reason: "nope" })).toEqual({
      error: "Write a reason of at least 8 characters.",
    });
    expect(db.created).toHaveLength(0);
  });

  it("refuses an unparseable payload", async () => {
    expect(await requestExportAction({ surface: "", reason: REASON })).toHaveProperty("error");
    expect(await requestExportAction(null)).toHaveProperty("error");
    expect(await decideExportRequestAction({ id: "x", approve: "yes", reason: REASON })).toHaveProperty("error");
    expect(await fulfilExportRequestAction({})).toHaveProperty("error");
  });

  it("passes a valid request through", async () => {
    db.count = 4;
    expect(await requestExportAction({ surface: "leads", columns: ["id", "status"], reason: REASON })).toMatchObject(
      { ok: true, immediate: true },
    );
  });

  it("claims an approved request once", async () => {
    db.request = approvedRequest(new Date("2026-12-01T00:00:00.000Z"), { rowCount: 3, containsPii: false });
    expect(await fulfilExportRequestAction({ id: "req-1" })).toEqual({ ok: true, surface: "leads", rowCount: 3 });
    expect(await fulfilExportRequestAction({ id: "req-1" })).toHaveProperty("error");
    expect(db.exportLogs).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------- */

describe("GET /admin/api/export", () => {
  it("401s without an admin session", async () => {
    who.sessionOk = false;
    expect((await GET(req("?surface=leads"))).status).toBe(401);
  });

  it("404s for an unknown surface", async () => {
    const response = await GET(req("?surface=everything", { "x-export-reason": REASON }));
    expect(response.status).toBe(404);
  });

  it("422s when the reason is too short", async () => {
    expect((await GET(req("?surface=leads", { "x-export-reason": "short" }))).status).toBe(422);
  });

  it("404s when the caller lacks data.export", async () => {
    who.level = "operator";
    expect((await GET(req("?surface=leads", { "x-export-reason": REASON }))).status).toBe(404);
  });

  it("streams a small impersonal export as an attachment, and logs it", async () => {
    db.count = 3;
    db.rows = [
      { id: "l1", status: "new", message: "Need help" },
      { id: "l2", status: "new", message: "=cmd()" },
    ];

    const response = await GET(req("?surface=leads&columns=id,status,message", { "x-export-reason": REASON }));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="leads-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("x-export-rows")).toBe("2");

    // Response.text() decodes UTF-8 and strips the BOM, so check the bytes.
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);

    const body = await response.text();
    expect(body).toContain("ID,Status,Message");
    // The hostile cell survived the whole pipeline neutralised.
    expect(body).toContain("'=cmd()");
    expect(db.exportLogs).toHaveLength(1);
  });

  it("refuses an approval-sized export asked for directly", async () => {
    db.count = 900;
    db.rows = [{ id: "l1", status: "new" }];
    expect((await GET(req("?surface=leads&columns=id,status", { "x-export-reason": REASON }))).status).toBe(409);
    expect(db.exportLogs).toHaveLength(0);
  });

  it("refuses a PII export asked for directly, whatever its size", async () => {
    db.count = 2;
    db.rows = [{ id: "l1", email: "a@b.c" }];
    expect((await GET(req("?surface=leads&columns=id,email", { "x-export-reason": REASON }))).status).toBe(409);
  });

  it("masks personal data for a caller without pii.reveal", async () => {
    db.request = approvedRequest(new Date("2026-12-01T00:00:00.000Z"), { columns: ["id", "email", "phone"] });
    db.rows = [{ id: "l1", email: "priya.menon@gmail.com", phone: "+91 98765 43210" }];
    // A lead holds data.export only by grant, and never pii.reveal.
    who.level = "lead";
    who.grants = [{ capability: "data.export", expiresAt: null }];

    const response = await GET(req("?id=req-1"));

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain("priya.menon@gmail.com");
    expect(body).not.toContain("98765");
    expect(body).toContain("@gmail.com");
    expect(db.exportLogs).toHaveLength(1);
    expect(db.request!.status).toBe("fulfilled");
  });

  it("unmasks for a caller who holds pii.reveal", async () => {
    db.request = approvedRequest(new Date("2026-12-01T00:00:00.000Z"));
    db.rows = [{ id: "l1", email: "priya.menon@gmail.com" }];
    expect(await (await GET(req("?id=req-1"))).text()).toContain("priya.menon@gmail.com");
  });

  it("410s on a lapsed approval and never streams", async () => {
    db.request = approvedRequest(new Date("2020-01-01T00:00:00.000Z"));
    expect((await GET(req("?id=req-1"))).status).toBe(410);
    expect(db.exportLogs).toHaveLength(0);
  });

  it("caps a fulfilled export at the number of rows that were approved", async () => {
    db.request = approvedRequest(new Date("2026-12-01T00:00:00.000Z"), {
      columns: ["id"],
      rowCount: 2,
      containsPii: false,
    });
    // The table grew between approval and download.
    db.rows = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];

    const response = await GET(req("?id=req-1"));

    expect(response.headers.get("x-export-rows")).toBe("2");
    expect(response.headers.get("x-export-truncated")).toBe("50000");
    expect(await response.text()).not.toContain("c");
  });

  it("serves an xlsx request as a SpreadsheetML .xls", async () => {
    db.count = 1;
    db.rows = [{ id: "l1", status: "new" }];
    const response = await GET(
      req("?surface=leads&columns=id,status&format=xlsx", { "x-export-reason": REASON }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toMatch(/\.xls"$/);
    expect(await response.text()).toContain("mso-application");
  });
});
