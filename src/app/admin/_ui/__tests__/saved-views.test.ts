import { beforeEach, describe, expect, it, vi } from "vitest";

import type { FilterClause, FilterField } from "../ledger-filters";
import type { MultiSortState } from "../ledger-state";

/**
 * Saved views.
 *
 * Three properties matter and none of them is visible from the screen:
 *
 *   1. **A view survives the round trip through a URL.** A saved view is a
 *      stored query string, so if `viewQuery` and `viewFromQuery` are not exact
 *      inverses then clicking a tab silently shows different rows than the ones
 *      that were saved — and nothing anywhere would say so.
 *   2. **Shared means "my team", not "everyone".** A lead's money queries must
 *      not appear in every operator's tab strip, and an unshared view must not
 *      appear in anyone else's at all.
 *   3. **Only the owner edits.** Everyone else duplicates, which is the whole
 *      reason `duplicateView` exists.
 */

/* ----------------------------- the fake store ----------------------------- */

type ViewRow = {
  id: string;
  staffId: string;
  surface: string;
  name: string;
  filters: unknown;
  columns: unknown;
  sort: string | null;
  density: string;
  shared: boolean;
  pinned: boolean;
  workOrder: boolean;
  position: number;
  createdAt: Date;
  updatedAt: Date;
};

const rows: ViewRow[] = [];
const teams: Array<{ staffId: string; teamId: string; leftAt: Date | null }> = [];
const auditRows: Array<Record<string, unknown>> = [];
const people: Record<string, { username: string; firstName: string | null; lastName: string | null }> = {
  "staff-asha": { username: "asha", firstName: "Asha", lastName: "Rao" },
  "staff-dev": { username: "dev", firstName: "Dev", lastName: null },
  "staff-mo": { username: "mo", firstName: null, lastName: null },
};

let signedInStaffId = "staff-asha";
let signedInCapabilities = new Set<string>();

/** Only the `where` shapes `_lib/saved-views.ts` actually builds. */
type Where = {
  id?: string | { not?: string; in?: string[] };
  staffId?: string;
  surface?: string;
  name?: string;
  shared?: boolean;
  OR?: Where[];
};

function matches(row: ViewRow, where: Where | undefined): boolean {
  if (!where) return true;
  if (where.surface !== undefined && row.surface !== where.surface) return false;
  if (where.staffId !== undefined && row.staffId !== where.staffId) return false;
  if (where.name !== undefined && row.name !== where.name) return false;
  if (where.shared !== undefined && row.shared !== where.shared) return false;
  if (where.id !== undefined) {
    if (typeof where.id === "string") {
      if (row.id !== where.id) return false;
    } else {
      if (where.id.not !== undefined && row.id === where.id.not) return false;
      if (where.id.in !== undefined && !where.id.in.includes(row.id)) return false;
    }
  }
  if (where.OR && !where.OR.some((clause) => matches(row, clause))) return false;
  return true;
}

/** The relation the visibility rule reads, assembled as Prisma would. */
function enrich(row: ViewRow) {
  return {
    ...row,
    staff: {
      memberships: teams
        .filter((team) => team.staffId === row.staffId && team.leftAt === null)
        .map((team) => ({ teamId: team.teamId })),
      user: people[row.staffId] ?? null,
    },
  };
}

const savedViewDelegate = {
  findMany: vi.fn(async ({ where }: { where?: Where } = {}) =>
    rows
      .filter((row) => matches(row, where))
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
      .map(enrich),
  ),
  findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
    const row = rows.find((candidate) => candidate.id === where.id);
    return row ? enrich(row) : null;
  }),
  findFirst: vi.fn(async ({ where }: { where?: Where } = {}) => {
    const row = rows.find((candidate) => matches(candidate, where));
    return row ? enrich(row) : null;
  }),
  aggregate: vi.fn(async ({ where }: { where?: Where } = {}) => {
    const positions = rows.filter((row) => matches(row, where)).map((row) => row.position);
    return { _max: { position: positions.length ? Math.max(...positions) : null } };
  }),
  create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    const row = {
      sort: null,
      density: "cozy",
      shared: false,
      pinned: false,
      workOrder: false,
      position: 0,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ...data,
    } as ViewRow;
    rows.push(row);
    return enrich(row);
  }),
  updateMany: vi.fn(async ({ where, data }: { where?: Where; data: Record<string, unknown> }) => {
    const hits = rows.filter((row) => matches(row, where));
    for (const row of hits) Object.assign(row, data);
    return { count: hits.length };
  }),
  update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
    const row = rows.find((candidate) => candidate.id === where.id);
    if (!row) throw new Error("not found");
    Object.assign(row, data);
    return enrich(row);
  }),
  deleteMany: vi.fn(async ({ where }: { where?: Where } = {}) => {
    const hits = rows.filter((row) => matches(row, where));
    for (const row of hits) rows.splice(rows.indexOf(row), 1);
    return { count: hits.length };
  }),
};

