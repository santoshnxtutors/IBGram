import { renderToString } from "react-dom/server";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Applicants' contact details are masked for anyone below lead, on the page,
 * in the list API and in the PATCH answer — absent from the markup and the
 * JSON, not hidden by CSS. Owners and leads read them as they are.
 */

const h = vi.hoisted(() => ({
  showContact: vi.fn(),
  findMany: vi.fn(),
  leadFindMany: vi.fn(),
  leadCount: vi.fn(),
  mutateAs: vi.fn(),
  held: new Set<string>(),
  reach: { mode: "all", staffIds: [] as string[], teamIds: [] as string[] },
}));

vi.mock("@/lib/db", () => ({
  prisma: { jobApplication: { findMany: h.findMany }, lead: { findMany: h.leadFindMany, count: h.leadCount } },
}));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "staff-1", scopes: [], reach: h.reach })),
  requireCapabilityForApi: vi.fn(async () => ({ staffId: "staff-1", level: "operator", capabilities: h.held })),
  can: vi.fn(async (capability: string) => h.held.has(capability)),
  requireConfirmed: vi.fn(),
  canSeeContactDetails: h.showContact,
  isResponse: (value: unknown) => value instanceof Response,
  AccessDeniedError: class AccessDeniedError extends Error {},
}));
vi.mock("@/app/admin/_lib/admin-auth", () => ({ requireAdminRequest: () => ({ username: "op" }) }));
vi.mock("@/app/admin/_lib/audit", () => ({ mutateAs: h.mutateAs }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/admin/job-applications",
  useSearchParams: () => new URLSearchParams(),
}));

const Page = (await import("../page")).default;
const listRoute = await import("../../api/job-applications/route");
const itemRoute = await import("../../api/job-applications/[id]/route");

const EMAIL = "asha.rao@gmail.com";
const PHONE = "+91 98765 43210";

function application(overrides: Record<string, unknown> = {}) {
  return {
    id: "ja-1",
    jobId: null,
    jobTitleSnapshot: "IB Maths tutor",
    status: "received",
    firstName: "Asha",
    lastName: "Rao",
    email: EMAIL,
    phone: PHONE,
    currentLocation: null,
    currentRole: null,
    experienceYears: null,
    noticePeriod: null,
    expectedCompensation: null,
    linkedInUrl: null,
    portfolioUrl: null,
    resumeUrl: null,
    resumeFilename: null,
    photoUrl: null,
    photoFilename: null,
    coverLetter: null,
    answersJson: null,
    adminNotes: null,
    createdAt: new Date("2026-11-20T10:00:00Z"),
    job: null,
    ...overrides,
  };
}

async function renderPage(): Promise<string> {
  const element = await Page({ searchParams: Promise.resolve({}) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

/** Prisma's `omit`, honoured, so "absent from the JSON" is tested and not assumed. */
function serve(rows: Array<Record<string, unknown>>) {
  h.findMany.mockImplementation(async (args: { omit?: Record<string, boolean> }) =>
    rows.map((row) =>
      Object.fromEntries(Object.entries(row).filter(([key]) => args.omit?.[key] !== true)),
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  h.held.clear();
  serve([application()]);
  h.leadFindMany.mockResolvedValue([]);
  h.reach = { mode: "all", staffIds: [], teamIds: [] };
});

describe("the job applications page", () => {
  it("sends a viewer below lead the masked values and a reveal control, never the real ones", async () => {
    h.showContact.mockResolvedValue(false);
    const html = await renderPage();

    expect(html).not.toContain(EMAIL);
    expect(html).not.toContain("98765");
    expect(html).not.toContain("mailto:");
    expect(html).toContain("a••••••@gmail.com");
    expect(html).toMatch(/Reveal/i);
  });

  it("gives an owner or lead the real details, as links", async () => {
    h.showContact.mockResolvedValue(true);
    const html = await renderPage();

    expect(html).toContain(`mailto:${EMAIL}`);
    expect(html).toContain(`tel:${PHONE}`);
  });
});

describe("GET /admin/api/job-applications", () => {
  const get = () => listRoute.GET(new NextRequest("http://localhost/admin/api/job-applications/"));

  it("masks contact details below lead", async () => {
    h.showContact.mockResolvedValue(false);
    const body = JSON.stringify(await (await get()).json());

    expect(body).not.toContain(EMAIL);
    expect(body).not.toContain("98765");
    expect(body).toContain("a••••••@gmail.com");
  });

  it("returns them as they are to an owner or lead", async () => {
    h.showContact.mockResolvedValue(true);
    const { items } = (await (await get()).json()) as { items: Array<{ email: string }> };
    expect(items[0]!.email).toBe(EMAIL);
  });
});

describe("/admin/api/job-applications/[id]", () => {
  const params = Promise.resolve({ id: "ja-1" });
  const tx = {
    jobApplication: {
      update: vi.fn(async (args: { select?: Record<string, boolean> }) => (args.select ? { id: "ja-1", status: "reviewing", adminNotes: null } : application())),
      delete: vi.fn(async () => application()),
    },
  };

  beforeEach(() => {
    h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (t: typeof tx) => Promise<unknown> }) => input.run(tx));
  });

  it("answers a status change without the applicant's contact details", async () => {
    const res = await itemRoute.PATCH(
      new NextRequest("http://localhost/admin/api/job-applications/ja-1/", {
        method: "PATCH",
        body: JSON.stringify({ status: "reviewing" }),
      }),
      { params },
    );
    const body = JSON.stringify(await res.json());

    expect(res.status).toBe(200);
    expect(body).not.toContain(EMAIL);
    expect(tx.jobApplication.update).toHaveBeenCalledWith(
      expect.objectContaining({ select: { id: true, status: true, adminNotes: true } }),
    );
  });

  it("refuses a delete without a written reason, and audits one with it", async () => {
    const refused = await itemRoute.DELETE(
      new NextRequest("http://localhost/admin/api/job-applications/ja-1/", { method: "DELETE" }),
      { params },
    );
    expect(refused.status).toBe(422);
    expect(h.mutateAs).not.toHaveBeenCalled();

    const done = await itemRoute.DELETE(
      new NextRequest("http://localhost/admin/api/job-applications/ja-1/", {
        method: "DELETE",
        body: JSON.stringify({ reason: "Duplicate of an earlier application." }),
      }),
      { params },
    );
    expect(done.status).toBe(200);
    expect(h.mutateAs).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "jobApplication.delete", reason: "Duplicate of an earlier application." }),
    );
  });
});

