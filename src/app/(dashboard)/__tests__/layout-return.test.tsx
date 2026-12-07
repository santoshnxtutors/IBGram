import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The dashboard's sign-in gate carries the page it stopped.
 *
 * `loginPath` is tested where it lives. What only the layout can prove is the
 * wiring — that the gate reads the header and hands it on — and the wiring is
 * exactly what was missing: the login page, the sign-in form and the
 * marketing links all honoured `?returnTo=`, and this redirect was a bare
 * `/login`, so a deep link opened while signed out always resumed on Home.
 */

const h = vi.hoisted(() => ({ user: vi.fn(), header: vi.fn() }));

vi.mock("@/lib/auth/server", () => ({ getServerUser: h.user }));
vi.mock("next/headers", () => ({ headers: async () => ({ get: h.header }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
  usePathname: () => "/student/",
}));
vi.mock("@/lib/settings/store", () => ({ maintenanceState: async () => ({ on: false }) }));
vi.mock("@/components/dashboard/DashboardFrame", () => ({
  DashboardFrame: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/tutor", () => ({ PageTitle: () => null, Panel: () => null }));

const Layout = (await import("../layout")).default;

beforeEach(() => {
  vi.clearAllMocks();
  h.user.mockResolvedValue(null);
});

describe("the (dashboard) sign-in gate", () => {
  it("sends a signed-out visitor to sign in with the page they asked for", async () => {
    // The literal, not the constant: `src/proxy.ts` cannot import modules and
    // writes this name by hand, so a rename here has to fail loudly.
    h.header.mockImplementation((name: string) => (name === "x-pathname" ? "/student/payments/?child=stu_1" : null));

    await expect(Layout({ children: null })).rejects.toThrow(
      "redirect:/login/?returnTo=%2Fstudent%2Fpayments%2F%3Fchild%3Dstu_1",
    );
  });

  it("still closes when nothing told it the path", async () => {
    h.header.mockReturnValue(null);

    await expect(Layout({ children: null })).rejects.toThrow(/^redirect:\/login\/$/);
  });
});