const db = {
  savedView: savedViewDelegate,
  teamMember: {
    findMany: vi.fn(async ({ where }: { where: { staffId: string } }) =>
      teams.filter((team) => team.staffId === where.staffId && team.leftAt === null).map((team) => ({
        teamId: team.teamId,
      })),
    ),
  },
  auditLog: {
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      auditRows.push(data);
      return data;
    }),
  },
  // `mutate()` runs the change and its audit row in one transaction; the fake
  // hands the same delegates back so that path is exercised rather than stubbed.
  $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(db)),
};

vi.mock("@/lib/db", () => ({ prisma: db, default: {} }));

/**
 * The access gate is stubbed rather than driven: these specs are about
 * visibility and naming, and `getStaffContext` is already covered by
 * `_lib/__tests__/reveal.test.ts` running the real gate.
 */
vi.mock("../../_lib/access", () => ({
  getStaffContext: async () => ({
    staffId: signedInStaffId,
    userId: `user-${signedInStaffId}`,
    username: people[signedInStaffId]?.username ?? signedInStaffId,
    email: null,
    level: "lead",
    capabilities: signedInCapabilities,
    scopes: [],
    impersonating: null,
    ip: null,
    userAgent: null,
  }),
  isMissingTableError: (error: unknown) =>
    Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === "P2021"),
}));

const {
  SavedViewError,
  canEditView,
  canSeeView,
  createView,
  deleteView,
  duplicateView,
  getView,
  listViews,
  reorderViews,
  sanitiseClauses,
  sanitiseColumns,
  setPinned,
  setShared,
  updateView,
  viewFromQuery,
  viewHref,
  viewQuery,
  activeViewIdFrom,
} = await import("../../_lib/saved-views");

/* ------------------------------- fixtures -------------------------------- */

const FIELDS: FilterField[] = [
  {
    key: "status",
    label: "Status",
    type: "enum",
    options: [
      { value: "open", label: "Open" },
      { value: "won", label: "Won" },
    ],
  },
  { key: "city", label: "City", type: "text" },
  { key: "createdAt", label: "Created", type: "date" },
  { key: "value", label: "Value", type: "number", pii: false },
];

const SORTABLE = ["createdAt", "name", "value"] as const;
const PARSE = { fields: FIELDS, sortableKeys: SORTABLE };

async function seed() {
  rows.length = 0;
  teams.length = 0;
  auditRows.length = 0;

  teams.push(
    { staffId: "staff-asha", teamId: "team-demand", leftAt: null },
    { staffId: "staff-dev", teamId: "team-demand", leftAt: null },
    { staffId: "staff-mo", teamId: "team-money", leftAt: null },
  );

  signedInStaffId = "staff-asha";
  signedInCapabilities = new Set();
  await createView({ surface: "leads", name: "My drafts", filters: [{ key: "city", op: "is", value: "Delhi" }] });
  await createView({
    surface: "leads",
    name: "Team queue",
    shared: true,
    workOrder: true,
    sort: "-createdAt",
    filters: [{ key: "status", op: "is", value: "open" }],
  });
  await createView({ surface: "payments", name: "Other table" });
}

beforeEach(async () => {
  await seed();
});

/* ------------------------------- round trip ------------------------------- */