describe("an applicant's expected pay", () => {
  const PAY = "18 LPA";
  const get = () => listRoute.GET(new NextRequest("http://localhost/admin/api/job-applications/"));

  beforeEach(() => {
    h.showContact.mockResolvedValue(false);
    serve([application({ expectedCompensation: PAY })]);
  });

  it("is not read, sent or labelled on the page without money.view", async () => {
    const html = await renderPage();

    expect(h.findMany).toHaveBeenCalledWith(expect.objectContaining({ omit: { expectedCompensation: true } }));
    expect(html).not.toContain(PAY);
    expect(html).not.toContain("Compensation");
  });

  it("is shown on the page to a viewer with money.view", async () => {
    h.held.add("money.view");
    const html = await renderPage();

    expect(h.findMany).toHaveBeenCalledWith(expect.objectContaining({ omit: { expectedCompensation: false } }));
    expect(html).toContain("Compensation:");
    expect(html).toContain(PAY);
  });

  it("is absent from the list API without money.view, and present with it", async () => {
    const without = (await (await get()).json()) as { items: Array<Record<string, unknown>> };
    expect(without.items[0]).not.toHaveProperty("expectedCompensation");

    h.held.add("money.view");
    const withPay = (await (await get()).json()) as { items: Array<Record<string, unknown>> };
    expect(withPay.items[0]!.expectedCompensation).toBe(PAY);
  });
});

describe("the demand-desk link on each application", () => {
  const LEAD = {
    id: "lead-9",
    sourceId: "ja-1",
    stage: "new",
    closedAt: null,
    owner: { user: { username: "meera" } },
  };

  /** The lead is staff-2's: Prisma's `where`, honoured for the reach clause. */
  function desk() {
    h.leadFindMany.mockImplementation(async (args: { where: Record<string, unknown> }) =>
      JSON.stringify(args.where).includes('"ownerId"') ? [] : [LEAD],
    );
    h.leadCount.mockResolvedValue(1);
  }

  it("is not shown to an own-reach viewer for a lead somebody else owns", async () => {
    h.showContact.mockResolvedValue(false);
    h.reach = { mode: "own", staffIds: ["staff-1"], teamIds: [] };
    desk();
    const html = await renderPage();

    expect(h.leadFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { sourceType: "JobApplication", sourceId: { in: ["ja-1"] } },
            { ownerId: { in: ["staff-1"] } },
          ],
        },
      }),
    );
    expect(html).not.toContain("lead-9");
    expect(html).not.toContain("meera");
    // It still reached the desk: no banner calling it missing.
    expect(html).not.toContain("never reached the demand desk");
  });

  it("is shown to a viewer who sees every record", async () => {
    h.showContact.mockResolvedValue(false);
    desk();
    const html = await renderPage();

    expect(html).toContain("focus=lead-9");
    expect(html).toContain("meera");
    expect(h.leadCount).not.toHaveBeenCalled();
  });
});
