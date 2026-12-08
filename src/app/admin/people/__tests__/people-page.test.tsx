import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * The people ledger's row link opens the inspector WITHOUT dropping the filter
 * or saved view the operator is looking at.
 */

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ scopes: [] })),
  getStaffContext: vi.fn(async () => null),
  isMissingTableError: () => false,
}));
vi.mock("@/app/admin/_lib/audit", () => ({ mutate: vi.fn() }));
vi.mock("@/app/admin/_lib/inspector", () => ({ loadInspectorRecord: vi.fn(async () => null) }));
vi.mock("@/app/admin/_lib/staff", () => ({
  listStaff: vi.fn(async () => [
    {
      staffId: "staff-7",
      userId: "u-7",
      username: "asha",
      email: "asha@example.com",
      firstName: "Asha",
      lastName: "Rao",
      level: "operator",
      jobTitle: "Counsellor",
      status: "active",
      reportsToId: null,
      photoUrl: null,
      lastSeenAt: null,
      grants: [],
      scopes: [],
      teams: [],
      capabilities: [],
    },
  ]),
}));
// An async server component renderToString cannot draw; its behaviour is not this page's.
vi.mock("@/app/admin/_ui/SurfaceViewTabs", () => ({ SurfaceViewTabs: () => <div id="surface-viewtabs" /> }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin/people",
  useSearchParams: () => new URLSearchParams(),
}));

const { default: AdminPeoplePage } = await import("@/app/admin/people/page");

describe("people ledger", () => {
  it("opens the inspector from a row and keeps the filter and view in the link", async () => {
    const element = await AdminPeoplePage({
      searchParams: Promise.resolve({ f: "level:is:operator", view: "view-1" }),
    });
    const html = renderToString(element as React.ReactElement).replaceAll("&amp;", "&");
    const href = html.match(/href="(\/admin\/people\?[^"]*inspect=staff-7[^"]*)"/)?.[1];
    expect(href).toBeDefined();
    const params = new URL(href!, "http://x").searchParams;
    expect(params.get("inspect")).toBe("staff-7");
    expect(params.get("f")).toBe("level:is:operator");
    expect(params.get("view")).toBe("view-1");
  });
});