describe("a view survives the round trip through a URL", () => {
  it("reconstructs filters, columns, sort and density exactly", () => {
    const original = {
      filters: [
        { key: "status", op: "in", value: ["open", "won"] },
        // Deliberately full of the characters the encoding escapes.
        { key: "city", op: "contains", value: "Gurgaon ~ West: A|B \\ C" },
        { key: "createdAt", op: "between", value: ["2026-01-01", "2026-03-31"] },
        { key: "value", op: "gte", value: "5000" },
        { key: "city", op: "notEmpty" },
      ] as FilterClause[],
      columns: ["name", "city", "value", "createdAt"],
      sort: [
        { key: "createdAt", direction: "desc" },
        { key: "name", direction: "asc" },
      ] as MultiSortState,
      density: "compact" as const,
    };

    const query = viewQuery(original);
    expect(query.sort).toBe("-createdAt,name");
    expect(query.cols).toBe("name,city,value,createdAt");

    expect(viewFromQuery(query, PARSE)).toEqual(original);
  });

  it("round-trips the default density, which the URL leaves out", () => {
    const original = {
      filters: [{ key: "status", op: "is", value: "won" }] as FilterClause[],
      columns: [],
      sort: [] as MultiSortState,
      density: "cozy" as const,
    };

    const query = viewQuery(original);
    // An untouched view produces the shortest link, so two people comparing
    // URLs do not see a difference neither of them created.
    expect(query.density).toBeUndefined();
    expect(query.cols).toBeUndefined();
    expect(query.sort).toBeUndefined();

    expect(viewFromQuery(query, PARSE)).toEqual(original);
  });

  it("drops a clause naming a column the surface no longer exposes", () => {
    const query = viewQuery({
      filters: [
        { key: "status", op: "is", value: "open" },
        { key: "secretInternalScore", op: "gt", value: "9" },
      ] as FilterClause[],
      columns: ["name", "secretInternalScore"],
      sort: [{ key: "name", direction: "asc" }],
      density: "cozy",
    });

    const narrowed = { fields: [FIELDS[0]!], sortableKeys: [] as string[] };
    const back = viewFromQuery(query, narrowed);

    // Degrades to fewer filters rather than erroring, and can never widen past
    // what the surface published.
    expect(back.filters).toEqual([{ key: "status", op: "is", value: "open" }]);
    expect(back.sort).toEqual([]);
  });

  it("builds a tab link that carries the whole state and the view id", async () => {
    const view = (await listViews({ surface: "leads" })).find((row) => row.name === "Team queue")!;
    const href = viewHref("/admin/leads", view);

    expect(href.startsWith("/admin/leads?")).toBe(true);
    expect(href).toContain(`view=${view.id}`);
    expect(href).toContain("f=status%3Ais%3Aopen");
    expect(href).toContain("sort=-createdAt");
    // The default density is not written into the URL.
    expect(href).not.toContain("density=");
  });

  it("reads the active view id out of the URL and nowhere else", () => {
    expect(activeViewIdFrom({ view: "v-1" })).toBe("v-1");
    expect(activeViewIdFrom(new URLSearchParams("view=v-2&page=3"))).toBe("v-2");
    expect(activeViewIdFrom({ view: "  " })).toBeNull();
    expect(activeViewIdFrom({})).toBeNull();
  });
});

/* ------------------------------- visibility ------------------------------- */

