import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Recording a parent's consent.
 *
 *   - The lessons a consent hold kept back are written then and there, as the
 *     payer was promised, instead of waiting for someone to reopen the result
 *     page.
 *   - The address stored as consent evidence is the one nginx saw, not the
 *     first X-Forwarded-For entry, which the client writes.
 */

const h = vi.hoisted(() => ({
  create: vi.fn(async () => ({ id: "consent_1" })),
  findMany: vi.fn(),
  fulfil: vi.fn(async () => ({ state: "package" })),
}));

vi.mock("@/lib/db", () => {
  const tx = { consentRecord: { create: h.create }, auditLog: { create: vi.fn(async () => ({})) } };
  return { prisma: { ...tx, payment: { findMany: h.findMany }, $transaction: async (run: (t: typeof tx) => unknown) => run(tx) } };
});
// A linked parent, agreeing for their child `stu_1`.
vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => ({ id: "par_1" }) }));
vi.mock("@/lib/student/payments", () => ({ loadChildren: async () => [{ studentId: "stu_1", name: null, allowed: ["money"] }] }));
vi.mock("@/lib/notify/user", () => ({ notifyUsers: vi.fn() }));
vi.mock("@/lib/booking/checkout-loader", () => ({ fulfilPackage: h.fulfil }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({ "x-forwarded-for": "1.1.1.1, 9.9.9.9", "x-real-ip": "9.9.9.9", "user-agent": "Safari" }),
}));

const { recordParentConsent } = await import("../consent-actions");

const agree = () => {
  const form = new FormData();
  form.set("agreed", "yes");
  form.set("child", "stu_1");
  return recordParentConsent(form);
};

beforeEach(() => {
  vi.clearAllMocks();
  h.findMany.mockResolvedValue([{ orderId: "order_held" }]);
});

describe("recordParentConsent", () => {
  it("writes the package the consent hold kept back", async () => {
    await agree();

    expect(h.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { studentId: "stu_1", status: "paid", packages: { none: {} } } }),
    );
    expect(h.fulfil).toHaveBeenCalledWith("order_held");
  });

  it("still records the agreement when that retry fails", async () => {
    h.fulfil.mockRejectedValue(new Error("gateway down"));

    await expect(agree()).resolves.toBeUndefined();
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it("stores the address nginx saw", async () => {
    await agree();

    expect((h.create.mock.calls[0] as unknown as [{ data: { ipAddress: string } }])[0].data.ipAddress).toBe("9.9.9.9");
  });
});
