/**
 * Item 39: the tutors ledger shows each tutor's quality band.
 *
 * The band comes from its own query, gated on TutorQuality existing, so a
 * database that has not run that migration still lists every tutor.
 */
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SURFACES } from "@/app/admin/_lib/surfaces";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  tutors: vi.fn(),
  bands: vi.fn(),
  qualityReady: vi.fn(async () => true),
  querySurface: vi.fn(),
  /** The viewer's capabilities. No finance unless a test grants it. */
  held: new Set<string>(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: {
      findMany: h.tutors,
      count: vi.fn(async () => 2),
      groupBy: vi.fn(async () => []),
    },
    tutorQuality: { findMany: h.bands },
  },
}));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: h.qualityReady }));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ scopes: [], capabilities: h.held })),
  getStaffContext: vi.fn(async () => null),
  can: vi.fn(async () => false),
  canSeeContactDetails: vi.fn(async () => true),
}));
vi.mock("@/app/admin/_lib/surface-query", () => ({ querySurface: h.querySurface }));
vi.mock("@/app/admin/_lib/audit", () => ({ exportNeedsApproval: () => false }));
vi.mock("@/app/admin/_lib/macros", () => ({ listMacros: vi.fn(async () => []) }));
vi.mock("@/app/admin/_lib/inspector", () => ({ loadInspectorRecord: vi.fn(async () => null) }));
vi.mock("@/app/admin/_lib/export-actions", () => ({ requestExportAction: vi.fn() }));
vi.mock("@/app/admin/_lib/reveal-actions", () => ({ revealFieldAction: vi.fn() }));
vi.mock("@/app/admin/_lib/macro-actions", () => ({ runMacroAction: vi.fn() }));
vi.mock("@/app/admin/_lib/macro-bulk-actions", () => ({ undoMacroBulkAction: vi.fn() }));
// An async server component (saved views) and a client bar that only an editor sees.
vi.mock("@/app/admin/tutors/TutorsViewTabs", () => ({ TutorsViewTabs: () => <div id="viewtabs" /> }));
vi.mock("@/app/admin/tutors/TutorsBulkBar", () => ({ TutorsBulkBar: () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => "/admin/tutors",
  useSearchParams: () => new URLSearchParams(),
}));

import TutorsPage from "@/app/admin/tutors/page";

function tutor(id: string, displayName: string) {
  return {
    id,
    displayName,
    email: null,
    phone: null,
    status: "active",
    verified: true,
    rating: null,
    reviewCount: 0,
    experienceYears: null,
    createdAt: new Date("2026-11-01T10:00:00.000Z"),
    userId: `u-${id}`,
    hourlyRate: null,
    currency: "INR",
  };
}

async function render(query: Record<string, string> = {}) {
  const element = await TutorsPage({ searchParams: Promise.resolve(query) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  vi.clearAllMocks();
  h.held = new Set();
  h.qualityReady.mockResolvedValue(true);
  h.tutors.mockResolvedValue([tutor("t-1", "Asha Rao"), tutor("t-2", "Ben Ng")]);
  h.bands.mockResolvedValue([{ tutorId: "t-1", band: 6 }]);
  h.querySurface.mockResolvedValue({
    surface: SURFACES.tutors!,
    rows: [],
    total: 0,
    filters: [],
    filterParam: null,
    describedFilters: [],
    containsPii: true,
    sort: [],
    group: null,
    page: { page: 1, pageSize: 50 },
  });
});

describe("tutors ledger quality band", () => {
  it("shows the band for a scored tutor and a dash for one never scored, from one query for the page", async () => {
    const html = await render();

    expect(html).toContain("Quality");
    expect(html.match(/band \d of 7/g)).toEqual(["band 6 of 7"]);
    expect(html).toContain("quality: band 6 of 7");
    expect(h.bands).toHaveBeenCalledTimes(1);
    expect(h.bands).toHaveBeenCalledWith({
      where: { tutorId: { in: ["t-1", "t-2"] } },
      select: { tutorId: true, band: true },
    });
  });

  it("still lists every tutor, with no band query, before TutorQuality is migrated", async () => {
    h.qualityReady.mockResolvedValue(false);

    const html = await render();

    expect(h.bands).not.toHaveBeenCalled();
    expect(html).toContain("Asha Rao");
    expect(html).toContain("Ben Ng");
    expect(html).not.toMatch(/band \d of 7/);
    expect(html).not.toContain("Database not reachable");
  });
});

describe("the tutor rate is finance (money.rates)", () => {
  beforeEach(() => {
    h.tutors.mockResolvedValue([{ ...tutor("t-1", "Asha Rao"), hourlyRate: "4321", currency: "INR" }]);
  });

  it("is not read, and has no column, without money.rates", async () => {
    const html = await render();

    expect(h.tutors.mock.calls[0]![0].select).toMatchObject({ hourlyRate: false, currency: false });
    expect(html).toContain("Asha Rao");
    expect(html).not.toContain("4,321");
    expect(html).not.toContain(">Rate<");
    expect(html).not.toContain("Not bookable");
    expect(html).not.toContain("No rate");
    expect(html).not.toContain("hourlyRate");
  });

  it("is read and shown with money.rates", async () => {
    h.held = new Set(["money.rates"]);

    const html = await render();

    expect(h.tutors.mock.calls[0]![0].select).toMatchObject({ hourlyRate: true, currency: true });
    expect(html).toContain(">Rate<");
    expect(html).toContain("4,321");
    expect(html).toContain("No rate — cannot be booked");
  });

  it("drops a filter or a sort on the rate for a viewer without money.rates", async () => {
    await render({ f: "hourlyRate:gt:500~status:is:active", sort: "-hourlyRate" });

    const asked = h.querySurface.mock.calls[0]![1] as Record<string, unknown>;
    expect(asked.f).toBe("status:is:active");
    expect(asked.sort).toBeUndefined();
  });

  it("keeps a filter and a sort on the rate for finance", async () => {
    h.held = new Set(["money.rates"]);

    await render({ f: "hourlyRate:gt:500", sort: "-hourlyRate" });

    const asked = h.querySurface.mock.calls[0]![1] as Record<string, unknown>;
    expect(asked.f).toBe("hourlyRate:gt:500");
    expect(asked.sort).toBe("-hourlyRate");
  });
});
