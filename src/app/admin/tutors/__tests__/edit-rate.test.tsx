import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The tutor editor and the rate. Without `money.rates` the rate is not loaded
 * (neither by `getTutors` nor by the editor extras), the form has no rate or
 * currency field, and the Fees panel is not on the page at all. The fakes
 * answer like Prisma: a column the select left out is not on the row.
 */

const h = vi.hoisted(() => ({
  held: new Set<string>(),
  getTutors: vi.fn(),
  findFirst: vi.fn(),
}));

vi.mock("@/app/admin/_lib/admin-data", () => ({ getTutors: h.getTutors }));
vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: { findFirst: h.findFirst },
    tutorLocation: { findMany: vi.fn(async () => []) },
    tutorReview: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ capabilities: h.held })),
}));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/app/admin/_components/TutorReviewsAdmin", () => ({ TutorReviewsAdmin: () => null }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/tutors/asha/edit",
  useSearchParams: () => new URLSearchParams(),
}));

const { default: EditPage } = await import("../[id]/edit/page");

const RECORD = {
  id: "t-1",
  name: "Asha Rao",
  slug: "asha",
  headline: "IB Physics",
  bio: "",
  curriculums: "IB",
  ibProgrammes: [],
  ibSubjects: [],
  igcseSubjects: [],
  subjectLevels: [],
  teachingModes: [],
  primaryCity: "Mumbai",
  availableCities: [],
  availableAreas: [],
  availableSectors: [],
  availableSocieties: [],
  nearbySchools: [],
  travelNotes: "",
  availabilityNotes: "",
  verificationStatus: "verified",
  profileStatus: "active",
  rating: 0,
  reviews: 0,
};

async function render(): Promise<string> {
  const element = await EditPage({ params: Promise.resolve({ id: "asha" }) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  h.held = new Set(["tutors.edit"]);
  h.getTutors
    .mockReset()
    .mockImplementation(async ({ rates }: { rates: boolean }) => [
      rates ? { ...RECORD, hourlyRate: 5432, currency: "INR" } : RECORD,
    ]);
  h.findFirst.mockReset().mockImplementation(async (args: { select: Record<string, unknown> }) => ({
    id: "t-1",
    slug: "asha",
    displayName: "Asha Rao",
    email: null,
    phone: null,
    userId: null,
    ...(args.select.hourlyRate ? { hourlyRate: "5432", currency: "INR" } : {}),
    owner: null,
  }));
});

describe("the tutor editor and the rate", () => {
  it("loads no rate and draws no rate field or Fees panel without money.rates", async () => {
    const html = await render();

    expect(h.getTutors).toHaveBeenCalledWith({ rates: false });
    expect(h.findFirst.mock.calls[0]![0].select).toMatchObject({ hourlyRate: false, currency: false });
    expect(html).toContain("Asha Rao");
    expect(html).not.toMatch(/Hourly rate/i);
    expect(html).not.toContain("Currency the tutor is priced in");
    expect(html).not.toContain("5432");
    expect(html).not.toContain('name="hourlyRate"');
  });

  it("loads and draws them with money.rates", async () => {
    h.held.add("money.rates");

    const html = await render();

    expect(h.getTutors).toHaveBeenCalledWith({ rates: true });
    expect(h.findFirst.mock.calls[0]![0].select).toMatchObject({ hourlyRate: true, currency: true });
    expect(html).toContain('name="hourlyRate"');
    expect(html).toContain("Currency the tutor is priced in");
    expect(html).toContain("5432");
  });
});
