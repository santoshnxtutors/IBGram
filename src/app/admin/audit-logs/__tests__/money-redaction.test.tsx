import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The audit page opens with `logs.view`, which is not finance. A refund's
 * metadata carries its amount, so without `money.view` that key is not in the
 * page at all — the rest of the row still is.
 */

const h = vi.hoisted(() => ({ held: new Set<string>() }));

vi.mock("@/lib/db", () => ({
  prisma: {
    auditLog: {
      findMany: vi.fn(async () => [
        {
          id: "audit-1",
          action: "refund.approve",
          entityType: "Refund",
          entityId: "refund-1",
          metadata: { amount: "1234.50", currency: "INR", requestedById: "staff-9" },
          ipAddress: null,
          requestId: null,
          createdAt: new Date("2026-12-01T10:00:00.000Z"),
          actor: { username: "asha", firstName: "Asha", lastName: "Rao" },
        },
      ]),
      count: vi.fn(async () => 1),
    },
  },
}));
vi.mock("@/app/admin/_components/AdminShell", () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div id="shell">{children}</div>,
}));
vi.mock("@/app/admin/_lib/access", () => ({
  requireCapability: vi.fn(async () => ({ staffId: "auditor-1" })),
  can: vi.fn(async (capability: string) => h.held.has(capability)),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/admin/audit-logs",
  useSearchParams: () => new URLSearchParams(),
}));

const Page = (await import("../page")).default;

async function render(): Promise<string> {
  return renderToString(await Page()).replace(/<!-- -->/g, "");
}

beforeEach(() => {
  h.held.clear();
});

describe("money in the audit trail", () => {
  it("drops the amount from a refund's metadata without money.view", async () => {
    const html = await render();
    expect(html).not.toContain("1234.50");
    expect(html).not.toContain("amount");
    expect(html).toContain("refund.approve");
    expect(html).toContain("INR");
  });

  it("shows it with money.view", async () => {
    h.held.add("money.view");
    expect(await render()).toContain("1234.50");
  });
});
