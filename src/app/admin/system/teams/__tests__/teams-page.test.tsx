import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * The team pickers name a level the way every other screen does: a bare
 * "(lead)" in the Set lead picker read as "already a team lead".
 */

// Nothing here may reach a database: the local .env one is live.
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({})),
  can: vi.fn(async () => true),
}));
vi.mock("@/app/admin/_lib/staff", () => ({
  listStaff: vi.fn(async () => [
    { staffId: "s-asha", firstName: "Asha", lastName: null, username: "asha", level: "lead" },
    { staffId: "s-ravi", firstName: "Ravi", lastName: null, username: "ravi", level: "operator" },
  ]),
  listTeams: vi.fn(async () => [
    { teamId: "t-1", name: "Admissions", leadId: null, leadName: null, members: [], pastMemberCount: 0 },
  ]),
}));
vi.mock("@/app/admin/_lib/staff-actions", () => ({
  addTeamMemberAction: vi.fn(),
  createTeamAction: vi.fn(),
  endTeamMembershipAction: vi.fn(),
  setTeamLeadAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const TeamsPage = (await import("../page")).default;

describe("the teams page", () => {
  it("labels people in the lead and member pickers by level name", async () => {
    const html = renderToString(await TeamsPage()).replace(/<!-- -->/g, "");

    expect(html).toContain(">Asha (L1 · Senior Admin)</option>");
    expect(html).toContain(">Ravi (L3 · Executive)</option>");
    expect(html).not.toContain("(lead)");
    expect(html).not.toContain("(operator)");
  });
});