describe("visibility", () => {
  it("shows a teammate a shared view and hides an unshared one", async () => {
    signedInStaffId = "staff-dev";
    const visible = await listViews({ surface: "leads" });

    expect(visible.map((view) => view.name)).toEqual(["Team queue"]);
    expect(visible[0]!.mine).toBe(false);
    expect(visible[0]!.ownerLabel).toBe("Asha Rao");
  });

  it("hides a shared view from someone on a different team", async () => {
    signedInStaffId = "staff-mo";
    expect(await listViews({ surface: "leads" })).toEqual([]);
  });

  it("shows the owner both of their own views, and only for this table", async () => {
    const visible = await listViews({ surface: "leads" });
    expect(visible.map((view) => view.name)).toEqual(["My drafts", "Team queue"]);
    expect(visible.every((view) => view.mine)).toBe(true);
    expect(visible.every((view) => view.ownerLabel === null)).toBe(true);
  });

  it("applies the same rule to a single read", async () => {
    const mine = (await listViews({ surface: "leads" })).find((view) => view.name === "My drafts")!;

    signedInStaffId = "staff-dev";
    expect(await getView(mine.id)).toBeNull();

    signedInStaffId = "staff-mo";
    expect(await getView(mine.id)).toBeNull();
  });

  it("falls back to the username when the owner has no full name on file", async () => {
    signedInStaffId = "staff-mo";
    await createView({ surface: "payments", name: "Mo's reconciliation", shared: true });
    // Asha joins the money team, so Mo's shared view reaches her.
    teams.push({ staffId: "staff-asha", teamId: "team-money", leftAt: null });

    signedInStaffId = "staff-asha";
    const seen = (await listViews({ surface: "payments" })).find((view) => view.ownerLabel !== null);
    expect(seen?.name).toBe("Mo's reconciliation");
    expect(seen?.ownerLabel).toBe("mo");
  });

  it("stops seeing a shared view once the membership has ended", async () => {
    const shared = (await listViews({ surface: "leads" })).find((view) => view.name === "Team queue")!;

    signedInStaffId = "staff-dev";
    expect(await getView(shared.id)).not.toBeNull();

    // Leaving a team ends the membership rather than deleting it, so the
    // visibility rule has to read `leftAt` and not merely the row's existence.
    teams.find((team) => team.staffId === "staff-dev")!.leftAt = new Date("2026-02-01T00:00:00.000Z");
    expect(await getView(shared.id)).toBeNull();
  });

  it("treats an owner with no team as sharing with nobody but themselves", () => {
    const orphan = { staffId: "staff-x", shared: true, ownerTeamIds: [] as string[] };
    expect(canSeeView(orphan, { staffId: "staff-x", teamIds: [] })).toBe(true);
    expect(canSeeView(orphan, { staffId: "staff-y", teamIds: ["team-demand"] })).toBe(false);
  });

  it("never lets a non-owner edit", () => {
    const view = { staffId: "staff-asha" };
    expect(canEditView(view, { staffId: "staff-asha", teamIds: [] })).toBe(true);
    expect(canEditView(view, { staffId: "staff-dev", teamIds: ["team-demand"] })).toBe(false);
  });
});

/* --------------------------------- writes --------------------------------- */

describe("only the owner may edit", () => {
  it("refuses a teammate's rename and names who to ask", async () => {
    const shared = (await listViews({ surface: "leads" })).find((view) => view.name === "Team queue")!;

    signedInStaffId = "staff-dev";
    await expect(updateView({ id: shared.id, name: "Renamed by Dev" })).rejects.toThrow(SavedViewError);
    await expect(updateView({ id: shared.id, name: "Renamed by Dev" })).rejects.toThrow(/Asha Rao[\s\S]*Duplicate/);

    // And the row is untouched.
    expect(rows.find((row) => row.id === shared.id)!.name).toBe("Team queue");
  });

  it("refuses a teammate's pin, share and delete too", async () => {
    const shared = (await listViews({ surface: "leads" })).find((view) => view.name === "Team queue")!;

    signedInStaffId = "staff-dev";
    await expect(setPinned({ id: shared.id, pinned: true })).rejects.toThrow(SavedViewError);
    await expect(setShared({ id: shared.id, shared: false })).rejects.toThrow(SavedViewError);
    await expect(
      deleteView({ id: shared.id, reason: "Tidying up the strip for everyone." }),
    ).rejects.toThrow(/only they can delete it/);

    expect(rows.find((row) => row.id === shared.id)).toBeDefined();
  });

  it("lets a teammate duplicate it instead, into a private copy of their own", async () => {
    const shared = (await listViews({ surface: "leads" })).find((view) => view.name === "Team queue")!;

    signedInStaffId = "staff-dev";
    const copy = await duplicateView({ id: shared.id, name: "Dev's queue" });

    expect(copy.staffId).toBe("staff-dev");
    expect(copy.mine).toBe(true);
    expect(copy.name).toBe("Dev's queue");
    expect(copy.filters).toEqual([{ key: "status", op: "is", value: "open" }]);
    // A copy must not re-publish its source under a new owner.
    expect(copy.shared).toBe(false);
    expect(copy.pinned).toBe(false);
    // The work-queue nature is what made it worth copying, so that is kept.
    expect(copy.workOrder).toBe(true);
    // The original is untouched.
    expect(rows.find((row) => row.id === shared.id)!.shared).toBe(true);
  });

  it("refuses to duplicate something the caller cannot even see", async () => {
    const mine = (await listViews({ surface: "leads" })).find((view) => view.name === "My drafts")!;
    signedInStaffId = "staff-mo";
    await expect(duplicateView({ id: mine.id })).rejects.toThrow(/no longer exists/);
  });

  it("lets the owner update, pin, share and delete", async () => {
    const mine = (await listViews({ surface: "leads" })).find((view) => view.name === "My drafts")!;

    const renamed = await updateView({ id: mine.id, name: "My drafts (Delhi)" });
    expect(renamed.name).toBe("My drafts (Delhi)");

    expect((await setPinned({ id: mine.id, pinned: true })).pinned).toBe(true);
    expect((await setShared({ id: mine.id, shared: true })).shared).toBe(true);

    await deleteView({ id: mine.id, reason: "Superseded by the team queue." });
    expect(rows.find((row) => row.id === mine.id)).toBeUndefined();
  });
});

