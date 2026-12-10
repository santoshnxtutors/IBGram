import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The rate a tutor asked for when they signed up is finance (`money.rates`).
 * Without it the column is not read and the open signup has no "Hourly rate"
 * line at all. The fake answers like Prisma: a column the select left out is
 * not on the row.
 */

const h = vi.hoisted(() => ({
  held: new Set<string>(),
  users: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: { user: { findMany: h.users, count: vi.fn(async () => 1) } },
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ capabilities: h.held })),
  canSeeContactDetails: vi.fn(async () => true),
  isMissingTableError: () => false,
}));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/app/admin/_components/DeleteAccountButton", () => ({ DeleteAccountButton: () => null }));
vi.mock("@/app/admin/tutor-signups/PublishTutorButton", () => ({ PublishTutorButton: () => null }));
vi.mock("@/app/admin/_ui/RevealField", () => ({ RevealField: () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/tutor-signups",
  useSearchParams: () => new URLSearchParams(),
}));

const { default: SignupsPage } = await import("../page");

async function render(): Promise<string> {
  const element = await SignupsPage({ searchParams: Promise.resolve({ signup: "u-1" }) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

type Select = { tutorProfile: { select: Record<string, unknown> } };

beforeEach(() => {
  h.held = new Set(["people.view"]);
  h.users.mockReset().mockImplementation(async (args: { select: Select }) => [
    {
      id: "u-1",
      email: "asha@example.test",
      firstName: "Asha",
      lastName: "Rao",
      avatarUrl: null,
      createdAt: new Date("2026-11-01T00:00:00Z"),
      lastLoginAt: null,
      tutorProfile: {
        id: "t-1",
        slug: "asha-rao",
        displayName: "Asha Rao",
        email: "asha@example.test",
        phone: null,
        headline: "IB Physics",
        bio: null,
        about: null,
        experienceYears: 9,
        ...(args.select.tutorProfile.select.hourlyRate ? { hourlyRate: "6543", currency: "INR" } : {}),
        avatarUrl: null,
        status: "draft",
        approved: false,
        deletedAt: null,
        faqs: [],
        profile: null,
        subjects: [],
        curriculums: [],
        locations: [],
      },
    },
  ]);
});

describe("a tutor signup's rate", () => {
  it("is not read or shown without money.rates", async () => {
    const html = await render();

    expect(h.users.mock.calls[0]![0].select.tutorProfile.select).toMatchObject({ hourlyRate: false, currency: false });
    expect(html).toContain("Experience and availability");
    expect(html).not.toContain("Hourly rate");
    expect(html).not.toContain("6,543");
  });

  it("is read and shown with money.rates", async () => {
    h.held.add("money.rates");

    const html = await render();

    expect(h.users.mock.calls[0]![0].select.tutorProfile.select).toMatchObject({ hourlyRate: true, currency: true });
    expect(html).toContain("Hourly rate");
    expect(html).toContain("6,543");
  });
});
