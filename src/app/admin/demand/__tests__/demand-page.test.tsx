import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The demand desk, RENDERED.
 *
 * A typecheck proves the page compiles; it proves nothing about whether it
 * draws. This console has no dev server in CI, and two pages shipped broken
 * earlier in this rebuild — one throwing on every open, one fetching a backend
 * that no longer existed — both found by a human looking at a screen rather
 * than by a test. So the page is rendered here and asserted on its markup.
 *
 * Four properties no other test can reach:
 *
 *   1. **A breach paints the row.** Stamping breaches instead of deriving them
 *      is only worth it if the stamp reaches the spine.
 *   2. **Contact details are absent, not hidden,** for a viewer without the
 *      capability. CSS masking would pass a visual check and fail this.
 *   3. **The reveal control names the record that actually holds the value.**
 *      `Lead.sourceId` points at four tables; one wrong `subjectType` is a
 *      button that renders, takes a typed reason, and is then refused.
 *   4. **A missing table degrades to a message,** not a 500 — the Phase 4
 *      migration has not run everywhere.
 */

const h = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  contactLeadFindMany: vi.fn(),
  tutorFindMany: vi.fn(),
  jobApplicationFindMany: vi.fn(),
  demoRequestFindMany: vi.fn(),
  staffFindMany: vi.fn(),
  savedViewFindMany: vi.fn(),
  teamMemberFindMany: vi.fn(),
  nextLeadId: vi.fn(),
  showContact: vi.fn(),
  viewer: {} as Record<string, unknown>,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    lead: { findMany: h.findMany, count: h.count },
    contactLead: { findMany: h.contactLeadFindMany },
    tutor: { findMany: h.tutorFindMany },
    jobApplication: { findMany: h.jobApplicationFindMany },
    demoRequest: { findMany: h.demoRequestFindMany },
    staffMember: { findMany: h.staffFindMany },
    // The desk's queues are saved views, so the page now lists them. Read
    // through the real `listViews`, which also needs team membership.
    savedView: { findMany: h.savedViewFindMany },
    teamMember: { findMany: h.teamMemberFindMany },
  },
}));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  // The desk reads `staffId` to decide whether a row is already yours.
  // `scopes: []` is an unscoped viewer: the desk narrows by territory now.
  // `capabilities` decides whether lead value (money) is drawn at all.
  requireCapability: vi.fn(async () => h.viewer),
  // Saved views belong to a StaffMember; the tab strip hides "save" without
  // one. Must be present even though the page tolerates it failing — vitest
  // throws on reading an export a mock does not declare, which no `.catch` sees.
  getStaffContext: vi.fn(async () => ({ staffId: "viewer-1" })),
  canSeeContactDetails: h.showContact,
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

/**
 * `renderToString` mounts no app router, so every client component that calls
 * `useRouter` throws "invariant expected app router to be mounted" — the
 * filter sheet, the group menu, the column picker and the sort headers.
 *
 * Mocked at the router rather than component by component: stubbing each
 * control would also stub the parts of the page under test, and a new control
 * added to the toolbar later would fail here for a reason that is not a bug.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
  usePathname: () => "/admin/demand",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));

/**
 * The row and work-order controls are client components whose server actions
 * reach Prisma. Stubbed because their behaviour belongs to lead-actions, not
 * to whether this page draws; `nextLeadId` is stubbed for the same reason.
 */
vi.mock("@/app/admin/_lib/lead-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/admin/_lib/lead-actions")>()),
  nextLeadId: h.nextLeadId,
}));

const pageModule = await import("../page");
const Page = pageModule.default;
const { revealSubject } = await import("../subject");

/** React writes `<!-- -->` between adjacent text children. */
async function render(query: Record<string, string> = {}): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve(query) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

const OWNER = {
  id: "staff-1",
  user: { username: "asha", firstName: "Asha", lastName: "R" },
};