describe("a name collision is refused readably", () => {
  it("names the clash instead of leaking the unique constraint", async () => {
    await expect(createView({ surface: "leads", name: "My drafts" })).rejects.toThrow(SavedViewError);
    await expect(createView({ surface: "leads", name: "My drafts" })).rejects.toThrow(
      /already have a view called "My drafts" on this table/,
    );
    // Nothing was written.
    expect(rows.filter((row) => row.name === "My drafts")).toHaveLength(1);
  });

  it("refuses a rename onto a name already used on the same table", async () => {
    const mine = (await listViews({ surface: "leads" })).find((view) => view.name === "My drafts")!;
    await expect(updateView({ id: mine.id, name: "Team queue" })).rejects.toThrow(
      /already have a view called "Team queue"/,
    );
    expect(rows.find((row) => row.id === mine.id)!.name).toBe("My drafts");
  });

  it("allows the same name on a different table, and for a different person", async () => {
    await expect(createView({ surface: "payments", name: "My drafts" })).resolves.toMatchObject({
      name: "My drafts",
      surface: "payments",
    });

    signedInStaffId = "staff-dev";
    await expect(createView({ surface: "leads", name: "My drafts" })).resolves.toMatchObject({
      staffId: "staff-dev",
    });
  });

  it("refuses an empty or over-long name", async () => {
    await expect(createView({ surface: "leads", name: "   " })).rejects.toThrow(/Give the view a name/);
    await expect(createView({ surface: "leads", name: "x".repeat(61) })).rejects.toThrow(
      /60 characters or fewer/,
    );
  });

  it("lets a rename keep the same name without tripping its own row", async () => {
    const mine = (await listViews({ surface: "leads" })).find((view) => view.name === "My drafts")!;
    await expect(updateView({ id: mine.id, name: "My drafts", pinned: true })).resolves.toMatchObject({
      name: "My drafts",
      pinned: true,
    });
  });
});

