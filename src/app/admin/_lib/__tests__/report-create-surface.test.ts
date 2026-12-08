import { describe, expect, it, vi } from "vitest";

/** A report on a list the sender cannot count is refused when it is created. */

const h = vi.hoisted(() => ({ surface: "payments", mutate: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));
vi.mock("@/lib/db", () => ({
  prisma: { savedView: { findUnique: async () => ({ staffId: "staff-1", name: "Overdue", surface: h.surface }) } },
}));
vi.mock("../access", () => ({
  getStaffContext: async () => ({ staffId: "staff-1", capabilities: new Set(["data.export"]) }),
  isMissingTableError: () => false,
  requireConfirmed: vi.fn(),
}));
vi.mock("../audit", () => ({ mutate: h.mutate }));

import { createReport } from "../reports";

const INPUT = { savedViewId: "v1", name: "Weekly", cadence: "weekly", sendHour: 8, recipients: ["ops@example.com"] };

describe("createReport on a list that cannot be counted", () => {
  it.each(["people", "sessions", "payments", "families", "students", "demand"])("refuses %s", async (surface) => {
    h.surface = surface;
    await expect(createReport(INPUT)).rejects.toThrow("would never be sent");
    expect(h.mutate).not.toHaveBeenCalled();
  });
});
