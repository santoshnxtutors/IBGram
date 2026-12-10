/**
 * The Phase 3 people screens, RENDERED.
 *
 * A typecheck and a gate test prove nothing about whether a page draws, and
 * this console has no dev server available in CI. So every new page is rendered
 * here with `renderToString` and asserted on its actual markup — all eleven panels
 * of the 360 record, both ledgers, and every empty, failed and
 * permission-denied state.
 *
 * Three properties are asserted that no other test can reach:
 *
 *   1. **Masked PII is not merely hidden, it is absent.** The real email and
 *      phone must not appear anywhere in the page source for a viewer who may
 *      not read contact details — CSS masking would pass a visual check and
 *      fail this one.
 *   2. **The query string cannot name a column the page did not publish.** A
 *      crafted `?f=passwordHash:contains:…` or `?sort=-passwordHash` is
 *      asserted to compile to nothing.
 *   3. **A section that failed is a panel, not a page.** One broken section
 *      still leaves the other nine rendered.
 *
 * React writes `<!-- -->` between adjacent text children, so each render helper
 * strips those before asserting — otherwise every assertion on a sentence fails
 * for a reason that is not a bug.
 */
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  groupBy: vi.fn(),
  listFamilies: vi.fn(),
  loadFamily: vi.fn(),
  listConsents: vi.fn(),
  can: vi.fn(),
  showContact: vi.fn(),
  loadStudent360: vi.fn(),
  staffContext: vi.fn(async (): Promise<unknown> => null),
  accountState: vi.fn(async () => ({
    tutorId: null,
    userId: "u-1",
    personLabel: "this account",
    status: null,
    deletedAt: null,
    daysRemaining: null,
    lapsedOn: null,
    activeSessions: 2,
    canEdit: false,
    canManageAccess: false,
  })),
}));

vi.mock("@/lib/db", () => ({
  prisma: { studentProfile: { findMany: h.findMany, count: h.count, groupBy: h.groupBy } },
}));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ scopes: [] })),
  // The merge panel is for owners and leads; a null context hides it.
  getStaffContext: h.staffContext,
  can: h.can,
  canSeeContactDetails: h.showContact,
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));
vi.mock("@/app/admin/_lib/bulk-actions", () => ({ bulkActionsForSurface: vi.fn(async () => []) }));
// The account strip's state is account-control's to test; the record only places it.
vi.mock("@/app/admin/_lib/account-control", () => ({ accountControlState: h.accountState }));
vi.mock("@/app/admin/_lib/account-actions", () => ({
  eraseAccountAction: vi.fn(),
  forceSignOutAction: vi.fn(),
  pauseAccountAction: vi.fn(),
  restoreTutorAction: vi.fn(),
  resumeAccountAction: vi.fn(),
  softDeleteTutorAction: vi.fn(),
}));
// renderToString cannot render an async server component, so the saved-view
// strip (which queries) is stubbed. Its behaviour is not this page's.
vi.mock("@/app/admin/students/StudentsViewTabs", () => ({
  StudentsViewTabs: () => <div id="viewtabs" />,
}));
vi.mock("@/app/admin/_ui/SurfaceViewTabs", () => ({
  SurfaceViewTabs: ({ filters }: { filters: string | null }) => (
    <div id="surface-viewtabs" data-filters={filters ?? ""} />
  ),
}));
vi.mock("@/app/admin/_lib/student-360", async () => {
  const real = await vi.importActual<typeof import("@/app/admin/_lib/student-360")>(
    "@/app/admin/_lib/student-360",
  );
  return { isSectionError: real.isSectionError, loadStudent360: h.loadStudent360 };
});
// The real vocabulary, the mocked queries: `consentLabel` and `roleLabel` are
// pure and are what the panels render, so stubbing them would test the stub.
vi.mock("@/app/admin/_lib/families", async () => {
  const real = await vi.importActual<typeof import("@/app/admin/_lib/families")>(
    "@/app/admin/_lib/families",
  );
  return {
    FAMILY_ROLES: real.FAMILY_ROLES,
    CONSENT_KINDS: real.CONSENT_KINDS,
    consentLabel: real.consentLabel,
    roleLabel: real.roleLabel,
    listFamilies: h.listFamilies,
    loadFamily: h.loadFamily,
    listConsents: h.listConsents,
  };
});
vi.mock("@/app/admin/_lib/family-actions", () => ({
  createFamilyAction: vi.fn(),
  addFamilyMemberAction: vi.fn(),
  removeFamilyMemberAction: vi.fn(),
  setPrimaryContactAction: vi.fn(),
  inviteParentAction: vi.fn(),
  recordConsentAction: vi.fn(),
  revokeConsentAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => {
    throw Object.assign(new Error("nf"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  },
  usePathname: () => "/admin/students",
  useSearchParams: () => new URLSearchParams(),
}));

import StudentsPage from "@/app/admin/students/page";
import FamiliesPage from "@/app/admin/families/page";
import StudentRecordPage from "@/app/admin/students/[id]/page";
import { FamilyDetail, NewFamilyButton } from "@/app/admin/families/FamiliesClient";

function studentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "sp-1",
    userId: "u-1",
    phone: "+919876543210",
    parentName: "Priya Menon",
    curriculum: "IB",
    grade: "IB DP Year 1",
    school: "Pathways",
    subjects: ["Physics", "Maths"],
    city: "Gurgaon",
    learningModes: ["online"],
    status: "new",
    createdAt: new Date("2026-01-01"),
    user: {
      id: "u-1",
      email: "arjun@gmail.com",
      username: "arjun",
      firstName: "Arjun",
      lastName: "Menon",
      deletedAt: null,
    },
    ...overrides,
  };
}

