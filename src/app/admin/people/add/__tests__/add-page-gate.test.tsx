import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * Creating a login needs "Add a person" as well as "Change access": without
 * it the page says so instead of showing a form the action would refuse.
 */

const h = vi.hoisted(() => ({ capabilities: new Set<string>() }));

vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({
    staffId: "s-bina",
    username: "bina",
    level: "lead",
    capabilities: h.capabilities,
    reach: { mode: "all", staffIds: [], teamIds: [] },
  })),
}));
vi.mock("@/app/admin/_lib/roles", () => ({ listRoles: vi.fn(async () => ({ ready: true, roles: [] })) }));
vi.mock("@/app/admin/_lib/staff", () => ({ listStaff: vi.fn(async () => []) }));
vi.mock("@/app/admin/_lib/staff-actions", () => ({ addPersonAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { default: AddPersonPage } = await import("../page");
const html = async () => renderToString((await AddPersonPage()) as React.ReactElement);

describe("the add-person page", () => {
  it("shows a refusal, not the form, without Add a person", async () => {
    h.capabilities = new Set(["access.manage"]);
    const page = await html();
    expect(page).toContain("You need the Add a person permission to add someone. Ask a Super Admin.");
    expect(page).not.toContain("Review and add");

    h.capabilities = new Set(["access.manage", "people.add"]);
    expect(await html()).toContain("Review and add");
  });
});
