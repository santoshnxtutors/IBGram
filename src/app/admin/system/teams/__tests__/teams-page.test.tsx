import { fireEvent, render, screen } from "@testing-library/react";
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
    render(await TeamsPage());

    for (const picker of ["Set lead", "Add someone"]) {
      fireEvent.click(screen.getByRole("button", { name: picker }));
      const list = screen.getByRole("listbox", { name: picker });

      expect(list).toHaveTextContent("AshaL1 · Senior Admin");
      expect(list).toHaveTextContent("RaviL3 · Executive");
      expect(list.textContent).not.toMatch(/\blead\b|operator/);
    }
  });

  it("keeps Nobody pickable as the lead, and searches people by name", async () => {
    render(await TeamsPage());

    fireEvent.click(screen.getByRole("button", { name: "Set lead" }));
    expect(screen.getByRole("option", { name: "Nobody" })).toBeInTheDocument();

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "rav" } });
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "RaviL3 · Executive",
      "Nobody",
    ]);
  });
});