async function renderStudents(query: Record<string, string> = {}) {
  const element = await StudentsPage({ searchParams: Promise.resolve(query) });
  return renderToString(element as React.ReactElement).replaceAll("<!-- -->", "");
}

async function renderFamilies(query: Record<string, string> = {}) {
  const element = await FamiliesPage({ searchParams: Promise.resolve(query) });
  return renderToString(element as React.ReactElement).replaceAll("<!-- -->", "");
}

beforeEach(() => {
  vi.clearAllMocks();
  h.can.mockResolvedValue(true);
  h.showContact.mockResolvedValue(false);
  h.findMany.mockResolvedValue([studentRow()]);
  h.count.mockResolvedValue(1);
  h.groupBy.mockResolvedValue([
    { status: "new", _count: { _all: 3 } },
    { status: "matched", _count: { _all: 2 } },
  ]);
  h.listFamilies.mockResolvedValue({ rows: [], total: 0 });
  h.loadFamily.mockResolvedValue(null);
  h.listConsents.mockResolvedValue([]);
  h.staffContext.mockResolvedValue(null);
});

describe("students ledger", () => {
  it("renders a row with masked contact details and a link to the 360 record", async () => {
    const html = await renderStudents();
    expect(html).toContain("Students");
    expect(html).toContain("Arjun Menon");
    expect(html).toContain("IB DP Year 1");
    expect(html).toContain("Physics, Maths");
    // A row opens the inspector; the panel links on to the 360 record.
    expect(html).toContain("/admin/students?inspect=sp-1");
    // The real contact details must not be in the page source.
    expect(html).not.toContain("arjun@gmail.com");
    expect(html).not.toContain("919876543210");
    expect(html).toContain("@gmail.com"); // the mask keeps the domain
    // The metric rail counts come from the groupBy, not from the page of rows.
    expect(html).toContain("All students");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("undefined");
  });

  it("shows real contact details to an owner", async () => {
    h.showContact.mockResolvedValue(true);
    const html = await renderStudents();
    expect(html).toContain("arjun@gmail.com");
    expect(html).toContain("+919876543210");
  });

  it("compiles a filter from the query string and shows it as a chip", async () => {
    const html = await renderStudents({ f: "status:is:new~city:contains:gurgaon" });
    const where = h.findMany.mock.calls[0]![0].where;
    expect(where).toEqual({
      AND: [{ status: "new" }, { city: { contains: "gurgaon", mode: "insensitive" } }],
    });
    expect(html).toContain("Status");
    expect(html).toContain("City");
  });

  it("drops a filter naming a column the page never published", async () => {
    await renderStudents({ f: "passwordHash:contains:scrypt~goals:contains:x~status:is:new" });
    expect(h.findMany.mock.calls[0]![0].where).toEqual({ AND: [{ status: "new" }] });
  });

  /**
   * The page used to narrow every field's operators to keep `empty`/`notEmpty`
   * away from a compiler that turned them into a clause Prisma rejects. That
   * compiler is fixed, so the operators are offered — and what matters now is
   * the SHAPE each one compiles to, because the failure mode is silent: a
   * clause that is dropped widens the result set, and behind "select all
   * matching" that is a bulk write over rows nobody saw.
   *
   * Every shape below was run as a real `count()` against the live database
   * before being pinned here.
   */
  it("compiles emptiness operators to shapes Prisma accepts", async () => {
    // StudentProfile.school is String? — "not empty" means neither "" nor NULL.
    // StudentProfile.city is String (NOT NULL) — only "" can be empty, and a
    // null branch would be rejected by Prisma outright.
    await renderStudents({ f: "school:notEmpty~city:empty~status:is:new" });
    expect(h.findMany.mock.calls[0]![0].where).toEqual({
      AND: [
        { AND: [{ school: { not: "" } }, { school: { not: null } }] },
        { city: "" },
        { status: "new" },
      ],
    });
  });

  it("never compiles a null branch against a NOT NULL column", async () => {
    // `{ user: { email: null } }` is rejected by Prisma ("Unknown argument
    // `email`") because User.email is String — that shipped once and 500'd the
    // people page.
    await renderStudents({ f: "email:empty~name:empty" });
    expect(h.findMany.mock.calls[0]![0].where).toEqual({
      AND: [
        { user: { email: "" } },
        // User.firstName is String?, so this one keeps both branches.
        { OR: [{ user: { firstName: "" } }, { user: { firstName: null } }] },
      ],
    });
  });

  it("makes `empty` on a NOT NULL date unsatisfiable rather than dropping it", async () => {
    await renderStudents({ f: "createdAt:empty" });
    expect(h.findMany.mock.calls[0]![0].where).toEqual({ AND: [{ createdAt: { in: [] } }] });
  });

  it("refuses a sort key that is not in the allow-list", async () => {
    await renderStudents({ sort: "-passwordHash,status" });
    expect(h.findMany.mock.calls[0]![0].orderBy).toEqual([{ status: "asc" }]);
  });

  it("falls back to a default order with no sort", async () => {
    await renderStudents();
    // `id` last makes the default order total, which keyset paging needs.
    expect(h.findMany.mock.calls[0]![0].orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
  });

  it("forces the group key to the front of orderBy and bands the rows", async () => {
    h.findMany.mockResolvedValue([
      studentRow(),
      studentRow({ id: "sp-2", status: "matched", user: { id: "u-2", email: "b@x.com", username: "b", firstName: "Bina", lastName: "Shah", deletedAt: null } }),
    ]);
    const html = await renderStudents({ group: "status", sort: "-createdAt" });
    expect(h.findMany.mock.calls[0]![0].orderBy).toEqual([
      { status: "asc" },
      { createdAt: "desc" },
    ]);
    expect(html).toContain("New");
    expect(html).toContain("Matched");
  });

  it("refuses a group key that is not groupable", async () => {
    await renderStudents({ group: "goals" });
    // `id` last makes the default order total, which keyset paging needs.
    expect(h.findMany.mock.calls[0]![0].orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
  });

  it("clamps a wild page number instead of overflowing the offset", async () => {
    await renderStudents({ page: "99999999999" });
    expect(h.findMany.mock.calls[0]![0].skip).toBeLessThanOrEqual(1_000_000);
  });

  it("marks a soft-deleted account as danger and a new student as attention", async () => {
    h.findMany.mockResolvedValue([
      studentRow({ user: { id: "u-1", email: "a@x.com", username: "a", firstName: "A", lastName: "B", deletedAt: new Date() } }),
    ]);
    const html = await renderStudents();
    expect(html).toContain('data-state="danger"');
  });

  it("renders the empty state when nothing matches a filter", async () => {
    h.findMany.mockResolvedValue([]);
    h.count.mockResolvedValue(0);
    const html = await renderStudents({ f: "status:is:closed" });
    expect(html).toContain("No students match this filter");
  });

  it("renders a database failure instead of a blank page", async () => {
    h.findMany.mockRejectedValue(new Error("Could not reach the database server"));
    const html = await renderStudents();
    expect(html).toContain("Database not reachable");
    expect(html).toContain("Could not reach the database server");
  });

  it("says so plainly when the tables are not migrated", async () => {
    h.findMany.mockRejectedValue(Object.assign(new Error("x"), { code: "P2021" }));
    const html = await renderStudents();
    expect(html).toContain("not available on this environment yet");
  });

  it("hides the checkboxes while no bulk action is registered", async () => {
    const html = await renderStudents();
    expect(html).not.toContain("ac-ledger-check-cell");
  });
});

describe("families ledger", () => {
  const family = {
    id: "f1",
    name: "Menon household",
    notes: null,
    createdAt: new Date("2026-01-01"),
    updatedAt: new Date("2026-01-01"),
    members: [],
    current: [
      { id: "m1", userId: "u-9", role: "parent", isPrimary: true, joinedAt: new Date("2026-01-01"), leftAt: null, label: "Priya Menon", email: "p@x.com", accountStatus: "active" },
      { id: "m2", userId: "u-1", role: "student", isPrimary: false, joinedAt: new Date("2026-01-02"), leftAt: null, label: "Arjun Menon", email: null, accountStatus: "active" },
    ],
    former: [
      { id: "m3", userId: "u-8", role: "guardian", isPrimary: false, joinedAt: new Date("2025-01-01"), leftAt: new Date("2025-06-01"), label: "Ravi Menon", email: null, accountStatus: null },
    ],
    payer: { id: "m1", userId: "u-9", role: "parent", isPrimary: true, joinedAt: new Date("2026-01-01"), leftAt: null, label: "Priya Menon", email: "p@x.com", accountStatus: "active" },
    primaryOutOfSync: false,
  };

  it("shows members, who pays, and the former-member count", async () => {
    h.listFamilies.mockResolvedValue({ rows: [family], total: 1 });
    const html = await renderFamilies();
    expect(html).toContain("Menon household");
    expect(html).toContain("Priya Menon");
    expect(html).toContain("Arjun Menon");
    expect(html).toContain("Parent");
    expect(html).toContain("2 (+1 left)");
    expect(html).toContain("New family");
    expect(html).not.toContain("NaN");
  });

  it("flags a family with no payer", async () => {
    h.listFamilies.mockResolvedValue({
      rows: [{ ...family, payer: null, current: [], former: [] }],
      total: 1,
    });
    const html = await renderFamilies();
    expect(html).toContain("Nobody set");
    expect(html).toContain("With no payer set");
    expect(html).toContain('data-state="attention"');
  });

  it("opens one family from ?family= and loads only then", async () => {
    h.listFamilies.mockResolvedValue({ rows: [family], total: 1 });
    h.loadFamily.mockResolvedValue(family);
    h.listConsents.mockResolvedValue([
      { id: "c1", kind: "recording", label: "Class recording", granted: true, statement: "I agree to recording.", createdAt: new Date("2026-03-01"), revokedAt: null, subject: "Priya Menon" },
    ]);
    const html = await renderFamilies({ family: "f1" });
    expect(h.loadFamily).toHaveBeenCalledWith("f1");
    expect(html).toContain("In the family now");
    expect(html).toContain("1 former member");
    expect(html).toContain("I agree to recording.");
    expect(html).toContain("Record a consent");
  });

  it("keeps the filter and view across a name search", async () => {
    h.listFamilies.mockResolvedValue({ rows: [family], total: 1 });
    const html = await renderFamilies({ f: "name:contains:Menon", view: "view-1" });
    // A GET form submits only its own fields, so the filter rides along hidden.
    expect(html).toMatch(/<input type="hidden" name="f" value="[^"]*Menon[^"]*"/);
    expect(html).toContain('<input type="hidden" name="view" value="view-1"/>');
  });

  it("does not query one family when none is open", async () => {
    await renderFamilies();
    expect(h.loadFamily).not.toHaveBeenCalled();
    expect(h.listConsents).not.toHaveBeenCalled();
  });

  it("says the family is gone rather than rendering an empty editor", async () => {
    h.listFamilies.mockResolvedValue({ rows: [], total: 0 });
    h.loadFamily.mockResolvedValue(null);
    const html = await renderFamilies({ family: "missing" });
    expect(html).toContain("Could not open that family");
  });

  it("hides every control from somebody without families.manage", async () => {
    h.can.mockResolvedValue(false);
    h.listFamilies.mockResolvedValue({ rows: [family], total: 1 });
    h.loadFamily.mockResolvedValue(family);
    const html = await renderFamilies({ family: "f1" });
    expect(html).not.toContain("New family");
    expect(html).not.toContain("Make primary");
    expect(html).not.toContain("Record a consent");
    expect(html).toContain("Menon household");
  });

  it("searches by name through the query string", async () => {
    h.listFamilies.mockResolvedValue({ rows: [], total: 0 });
    const html = await renderFamilies({ q: "menon" });
    expect(h.listFamilies).toHaveBeenCalledWith(
      expect.objectContaining({ search: "menon" }),
    );
    expect(html).toContain("No family matches that name");
  });

  it("applies a saved view's filter and shows its tabs", async () => {
    h.listFamilies.mockResolvedValue({ rows: [], total: 0 });
    const html = await renderFamilies({ f: "primaryContactId:empty~passwordHash:contains:x", view: "v1" });
    expect(h.listFamilies).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { AND: [{ OR: [{ primaryContactId: "" }, { primaryContactId: null }] }] },
      }),
    );
    expect(html).toContain('id="surface-viewtabs"');
    expect(html).toContain("No family matches this filter");
  });

  it("saves the name search with the view as the surface's name clause", async () => {
    h.listFamilies.mockResolvedValue({ rows: [], total: 0 });
    const html = await renderFamilies({ q: "menon", f: "primaryContactId:notEmpty" });
    expect(html).toContain('data-filters="primaryContactId:notEmpty~name:contains:menon"');
  });

  it("rethrows Next's control-flow error rather than swallowing it", async () => {
    h.listFamilies.mockRejectedValue(
      Object.assign(new Error("gate"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    await expect(FamiliesPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(/gate/);
  });

  it("says so plainly when the Phase 3 tables are missing", async () => {
    h.listFamilies.mockRejectedValue(Object.assign(new Error("x"), { code: "P2021" }));
    const html = await renderFamilies();
    expect(html).toContain("migration has not been run");
  });
});

/* ------------------------------------------------------------------ */

const ok = <T,>(data: T) => ({ ok: true as const, data });
const bad = (error: string, pending = false) => ({ ok: false as const, error, pending });

function record(overrides: Record<string, unknown> = {}) {
  return {
    profileId: "sp-1",
    userId: "u-1",
    name: "Arjun Menon",
    username: "arjun",
    email: { masked: "a[dot4]@gmail.com", value: null },
    firstName: "Arjun",
    lastName: "Menon",
    deletionScheduledFor: null,
    accountStatus: "active",
    accountType: "student",
    lastLoginAt: new Date("2026-10-01"),
    createdAt: new Date("2026-01-01"),
    deletedAt: null,
    showContact: false,
    profile: ok({
      present: true,
      phone: { masked: "+91 [dot5]210", value: null },
      parentName: { masked: "Priya M.", value: null },
      curriculum: "IB",
      grade: "IB DP Year 1",
      school: "Pathways",
      subjects: ["Physics", "Maths"],
      city: "Gurgaon",
      learningModes: ["online"],
      goals: "Raise Physics to a 7",
      status: "matched",
      updatedAt: new Date("2026-09-01"),
    }),
    families: ok({
      families: [
        {
          id: "f1",
          name: "Menon household",
          notes: null,
          createdAt: new Date("2026-01-01"),
          updatedAt: new Date("2026-01-01"),
          members: [
            { id: "m1", userId: "u-9", role: "parent", isPrimary: true, joinedAt: new Date("2026-01-01"), leftAt: null, label: "Priya Menon", email: null, accountStatus: "active" },
            { id: "m2", userId: "u-1", role: "student", isPrimary: false, joinedAt: new Date("2026-01-02"), leftAt: null, label: "Arjun Menon", email: null, accountStatus: "active" },
            { id: "m3", userId: "u-8", role: "guardian", isPrimary: false, joinedAt: new Date("2025-01-01"), leftAt: new Date("2025-06-01"), label: "Ravi Menon", email: null, accountStatus: null },
          ],
          current: [],
          former: [],
          payer: null,
          primaryOutOfSync: false,
        },
      ],
      parents: [{ label: "Priya Menon", role: "parent", isPrimary: true, familyName: "Menon household", userId: "u-9" }],
      payer: { label: "Priya Menon", familyName: "Menon household" },
    }),
    demos: ok({
      rows: [
        { id: "d1", source: "request" as const, subject: "Physics", tutor: "Ajay V", tutorHref: "/admin/tutors/t1", at: new Date("2026-10-10"), status: "scheduled", notes: null },
        { id: "d2", source: "booking" as const, subject: "Maths", tutor: "Neha S", tutorHref: null, at: new Date("2026-09-10"), status: "completed", notes: "went well" },
      ],
      total: 2,
      byStatus: [{ status: "scheduled", count: 1 }],
      nextAt: new Date("2026-12-01"),
    }),
    sessions: ok({
      rows: [
        { id: "s1", source: "demo" as const, tutor: "Ajay V", subject: "Physics", startsAt: new Date("2026-10-10"), minutes: null, status: "completed", hasLink: true },
        { id: "s2", source: "meet" as const, tutor: "Neha S", subject: null, startsAt: new Date("2026-11-20"), minutes: 60, status: "scheduled", hasLink: false },
      ],
      delivered: 1,
      scheduled: 1,
      cancelled: 0,
      lastAt: new Date("2026-11-20"),
      ledgerTracked: false as const,
    }),
    payments: ok({
      visible: true,
      otherCurrencies: [],
      // Fixed-scale STRINGS, as the section emits them. They were numbers, and
      // a fixture that is easier to satisfy than production is a test that
      // passes while the real path fails.
      rows: [
        { id: "p1", orderId: "order_ABC123", status: "paid", amount: "12000.00", currency: "INR", tutorName: "Ajay V", note: "8 sessions", paidAt: new Date("2026-02-01"), createdAt: new Date("2026-02-01") },
      ],
      currency: "INR",
      paidTotal: "12000.00",
      pendingTotal: "0.00",
      hasPending: false,
      byStatus: [{ status: "paid", count: 1, amount: "12000.00" }],
      lastPaidAt: new Date("2026-02-01"),
      matchedBy: "link-or-email" as const, unlinkedCount: 0,
      matchedEmail: { masked: "a[dot4]@gmail.com", value: null },
    }),
    packages: ok({
      visible: true,
      rows: [
        {
          id: "pk1", subject: "Maths AA HL", curriculum: "IB",
          sessionsTotal: 8, sessionsUsed: 3,
          ratePerSession: "1500.00", value: "12000.00", remainingValue: "7500.00",
          currency: "INR", status: "active",
          startsAt: new Date("2026-02-01"), expiresAt: null, transferredToId: null,
          tutorName: "Ajay V",
        },
      ],
      sessionsRemaining: 5,
      liability: "7500.00",
      currency: "INR",
      otherCurrencies: [],
    }),
    threads: ok({
      rows: [
        { id: "c1", status: "active", permanent: true, tutor: "Ajay V", messageCount: 42, unreadFromTutor: 0, lastMessageAt: new Date("2026-11-01"), createdAt: new Date("2026-02-01") },
      ],
      total: 1,
      active: 1,
    }),
    reviews: ok({
      rows: [
        { id: "r1", tutorName: "Ajay V", tutorId: "t1", rating: 5, quote: "Brilliant teacher.", status: "published", createdAt: new Date("2026-06-01") },
      ],
      matchedByName: true as const,
      searchedFor: "Arjun Menon",
    }),
    consents: ok([
      { id: "x1", kind: "recording", granted: true, statement: "I agree to recording.", createdAt: new Date("2026-03-01"), revokedAt: null, given: "Yes" },
      { id: "x2", kind: "__proto__", granted: false, statement: "No marketing.", createdAt: new Date("2026-03-02"), revokedAt: new Date("2026-04-01"), given: "Refused" },
    ]),
    activity: ok([{ id: "a1", path: "/admin/students/sp-1", createdAt: new Date("2026-11-09"), viewer: "Asha Rao" }]),
    audit: ok({
      rows: [
        { id: "g1", action: "student.status", actor: "asha", reason: "Matched to a tutor.", createdAt: new Date("2026-09-01"), changedFields: ["status"] },
      ],
      total: 1,
    }),
    ...overrides,
  };
}

async function render(rec: unknown) {
  h.loadStudent360.mockResolvedValue(rec);
  const element = await StudentRecordPage({ params: Promise.resolve({ id: "sp-1" }) });
  // React writes <!-- --> between adjacent text children, which would make
  // every assertion on a sentence fail for a reason that is not a bug.
  return renderToString(element as React.ReactElement).replaceAll("<!-- -->", "");
}

const PANELS = [
  "Profile",
  "Family and parents",
  "Demos",
  "Classes",
  "Payments",
  "Conversations",
  "Reviews",
  "Consent",
  "Who looked at this record",
  "Every change ever made",
];

describe("student 360 page", () => {
  // The money blocks are left out for a viewer without finance access, so the
  // record is read by somebody who holds it unless a test says otherwise.
  beforeEach(() => {
    h.staffContext.mockResolvedValue({ level: "operator", capabilities: new Set(["money.view", "money.rates"]) });
  });

  it("renders all eleven panels for a full record", async () => {
    const html = await render(record());
    for (const heading of PANELS) {
      expect(html, `missing panel: ${heading}`).toContain(heading);
    }
    expect(html).toContain("Arjun Menon");
    expect(html).toContain("IB DP Year 1");
    expect(html).toContain("order_ABC123");
    expect(html).toContain("Priya Menon pays for Menon household");
    // Masked, and — the direction that matters — the real value is NOT in the
    // page source for a viewer who may not read contact details.
    expect(html).toContain("a[dot4]@gmail.com");
    expect(html).toContain("+91 [dot5]210");
    expect(html).not.toContain("arjun@gmail.com");
    expect(html).not.toContain("98765 43210");
    // The three honesty caveats.
    // Item 30: the "no session or attendance table" caveat was false once the
    // class register existed. A record read without the register says that.
    expect(html).toContain("class register is not migrated");
    expect(html).not.toContain("no session or attendance table");
    expect(html).toContain("Matched on the account link");
    expect(html).toContain("free-text author name");
    // Object.hasOwn held: a "__proto__" consent kind renders as itself.
    expect(html).toContain("__proto__");
    expect(html).not.toContain("[object Object]");
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("NaN");
  });

  it("renders a failed section as an apology and still renders the rest", async () => {
    const html = await render(
      record({ payments: bad("relation Payment does not exist", true), threads: bad("connection terminated") }),
    );
    expect(html).toContain("Not available yet");
    expect(html).toContain("This section could not load");
    expect(html).toContain("connection terminated");
    for (const heading of PANELS) {
      expect(html, `missing panel: ${heading}`).toContain(heading);
    }
    expect(html).not.toContain("NaN");
  });

  it("renders an account with no student profile", async () => {
    const html = await render(
      record({
        profile: ok({
          present: false,
          phone: { masked: "—", value: null },
          parentName: { masked: "—", value: null },
          curriculum: null,
          grade: null,
          school: null,
          subjects: [],
          city: null,
          learningModes: [],
          goals: null,
          status: "no-profile",
          updatedAt: null,
        }),
      }),
    );
    expect(html).toContain("This account has no student profile");
    expect(html).toContain("Every change ever made");
  });

  it("renders every empty section without crashing", async () => {
    const html = await render(
      record({
        families: ok({ families: [], parents: [], payer: null }),
        demos: ok({ rows: [], total: 0, byStatus: [], nextAt: null }),
        sessions: ok({ rows: [], delivered: 0, scheduled: 0, cancelled: 0, lastAt: null, ledgerTracked: false as const }),
        payments: ok({
          visible: true, otherCurrencies: [],
          rows: [], currency: "INR", paidTotal: "0.00", pendingTotal: "0.00", hasPending: false, byStatus: [], lastPaidAt: null,
          matchedBy: "link-or-email" as const, unlinkedCount: 0, matchedEmail: { masked: "—", value: null },
        }),
        threads: ok({ rows: [], total: 0, active: 0 }),
        reviews: ok({ rows: [], matchedByName: true as const, searchedFor: "Arjun Menon" }),
        consents: ok([]),
        activity: ok([]),
        audit: ok({ rows: [], total: 0 }),
      }),
    );
    expect(html).toContain("Not in a family yet");
    expect(html).toContain("never asked for a demo");
    expect(html).toContain("Nothing has been scheduled");
    expect(html).toContain("No payment is recorded");
    expect(html).toContain("never opened a thread");
    expect(html).toContain("No review is recorded");
    expect(html).toContain("No consent has been recorded");
    expect(html).toContain("audit trail began");
    expect(html).not.toContain("NaN");
  });

  it("shows what checkout reads a consent as, not Yes for every granted row", async () => {
    // Review: a guardian-email request read "Yes" here while checkout refused it.
    const pending =
      "No. Requested by the student by email and not yet confirmed by a parent; a linked parent or the office has to give it.";
    const html = await render(
      record({
        consents: ok([
          { id: "x3", kind: "parent-for-minor", granted: true, statement: "I am the parent.", createdAt: new Date("2026-03-03"), revokedAt: null, given: pending },
          { id: "x4", kind: "parent-for-minor", granted: true, statement: "I am the parent.", createdAt: new Date("2026-03-04"), revokedAt: null, given: "Yes, by Priya M." },
        ]),
      }),
    );
    expect(html).toContain(`data-label="Given">${pending}<`);
    expect(html).toContain('data-label="Given">Yes, by Priya M.<');
    expect(html).not.toContain('data-label="Given">Yes<');
  });

  it("leaves the money tile and blocks out for a viewer without money.view", async () => {
    // Out, not "—" or a "needs the money capability" note: the brief's rule
    // for every money surface.
    h.staffContext.mockResolvedValue({ level: "operator", capabilities: new Set(["people.view"]) });
    const html = await render(record());

    expect(html).toContain("Arjun Menon");
    for (const text of ["Paid", "Payments", "Packages", "money capability", "12,000", "1,500"]) {
      expect(html, text).not.toContain(text);
    }
  });

  it("leaves a package's rate and what is owed at it out when rates are blocked", async () => {
    h.staffContext.mockResolvedValue({ level: "lead", capabilities: new Set(["money.view"]) });
    const html = await render(record());

    expect(html).toContain("Packages");
    expect(html).toContain("3 of 8 used");
    for (const text of ["Rate", "Still owed", "worth", "1,500", "7,500"]) {
      expect(html, text).not.toContain(text);
    }
  });

  it("warns loudly on a deleted account", async () => {
    const html = await render(record({ deletedAt: new Date("2026-11-01") }));
    expect(html).toContain("This account was deleted");
    expect(html).toContain('role="alert"');
  });

  // Item 28: the student record carries its own account controls.
  const editor = { level: "support", capabilities: new Set(["students.edit", "access.manage"]) };

  it("offers pause, reset, delete, the edit form and the sign-out strip to someone who may use them", async () => {
    h.staffContext.mockResolvedValue(editor);
    h.accountState.mockResolvedValueOnce({ ...(await h.accountState()), canManageAccess: true });
    const html = await render(record());

    for (const control of ["Pause account…", "Send password reset…", "Delete account…", "Edit profile", "Force sign-out", "Erase (DPDP)"]) {
      expect(html, `missing control: ${control}`).toContain(control);
    }
    expect(html).not.toContain("Resume account…");
    expect(html).toContain('value="Arjun"');
    expect(html).toContain("2 live sessions");
    // The phone is masked for this viewer: named in the label, never pre-filled.
    expect(html).toContain("leave blank to keep");
    expect(html).not.toContain("98765 43210");
  });

  it("offers resume rather than pause on a paused account", async () => {
    h.staffContext.mockResolvedValue(editor);
    const html = await render(record({ accountStatus: "suspended" }));
    expect(html).toContain("Resume account…");
    expect(html).not.toContain("Pause account…");
    expect(html).not.toContain("Send password reset…");
  });

  it("names a scheduled deletion and leaves cancelling it to Pending deletions", async () => {
    h.staffContext.mockResolvedValue(editor);
    const html = await render(record({ accountStatus: "suspended", deletionScheduledFor: new Date("2027-01-07T00:00:00Z") }));
    expect(html).toContain("Scheduled for deletion");
    expect(html).toContain('href="/admin/system/deletions"');
    expect(html).not.toContain("Resume account…");
    expect(html).not.toContain("Delete account…");
  });

  it("shows no account controls to a viewer without the rights, or on a deleted account", async () => {
    const readOnly = await render(record());
    expect(readOnly).not.toContain("Pause account…");
    expect(readOnly).not.toContain("Edit profile");
    expect(readOnly).toContain("You can see this record but not change it.");

    h.staffContext.mockResolvedValue(editor);
    const deleted = await render(record({ deletedAt: new Date("2026-11-01") }));
    expect(deleted).not.toContain("Pause account…");
    expect(deleted).not.toContain("Edit profile");
  });

  // Item 30: classes from the register, with the student's own attendance mark.
  it("renders register classes with attendance and a link to the tutor", async () => {
    const html = await render(
      record({
        sessions: ok({
          rows: [
            { id: "c1", source: "class" as const, tutor: "Ajay V", tutorHref: "/admin/tutors/t9", subject: "Physics", startsAt: new Date("2026-11-02"), minutes: 60, status: "completed", hasLink: true, attendance: "late" },
          ],
          delivered: 1,
          scheduled: 0,
          cancelled: 0,
          lastAt: new Date("2026-11-02"),
          ledgerTracked: true,
        }),
      }),
    );
    expect(html).toContain("Classes come from the class register");
    expect(html).toContain("Attendance");
    expect(html).toContain(">late<");
    expect(html).toContain(">Class<");
    expect(html).toContain('href="/admin/tutors/t9"');
  });

  it("shows real contact details to an owner, with no mask left behind", async () => {
    const html = await render(
      record({
        showContact: true,
        email: { masked: "a[dot4]@gmail.com", value: "arjun@gmail.com" },
        // Consistent with what loadStudent360 derives: every MaskedValue on the
        // record carries the real value once showContact is true.
        payments: ok({
          visible: true, otherCurrencies: [],
          rows: [], currency: "INR", paidTotal: "0.00", pendingTotal: "0.00", hasPending: false, byStatus: [], lastPaidAt: null,
          matchedBy: "link-or-email" as const, unlinkedCount: 0,
          matchedEmail: { masked: "a[dot4]@gmail.com", value: "arjun@gmail.com" },
        }),
        profile: ok({
          present: true,
          phone: { masked: "+91 [dot5]210", value: "+91 98765 43210" },
          parentName: { masked: "Priya M.", value: "Priya Menon" },
          curriculum: "IB",
          grade: "IB DP Year 1",
          school: null,
          subjects: [],
          city: "Gurgaon",
          learningModes: [],
          goals: null,
          status: "matched",
          updatedAt: null,
        }),
      }),
    );
    expect(html).toContain("arjun@gmail.com");
    expect(html).toContain("+91 98765 43210");
    expect(html).not.toContain("a[dot4]@gmail.com");
  });

  it("404s when the student does not exist", async () => {
    h.loadStudent360.mockResolvedValue(null);
    await expect(StudentRecordPage({ params: Promise.resolve({ id: "nope" }) })).rejects.toThrow(/nf/);
  });

  it("shows a database error instead of a blank page", async () => {
    h.loadStudent360.mockRejectedValue(new Error("Could not reach the database server"));
    const element = await StudentRecordPage({ params: Promise.resolve({ id: "sp-1" }) });
    const html = renderToString(element as React.ReactElement);
    expect(html).toContain("Database not reachable");
    expect(html).toContain("Could not reach the database server");
  });

  it("rethrows Next's control-flow error rather than swallowing it", async () => {
    h.loadStudent360.mockRejectedValue(
      Object.assign(new Error("gate"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    await expect(StudentRecordPage({ params: Promise.resolve({ id: "sp-1" }) })).rejects.toThrow(/gate/);
  });
});

/* ------------------------------------------------------------------ */

const ROLES = [
  { value: "parent", label: "Parent" },
  { value: "student", label: "Student" },
  { value: "guardian", label: "Guardian" },
];
const KINDS = [
  { value: "marketing", label: "Marketing messages" },
  { value: "recording", label: "Class recording" },
];

const parent = {
  id: "m1", userId: "u1", role: "parent", isPrimary: true,
  joinedAt: new Date("2026-01-01"), leftAt: null,
  label: "Priya Menon", email: "priya@example.com", accountStatus: "active",
};
const child = {
  id: "m2", userId: "u2", role: "student", isPrimary: false,
  joinedAt: new Date("2026-02-01"), leftAt: null,
  label: "Arjun Menon", email: "arjun@example.com", accountStatus: "invited",
};
const gone = {
  id: "m3", userId: "u3", role: "guardian", isPrimary: false,
  joinedAt: new Date("2025-01-01"), leftAt: new Date("2025-09-01"),
  label: "Ravi Menon", email: null, accountStatus: null,
};

const consent = {
  id: "c1", kind: "recording", label: "Class recording", granted: true,
  statement: "I agree that IB Gram may record my child's online classes.",
  createdAt: new Date("2026-03-01"), revokedAt: null, subject: "Priya Menon", grantedBy: "Priya Menon",
};
const revoked = { ...consent, id: "c2", revokedAt: new Date("2026-05-01") };
const refused = { ...consent, id: "c3", granted: false, revokedAt: null };
const PARENTAL = [{ value: "parent-for-minor", label: "Parent consent for a minor" }, ...KINDS];

function renderClient(ui: React.ReactElement) {
  return renderToString(ui).replaceAll("<!-- -->", "");
}

describe("FamilyDetail renders", () => {
  it("a full household with a payer, a former member and consent", () => {
    const html = renderClient(<FamilyDetail
        family={{ id: "f1", name: "Menon household", notes: "Two children.", current: [parent, child], former: [gone], payer: parent, primaryOutOfSync: false }}
        consents={[consent, revoked, refused]}
        mayManage
        closeHref="/admin/families"
        roleOptions={ROLES}
        consentOptions={KINDS}
      />,
    );
    expect(html).toContain("Menon household");
    expect(html).toContain("Priya Menon pays for this family");
    expect(html).toContain("Pays");
    expect(html).toContain("1 former member");
    expect(html).toContain("invited, not signed in yet");
    expect(html).toContain("withdrawn");
    expect(html).toContain("refused");
    // A refusal has no Withdraw button: exactly two of the three rows do.
    expect(html.split("Withdraw</button>").length - 1).toBe(1);
    expect(html).toContain("Add somebody who already has an account");
    expect(html).toContain("Invite a parent who has no account yet");
    expect(html).toContain("Record a consent");
    // No reason dialog until something is clicked.
    expect(html).not.toContain('role="dialog"');
  });

  it("names who gave a parent's agreement, not the child it is recorded for", () => {
    // Review: a linked parent's grant is written on the CHILD's record, and the
    // row read "given by <child>", crediting the child with the parent's grant.
    const parental = { ...consent, id: "c4", kind: "parent-for-minor", label: "Parent consent for a minor", subject: "Arjun Menon" };
    const unsigned = { ...parental, id: "c5", grantedBy: null };
    const html = renderClient(<FamilyDetail
        family={{ id: "f1", name: "Menon household", notes: null, current: [parent, child], former: [], payer: parent, primaryOutOfSync: false }}
        consents={[parental, unsigned]}
        mayManage={false}
        closeHref="/admin/families"
        roleOptions={ROLES}
        consentOptions={KINDS}
      />,
    );
    expect(html).toContain("Parent consent for a minor — given by Priya Menon, for Arjun Menon");
    expect(html).toContain("Parent consent for a minor — given (grantor not recorded), for Arjun Menon");
    expect(html).not.toContain("by Arjun Menon");
  });

  it("asks which student a parent's agreement is for, and offers only the students", () => {
    const form = (current: Array<typeof parent>, consentOptions: typeof KINDS) =>
      renderClient(<FamilyDetail
          family={{ id: "f1", name: "Menon household", notes: null, current, former: [], payer: parent, primaryOutOfSync: false }}
          consents={[]}
          mayManage
          closeHref="/admin/families"
          roleOptions={ROLES}
          consentOptions={consentOptions}
        />,
      );

    const parental = form([parent, child], PARENTAL);
    expect(parental).toContain("Which student it is for");
    expect(parental).toContain("Pick the student");
    expect(parental).toContain('<option value="u2">Arjun Menon</option>');
    expect(parental).not.toContain('<option value="u1">');
    expect(parental).not.toContain("The family as a whole");
    // React escapes the apostrophes.
    expect(parental).toContain("Checkout reads a parent&#x27;s agreement only from the student&#x27;s own record");

    // No student in the household: say so, rather than offer nobody.
    expect(form([parent], PARENTAL)).toContain("Nobody in this family is a student yet. Add the student first");

    // Every other kind may still be recorded for the household as a whole.
    const other = form([parent, child], KINDS);
    expect(other).toContain("Who consented");
    expect(other).toContain("The family as a whole");
    expect(other).toContain('<option value="u1">Priya Menon</option>');
  });

  it("an empty household with no payer", () => {
    const html = renderClient(<FamilyDetail
        family={{ id: "f2", name: "New household", notes: null, current: [], former: [], payer: null, primaryOutOfSync: false }}
        consents={[]}
        mayManage
        closeHref="/admin/families"
        roleOptions={ROLES}
        consentOptions={KINDS}
      />,
    );
    expect(html).toContain("No primary contact");
    expect(html).toContain("Nobody is in this family");
    expect(html).toContain("Nothing recorded yet");
    expect(html).not.toContain("former member");
  });

  it("read-only for somebody without families.manage", () => {
    const html = renderClient(<FamilyDetail
        family={{ id: "f3", name: "Menon household", notes: null, current: [parent, child], former: [], payer: parent, primaryOutOfSync: false }}
        consents={[consent]}
        mayManage={false}
        closeHref="/admin/families"
        roleOptions={ROLES}
        consentOptions={KINDS}
      />,
    );
    expect(html).toContain("Menon household");
    // Not a disabled button — absent entirely.
    expect(html).not.toContain("Make primary");
    expect(html).not.toContain("Remove");
    expect(html).not.toContain("Withdraw");
    expect(html).not.toContain("Record a consent");
  });

  it("the out-of-sync warning", () => {
    const html = renderClient(<FamilyDetail
        family={{ id: "f4", name: "Menon household", notes: null, current: [parent], former: [], payer: parent, primaryOutOfSync: true }}
        consents={[]}
        mayManage
        closeHref="/admin/families"
        roleOptions={ROLES}
        consentOptions={KINDS}
      />,
    );
    expect(html).toContain("disagrees with the member flags");
  });

  it("survives an ISO-string leftAt and a deleted account label", () => {
    const html = renderClient(<FamilyDetail
        family={{
          id: "f5", name: "Odd household", notes: null,
          current: [{ ...child, email: null, accountStatus: null }],
          former: [{ ...gone, leftAt: "2025-09-01T00:00:00.000Z" as unknown as Date, label: "Deleted account" }],
          payer: null, primaryOutOfSync: false,
        }}
        consents={[]}
        mayManage
        closeHref="/admin/families"
        roleOptions={ROLES}
        consentOptions={KINDS}
      />,
    );
    expect(html).toContain("Deleted account");
    expect(html).toContain("1 Sept 2025");
  });

  it("NewFamilyButton renders closed with a disabled submit", () => {
    const html = renderClient(<NewFamilyButton />);
    expect(html).toContain("New family");
    expect(html).toContain("Create family");
    expect(html).toContain("disabled");
  });
});