function lead(overrides: Record<string, unknown> = {}) {
  return {
    id: "lead-1",
    sourceType: "ContactLead",
    sourceId: "cl-1",
    stage: "new",
    source: "/contact/",
    subject: "Physics",
    curriculum: "IB",
    city: "Gurgaon",
    value: null,
    currency: "INR",
    slaDueAt: null,
    firstResponseAt: null,
    slaBreachedAt: null,
    closedAt: null,
    createdAt: new Date("2026-11-10T09:00:00"),
    owner: OWNER,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.viewer = { staffId: "viewer-1", scopes: [], capabilities: new Set(["leads.view", "leads.manage", "money.view"]) };
  h.showContact.mockResolvedValue(false);
  h.count.mockResolvedValue(0);
  h.findMany.mockResolvedValue([lead()]);
  h.contactLeadFindMany.mockResolvedValue([
    { id: "cl-1", name: "Priya Menon", email: "priya@example.com", phone: "+919876543210" },
  ]);
  h.tutorFindMany.mockResolvedValue([]);
  h.jobApplicationFindMany.mockResolvedValue([]);
  h.demoRequestFindMany.mockResolvedValue([]);
  h.staffFindMany.mockResolvedValue([
    { id: "viewer-1", user: { username: "asha", firstName: "Asha", lastName: "R" } },
  ]);
  h.savedViewFindMany.mockResolvedValue([]);
  h.teamMemberFindMany.mockResolvedValue([]);
  h.nextLeadId.mockResolvedValue("lead-1");
});

describe("the demand desk renders", () => {
  it("draws the queue with its heading and metrics", async () => {
    const html = await render();
    expect(html).toContain("Demand desk");
    expect(html).toContain("Unassigned");
    expect(html).toContain("Breached");
    expect(html).toContain("Priya Menon");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("NaN");
  });

  it("names the intake table in words, not as a model name", async () => {
    const html = await render();
    expect(html).toContain("Contact form");
  });

  it("shows the next action, flags it overdue, and offers both edits on an open lead", async () => {
    h.findMany.mockResolvedValue([
      lead({ value: { toString: () => "45000" }, nextActionAt: new Date("2026-01-01T00:00:00Z") }),
    ]);
    const html = await render();
    expect(html).toContain("Next action");
    expect(html).toContain("Overdue");
    expect(html).toContain("Edit value");
    expect(html).toContain('value="45000"');
    expect(html).toContain("Next action due");
    expect(h.findMany.mock.calls[0]![0].select).toMatchObject({ nextActionAt: true, value: true });
  });

  it("shows an unassigned lead as unassigned rather than blank", async () => {
    h.findMany.mockResolvedValue([lead({ owner: null })]);
    const html = await render();
    // A blank owner cell reads as a rendering bug; the word is the point.
    expect(html).toContain("Unassigned");
  });

  it("explains itself when the queue is empty", async () => {
    h.findMany.mockResolvedValue([]);
    const html = await render();
    expect(html).toContain("Nothing waiting");
  });

  it("degrades to a message when the migration has not run", async () => {
    const missing = Object.assign(new Error("relation does not exist"), { code: "P2021" });
    h.findMany.mockRejectedValue(missing);
    const html = await render();
    expect(html).toContain("not available on this environment");
    expect(html).toContain("Phase 4 migration");
  });
});

describe("the SLA clock reaches the page", () => {
  it("marks a stamped breach", async () => {
    h.findMany.mockResolvedValue([
      lead({ slaBreachedAt: new Date("2026-11-10T10:00:00"), slaDueAt: new Date("2026-11-10T09:30:00") }),
    ]);
    const html = await render();
    expect(html).toContain("Breached");
    // The spine is what makes a breach visible at a glance.
    expect(html).toContain('data-state="danger"');
  });

  it("marks an answered lead as answered and stops showing a countdown", async () => {
    h.findMany.mockResolvedValue([
      lead({ slaDueAt: new Date("2026-11-10T09:30:00"), firstResponseAt: new Date("2026-11-10T09:10:00") }),
    ]);
    const html = await render();
    expect(html).toContain("Answered");
    expect(html).not.toMatch(/\d+m left/);
  });

  it("shows no clock rather than a false zero when there is no policy", async () => {
    h.findMany.mockResolvedValue([lead({ slaDueAt: null })]);
    const html = await render();
    // Scoped to the row's own cell: "Breached" is also a metric label above
    // the table, and asserting over the whole page would pass or fail for a
    // reason that has nothing to do with this row's clock.
    expect(html).toContain('data-label="Clock">—<');
    expect(html).not.toMatch(/\d+m left/);
  });
});

