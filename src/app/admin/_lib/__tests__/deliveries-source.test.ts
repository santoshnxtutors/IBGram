import { beforeEach, describe, expect, it, vi } from "vitest";

/** One provider's event log is the inbox scoped by `source` — rows and counts alike. */

vi.mock("server-only", () => ({}));

const integrationEvent = vi.hoisted(() => ({
  findMany: vi.fn(async () => [] as unknown[]),
  count: vi.fn(async () => 0),
}));
vi.mock("@/lib/db", () => ({ prisma: { integrationEvent } }));
vi.mock("@/lib/integrations/probe", () => ({ probeIntegration: vi.fn() }));
vi.mock("@/lib/integrations/inbox", () => ({ recordOutbound: vi.fn() }));
vi.mock("../access", () => ({
  isMissingTableError: () => false,
  requireCapability: vi.fn(async () => undefined),
  requireConfirmed: vi.fn(async () => undefined),
}));
vi.mock("../audit", () => ({ mutateAs: vi.fn() }));

const { loadDeliveries } = await import("../integrations-admin");

const wheres = () => integrationEvent.count.mock.calls.map((call) => (call as unknown as [{ where: object }])[0].where);

beforeEach(() => vi.clearAllMocks());

describe("loadDeliveries source scope", () => {
  it("scopes the rows and every count to one provider", async () => {
    await loadDeliveries("failed", "razorpay");

    expect(integrationEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { source: "razorpay", status: "failed" } }),
    );
    expect(wheres()).toEqual([
      { source: "razorpay", status: "failed" },
      { source: "razorpay", status: "failed" },
      { source: "razorpay", status: "rejected" },
      { source: "razorpay", direction: "in" },
      { source: "razorpay", replayCount: { gt: 0 } },
    ]);
  });

  it("reads every provider when no source is given", async () => {
    await loadDeliveries("in");

    expect(integrationEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { direction: "in" } }));
    expect(wheres()).not.toContainEqual(expect.objectContaining({ source: expect.anything() }));
  });
});
