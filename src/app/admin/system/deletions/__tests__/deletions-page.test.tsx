import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Pending deletions: the address is masked below lead, and only revealed behind a reason. */

const h = vi.hoisted(() => ({
  showContact: vi.fn(),
  can: vi.fn<(capability: string) => Promise<boolean>>(async () => false),
  listRecoverable: vi.fn(async () => [
    {
      tutorId: "t-1",
      slug: "priya-sharma",
      parkedSlug: "deleted-1764000000000-priya-sharma",
      displayName: "Priya Sharma",
      userId: "u-1",
      deletedAt: new Date("2026-11-29T09:00:00Z"),
      lapsesAt: new Date("2026-12-29T09:00:00Z"),
      daysRemaining: 21,
    },
  ]),
}));

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "staff-1" })),
  can: h.can,
  canSeeContactDetails: h.showContact,
}));
vi.mock("@/app/admin/_lib/account-deletion", () => ({
  listPendingDeletions: vi.fn(async () => ({
    rows: [
      {
        userId: "user-9",
        name: "Kabir Shah",
        email: "kabir.shah@example.com",
        kind: "student",
        requestedAt: new Date("2026-11-10T09:00:00Z"),
        scheduledFor: new Date("2026-12-10T09:00:00Z"),
        overdue: false,
      },
    ],
    error: null,
  })),
}));
vi.mock("@/app/admin/system/deletions/actions", () => ({ cancelScheduledDeletionAction: vi.fn(), restoreDeletedTutorAction: vi.fn() }));
vi.mock("@/app/admin/_lib/account-control", () => ({ listRecoverable: h.listRecoverable }));
vi.mock("@/app/admin/_lib/reveal-actions", () => ({ revealFieldAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/admin/system/deletions",
  useSearchParams: () => new URLSearchParams(),
}));

const Page = (await import("../page")).default;

async function render(): Promise<string> {
  return renderToString(await Page()).replace(/<!-- -->/g, "");
}

beforeEach(() => vi.clearAllMocks());

describe("pending deletions", () => {
  it("masks the address below lead and offers a reveal", async () => {
    h.showContact.mockResolvedValue(false);
    const html = await render();

    expect(html).not.toContain("kabir.shah@example.com");
    expect(html).toContain("k••••••@example.com");
    expect(html).toContain("reveal");
  });

  it("shows the address to an owner or lead", async () => {
    h.showContact.mockResolvedValue(true);
    expect(await render()).toContain("kabir.shah@example.com");
  });

  // Item 27: a deleted tutor can be found and restored without knowing its id.
  it("lists recently deleted tutors with the days left and a Restore, for someone who may restore", async () => {
    h.showContact.mockResolvedValue(false);
    h.can.mockImplementation(async (capability: string) => capability === "tutors.edit");
    const html = await render();

    expect(html).toContain("Recently deleted tutors");
    expect(html).toContain("Priya Sharma");
    expect(html).toContain('href="/admin/tutors/t-1"');
    expect(html).toContain("/tutor-profile/priya-sharma/");
    expect(html).toContain("21 days left");
    expect(html).toContain("Restore…");
  });

  it("neither lists nor queries deleted tutors for someone without tutor-editing rights", async () => {
    h.showContact.mockResolvedValue(false);
    h.can.mockImplementation(async () => false);
    const html = await render();

    expect(html).not.toContain("Recently deleted tutors");
    expect(h.listRecoverable).not.toHaveBeenCalled();
  });
});