describe("contact details", () => {
  it("are absent from the source, not merely hidden, for a masked viewer", async () => {
    const html = await render();
    expect(html).not.toContain("priya@example.com");
    expect(html).not.toContain("+919876543210");
    expect(html.toLowerCase()).toContain(">reveal<");
  });

  it("are shown in full to someone who may read them", async () => {
    h.showContact.mockResolvedValue(true);
    const html = await render();
    expect(html).toContain("priya@example.com");
    expect(html).toContain("+919876543210");
  });

  /**
   * Asserted on the mapping rather than the markup.
   *
   * `RevealField` renders a button and hands the subject to a dialog opened on
   * click, so the subjectType never appears in the server HTML. The decision
   * is still the security-relevant one — a wrong value is a button that takes
   * a typed reason and is then refused — so it is exported and checked here.
   */
  it("resolves each intake table to the record that actually holds the value", () => {
    expect(revealSubject({ sourceType: "ContactLead", sourceId: "cl-1" })).toEqual({ type: "lead", id: "cl-1" });
    expect(revealSubject({ sourceType: "Tutor", sourceId: "t-9" })).toEqual({ type: "tutor", id: "t-9" });
    expect(revealSubject({ sourceType: "JobApplication", sourceId: "ja-2" })).toEqual({
      type: "jobApplication",
      id: "ja-2",
    });
  });

  it("resolves to nothing for an intake table holding no contact columns", () => {
    // DemoRequest stores studentId/tutorId only. Null means "mask it, offer no
    // control", which is honest; a control the server always refuses is not.
    expect(revealSubject({ sourceType: "DemoRequest", sourceId: "dr-1" })).toBeNull();
    expect(revealSubject({ sourceType: "SomethingNew", sourceId: "x" })).toBeNull();
  });

  it("names only allow-listed subject types", async () => {
    const { revealableFields } = await import("@/app/admin/_lib/reveal-actions");
    for (const sourceType of ["ContactLead", "Tutor", "JobApplication"]) {
      const subject = revealSubject({ sourceType, sourceId: "x" })!;
      // The server resolves this string to one table. An unknown one returns
      // no fields, which is how a dead button would slip through.
      expect(await revealableFields(subject.type), `${sourceType} -> ${subject.type}`).not.toEqual([]);
    }
  });

  /**
   * The "Who" column is the one place a contact detail can arrive without
   * going through the masking: `attachPeople` falls back to the email address
   * when the intake row holds no name, and a student's first/last name are
   * both nullable. Masking the Email column while printing the same address
   * one cell to its left makes the audited reveal control decoration.
   */
  it("masks the name too when the name IS the email address", async () => {
    h.findMany.mockResolvedValue([lead({ sourceType: "DemoRequest", sourceId: "dr-1" })]);
    h.contactLeadFindMany.mockResolvedValue([]);
    h.demoRequestFindMany.mockResolvedValue([
      { id: "dr-1", student: { email: "kid@example.com", firstName: null, lastName: null } },
    ]);

    const html = await render();

    expect(html).not.toContain("kid@example.com");
  });

  it("offers no reveal control where no allow-listed record holds the value", async () => {
    h.findMany.mockResolvedValue([lead({ sourceType: "DemoRequest", sourceId: "dr-1" })]);
    h.contactLeadFindMany.mockResolvedValue([]);
    h.demoRequestFindMany.mockResolvedValue([
      { id: "dr-1", student: { email: "kid@example.com", firstName: "Sam", lastName: "P" } },
    ]);

    const html = await render();

    expect(html).toContain("Sam P");
    expect(html).not.toContain("kid@example.com");
    expect(html.toLowerCase()).not.toContain(">reveal<");
  });
});

describe("the query string cannot widen the query", () => {
  it("drops a filter naming a column the surface never published", async () => {
    await render({ f: "passwordHash:contains:x~stage:is:new" });
    expect(h.findMany.mock.calls[0]![0].where).toEqual({ AND: [{ stage: "new" }] });
  });

  it("refuses a sort key that is not in the allow-list", async () => {
    await render({ sort: "-passwordHash,stage" });
    expect(h.findMany.mock.calls[0]![0].orderBy).toEqual([{ stage: "asc" }]);
  });

  it("defaults to oldest first, because the queue is what is most at risk", async () => {
    await render();
    expect(h.findMany.mock.calls[0]![0].orderBy).toEqual([{ createdAt: "asc" }]);
  });

  it("never selects a secret column", async () => {
    await render();
    const select = JSON.stringify(h.findMany.mock.calls[0]![0].select);
    expect(select).not.toMatch(/passwordHash|secret|token/i);
  });
});

