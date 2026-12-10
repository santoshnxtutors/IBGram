import { renderToString } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

/** The org chart draws the reporting tree as nested lists, each person linked to their record. */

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
    roleId: null,
    roleName: null,
    dataReach: "own",
    rolesReady: true,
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
vi.mock("@/app/admin/_lib/access", () => ({ requireCapability: vi.fn(async () => ({})) }));
vi.mock("@/app/admin/_lib/staff", () => ({
  listStaff: vi.fn(async () => [
    summary("s-omar", { firstName: "Omar", level: "owner" }),
    summary("s-meera", {
      firstName: "Meera",
      level: "manager",
      reportsToId: "s-omar",
      roleName: "Manager",
      teams: [{ teamId: "t1", name: "Admissions", role: "lead" }],
    }),
    summary("s-asha", { firstName: "Asha", reportsToId: "s-meera", roleName: "Support Executive", status: "paused" }),
    summary("s-vik", { firstName: "Vik", level: "viewer", reportsToId: "s-meera" }),
  ]),
}));

const { default: OrgChartPage } = await import("../page");

let doc: Document;
beforeAll(async () => {
  doc = new DOMParser().parseFromString(renderToString((await OrgChartPage()) as React.ReactElement), "text/html");
});

/** A person's own row: the line their name link sits on. */
const row = (staffId: string) => doc.querySelector(`a[href="/admin/people/${staffId}"]`)!.parentElement!;

describe("the org chart", () => {
  it("nests each person in a list named for their manager", () => {
    expect(row("s-omar").closest("ul")!.getAttribute("aria-label")).toBe("Everyone, by who they report to");
    expect(row("s-meera").closest("ul")!.getAttribute("aria-label")).toBe("Reports to Omar");
    expect(row("s-asha").closest("ul")!.getAttribute("aria-label")).toBe("Reports to Meera");
    expect(row("s-vik").closest("ul")!.getAttribute("aria-label")).toBe("Reports to Meera");
  });

  it("shows each person's level, role, teams and status", () => {
    expect(row("s-omar").textContent).toContain("L0 · Super Admin");
    expect(row("s-omar").textContent).toContain("All access");
    expect(row("s-meera").textContent).toContain("L2 · Manager");
    expect(row("s-meera").textContent).toContain("Admissions");
    expect(row("s-asha").textContent).toContain("Support Executive");
    expect(row("s-asha").textContent).toContain("paused");
    expect(row("s-vik").textContent).toContain("Built-in standard for L3");
  });

  it("counts people per level, the legacy view-only level as L3", () => {
    const value = (label: string) =>
      [...doc.querySelectorAll("p.ac-section")].find((p) => p.textContent === label)?.nextElementSibling?.textContent;
    expect(value("L0 · Super Admin")).toBe("1");
    expect(value("L1 · Senior Admin")).toBe("0");
    expect(value("L2 · Manager")).toBe("1");
    expect(value("L3 · Executive")).toBe("2");
  });
});
