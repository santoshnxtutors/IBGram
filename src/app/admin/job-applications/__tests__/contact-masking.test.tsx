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
  mutateAs: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: { jobApplication: { findMany: h.findMany }, lead: { findMany: h.leadFindMany } },
}));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "staff-1" })),
  requireCapabilityForApi: vi.fn(async () => ({ staffId: "staff-1", level: "operator" })),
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

beforeEach(() => {
  vi.clearAllMocks();
  h.findMany.mockResolvedValue([application()]);
  h.leadFindMany.mockResolvedValue([]);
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
