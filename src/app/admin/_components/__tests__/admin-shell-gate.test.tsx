import { beforeEach, describe, expect, it, vi } from "vitest";

const getStaffContext = vi.fn();

vi.mock("../../_lib/admin-auth", () => ({
  requireAdminSession: vi.fn(async () => ({ username: "revoked", role: "owner", permissions: [] })),
  idleLimitMs: () => 30 * 60_000,
  idleLeftMs: async () => 30 * 60_000,
}));
vi.mock("../../_lib/access", () => ({ getStaffContext: () => getStaffContext() }));
vi.mock("../../_lib/pinned-views", () => ({ pinnedRailViews: async () => [] }));
vi.mock("../../_lib/rail-counts", () => ({ railCounts: async () => ({}) }));
vi.mock("../../_lib/notifications", () => ({ myInbox: async () => ({ rows: [], unread: 0, error: null }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

import { AdminShell } from "../AdminShell";

describe("AdminShell", () => {
  beforeEach(() => {
    getStaffContext.mockReset();
  });

  it("sends a valid cookie with no live staff context back to sign-in", async () => {
    getStaffContext.mockResolvedValue(null);
    await expect(AdminShell({ children: null })).rejects.toThrow("REDIRECT /admin/login");
  });

  it("renders for a live staff member", async () => {
    getStaffContext.mockResolvedValue({ capabilities: new Set(["people.view"]) });
    await expect(AdminShell({ children: null })).resolves.toBeTruthy();
  });
});