describe("what reaches the database", () => {
  it("records every write in the audit trail, with the reason", async () => {
    auditRows.length = 0;
    const created = await createView({ surface: "leads", name: "Audited" });
    expect(auditRows.at(-1)).toMatchObject({ action: "view.create", entityType: "SavedView" });
    // The id is generated before the insert so the audit row can name it.
    expect(auditRows.at(-1)!.entityId).toBe(created.id);

    await deleteView({ id: created.id, reason: "Created only to check the trail." });
    const last = auditRows.at(-1)!;
    expect(last).toMatchObject({ action: "view.delete", entityId: created.id });
    expect((last.metadata as { reason?: string }).reason).toBe("Created only to check the trail.");
  });

  it("refuses a delete without a reason long enough to explain it", async () => {
    const mine = (await listViews({ surface: "leads" })).find((view) => view.name === "My drafts")!;
    await expect(deleteView({ id: mine.id, reason: "oops" })).rejects.toThrow(/at least 8 characters/);
    expect(rows.find((row) => row.id === mine.id)).toBeDefined();
  });

  it("stores only well-formed clauses and column keys", () => {
    expect(
      sanitiseClauses([
        { key: "city", op: "is", value: "Delhi" },
        { key: "city", op: "nonsense", value: "Delhi" },
        { key: "", op: "is", value: "x" },
        { key: "city", op: "in", value: [1, "Delhi"] },
        { key: "city", op: "is", value: { nested: true } },
        "not an object",
      ]),
    ).toEqual([
      { key: "city", op: "is", value: "Delhi" },
      { key: "city", op: "in", value: ["Delhi"] },
    ]);

    expect(sanitiseColumns(["name", "name", "a b", "ok.key", 7, "x".repeat(80)])).toEqual([
      "name",
      "ok.key",
    ]);
  });

  it("appends a new view to the end of this person's strip", async () => {
    const added = await createView({ surface: "leads", name: "Third" });
    expect(added.position).toBe(2);
  });

  it("reorders only the caller's own views", async () => {
    const mine = await listViews({ surface: "leads" });
    const ids = mine.map((view) => view.id);

    signedInStaffId = "staff-dev";
    const devCopy = await duplicateView({ id: ids[1]!, name: "Dev copy" });

    // Dev drags their copy above Asha's shared view. Asha's row must not move.
    const ashaPositionBefore = rows.find((row) => row.id === ids[1]!)!.position;
    const moved = await reorderViews({ ids: [devCopy.id, ids[1]!] });

    expect(moved).toBe(1);
    expect(rows.find((row) => row.id === devCopy.id)!.position).toBe(0);
    expect(rows.find((row) => row.id === ids[1]!)!.position).toBe(ashaPositionBefore);
  });
});

/**
 * A lead's value is `money.view` on the demand surface. A view filtering on it
 * would be counted as stored by a scheduled report, and carried in every
 * teammate's tab link, so it must not get in for someone without the capability.
 */
describe("a money field cannot be smuggled into a view", () => {
  const overValue: FilterClause[] = [
    { key: "value", op: "gt", value: "50000" },
    { key: "stage", op: "is", value: "new" },
  ];
  const stageOnly = [{ key: "stage", op: "is", value: "new" }];
  const stored = (id: string) => rows.find((row) => row.id === id)!;

  it("is not stored, on create or update, for someone without money.view", async () => {
    const view = await createView({ surface: "demand", name: "Big leads", filters: overValue, sort: "-value,createdAt" });
    expect(stored(view.id).filters).toEqual(stageOnly);
    expect(stored(view.id).sort).toBe("createdAt");

    await updateView({ id: view.id, filters: overValue, sort: "-value" });
    expect(stored(view.id).filters).toEqual(stageOnly);
    expect(stored(view.id).sort).toBeNull();
  });

  it("is stored for money.view, and left out of a teammate's tab link when they lack it", async () => {
    signedInCapabilities = new Set(["money.view"]);
    const view = await createView({ surface: "demand", name: "Big leads", filters: overValue, sort: "-value", shared: true });
    expect(stored(view.id).filters).toEqual(overValue);
    expect(view.sort).toBe("-value");

    signedInStaffId = "staff-dev";
    signedInCapabilities = new Set();
    const seen = (await listViews({ surface: "demand" })).find((row) => row.id === view.id)!;
    expect(seen.filters).toEqual(stageOnly);
    expect(seen.sort).toBeNull();
    expect(viewHref("/admin/demand", seen)).not.toContain("value");
  });
});

describe("the pre-migration window", () => {
  it("returns no views rather than taking the surface down", async () => {
    const missingTable = Object.assign(new Error("relation does not exist"), { code: "P2021" });
    savedViewDelegate.findMany.mockRejectedValueOnce(missingTable);

    // A gate reading an unmigrated table 500s every page that renders it; the
    // strip has to degrade to empty instead.
    expect(await listViews({ surface: "leads" })).toEqual([]);
  });

  it("explains itself rather than throwing a Prisma code on a write", async () => {
    const missingTable = Object.assign(new Error("relation does not exist"), { code: "P2021" });
    savedViewDelegate.findFirst.mockRejectedValueOnce(missingTable);

    await expect(createView({ surface: "leads", name: "Too early" })).rejects.toThrow(
      /migration has not been run/,
    );
  });
});
