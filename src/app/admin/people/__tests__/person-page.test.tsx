import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/** The person page draws the profile and sign-in controls for whoever may use them. */

const h = vi.hoisted(() => ({
  status: "active",
  caps: new Set<string>(),
}));

function summary(staffId: string, overrides: Record<string, unknown> = {}) {
  return {
    staffId,
    userId: `u-${staffId}`,
    username: staffId,
    email: `${staffId}@ibgram.com`,
    firstName: null,
    lastName: null,
    level: "operator",
    jobTitle: null,
    status: "active",
    reportsToId: null,
    photoUrl: null,
    lastSeenAt: null,
    grants: [],
    scopes: [],
    teams: [],
    capabilities: [],
    ...overrides,
  };
}

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({})),
  getStaffContext: vi.fn(async () => ({ level: "owner", capabilities: h.caps })),
  can: vi.fn(async (capability: string) => h.caps.has(capability)),
}));
vi.mock("@/app/admin/_lib/staff", () => ({
  getStaff: vi.fn(async () =>
    summary("s-asha", {
      firstName: "Asha",
      lastName: "Rao",
      status: h.status,
      reportsToId: "s-meera",
      photoUrl: "/uploads/staff/asha.jpg",
    }),
  ),
  listStaff: vi.fn(async () => [
    summary("s-asha", { firstName: "Asha", lastName: "Rao" }),
    summary("s-meera", { firstName: "Meera", lastName: "Iyer", jobTitle: "Head of support", level: "lead" }),
  ]),
}));
vi.mock("@/app/admin/_lib/staff-actions", () => ({
  addScopeAction: vi.fn(),
  endScopeAction: vi.fn(),
  grantCapabilityAction: vi.fn(),
  offboardAction: vi.fn(),
  revokeCapabilityAction: vi.fn(),
  revokeSessionsAction: vi.fn(),
  setLevelAction: vi.fn(),
}));
vi.mock("@/app/admin/people/[staffId]/profile-actions", () => ({
  updateProfileAction: vi.fn(),
  setPausedAction: vi.fn(),
  sendSignInLinkAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => {
    throw new Error("nf");
  },
}));

const Page = (await import("../[staffId]/page")).default;

async function render(): Promise<string> {
  const element = await Page({ params: Promise.resolve({ staffId: "s-asha" }) });
  return renderToString(element).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  h.status = "active";
  h.caps = new Set(["people.view", "people.edit", "access.manage"]);
});

describe("the person page", () => {
  it("shows the photo and manager, and offers profile, sign-in link and pause to an owner", async () => {
    const html = await render();

    expect(html).toContain('src="/uploads/staff/asha.jpg"');
    expect(html).toContain("Meera Iyer");
    expect(html).toContain("Save profile");
    expect(html).toContain("Meera Iyer · Head of support");
    expect(html).toContain("Email a sign-in link");
    expect(html).toMatch(/>Pause</);
    expect(html).not.toMatch(/>Resume</);
  });

  it("offers Resume instead, and no link, for someone paused", async () => {
    h.status = "paused";
    const html = await render();

    expect(html).toMatch(/>Resume</);
    expect(html).not.toContain("Email a sign-in link");
  });

  it("shows profile editing without access controls to someone holding only people.edit", async () => {
    h.caps = new Set(["people.view", "people.edit"]);
    const html = await render();

    expect(html).toContain("Save profile");
    expect(html).not.toContain("Email a sign-in link");
  });
});