describe("resolving the person behind each lead", () => {
  it("batches one query per intake table, not one per row", async () => {
    h.findMany.mockResolvedValue([
      lead({ id: "l1", sourceId: "cl-1" }),
      lead({ id: "l2", sourceId: "cl-2" }),
      lead({ id: "l3", sourceId: "cl-3" }),
    ]);
    h.contactLeadFindMany.mockResolvedValue([
      { id: "cl-1", name: "A", email: null, phone: null },
      { id: "cl-2", name: "B", email: null, phone: null },
      { id: "cl-3", name: "C", email: null, phone: null },
    ]);

    await render();

    expect(h.contactLeadFindMany).toHaveBeenCalledTimes(1);
    expect(h.contactLeadFindMany.mock.calls[0]![0].where.id.in).toEqual(["cl-1", "cl-2", "cl-3"]);
  });

  it("still renders the row when the intake row has gone", async () => {
    // A deleted contact row must not blank the queue: stage, owner and clock
    // are the part this page exists for.
    h.contactLeadFindMany.mockResolvedValue([]);
    const html = await render();
    expect(html).toContain("Unknown");
    expect(html).toContain("Contact form");
  });

  it("survives one intake table being unavailable", async () => {
    h.contactLeadFindMany.mockRejectedValue(new Error("relation does not exist"));
    const html = await render();
    expect(html).toContain("Contact form");
    expect(html).not.toContain("undefined");
  });
});

/**
 * A lead's value is money: without `money.view` it never reaches the browser,
 * and it cannot be reached sideways through a filter or a sort either.
 */
describe("lead value", () => {
  beforeEach(() => {
    h.viewer = { staffId: "viewer-1", scopes: [], capabilities: new Set(["leads.view", "leads.manage"]) };
    h.findMany.mockResolvedValue([lead({ value: { toString: () => "45000" } })]);
  });

  it("is neither selected nor drawn without money.view", async () => {
    const html = await render();
    expect(h.findMany.mock.calls[0]![0].select.value).toBe(false);
    expect(html).not.toContain("45000");
    expect(html).not.toContain("45,000");
    expect(html).not.toContain("Edit value");
    expect(html).not.toContain(">Value<");
  });

  it("cannot be filtered or sorted on without money.view", async () => {
    await render({ f: "value:gt:40000~stage:is:new", sort: "-value,stage" });
    expect(h.findMany.mock.calls[0]![0].where).toEqual({ AND: [{ stage: "new" }] });
    expect(h.findMany.mock.calls[0]![0].orderBy).toEqual([{ stage: "asc" }]);
  });

  it("is drawn, editable and sortable with money.view", async () => {
    h.viewer = { ...h.viewer, capabilities: new Set(["leads.view", "leads.manage", "money.view"]) };
    const html = await render({ sort: "-value" });
    expect(html).toContain("Edit value");
    expect(h.findMany.mock.calls[0]![0].orderBy).toEqual([{ value: "desc" }]);
  });

  it("can be filtered on with money.view", async () => {
    h.viewer = { ...h.viewer, capabilities: new Set(["leads.view", "leads.manage", "money.view"]) };
    await render({ f: "value:gt:40000" });
    expect(h.findMany.mock.calls[0]![0].where).toEqual({ AND: [{ value: { gt: 40000 } }] });
  });
});

/** Record reach: whose leads the desk, its counts and its rail show. */
describe("record reach", () => {
  it("shows an 'own' viewer only the leads assigned to them, in the queue and every count", async () => {
    h.viewer = { ...h.viewer, reach: { mode: "own", staffIds: ["viewer-1"], teamIds: [] } };
    await render();
    expect(h.findMany.mock.calls[0]![0].where).toEqual({ ownerId: { in: ["viewer-1"] } });
    expect(h.count).toHaveBeenCalled();
    for (const [args] of h.count.mock.calls) expect(JSON.stringify(args.where)).toContain('"ownerId":{"in":["viewer-1"]}');
  });

  it("shows a 'team' viewer their team's leads and the leads routed to their teams", async () => {
    h.viewer = { ...h.viewer, reach: { mode: "team", staffIds: ["viewer-1", "mate-1"], teamIds: ["team-1"] } };
    await render();
    expect(h.findMany.mock.calls[0]![0].where).toEqual({
      OR: [{ ownerId: { in: ["viewer-1", "mate-1"] } }, { teamId: { in: ["team-1"] } }],
    });
  });

  it("shows an 'all' viewer the whole desk", async () => {
    h.viewer = { ...h.viewer, reach: { mode: "all", staffIds: [], teamIds: [] } };
    await render();
    expect(h.findMany.mock.calls[0]![0].where).toEqual({});
  });
});
