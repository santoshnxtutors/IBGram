import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { teachingHoliday: { findMany: (...a: unknown[]) => findMany(...a) } } }));
vi.mock("../access", () => ({ isMissingTableError: () => false }));

const { closureProblem } = await import("../holiday-reads");

const day = (scope: string, extra: Record<string, string> = {}) => ({
  id: `h-${scope}`,
  scope,
  tutorId: null,
  studentId: null,
  name: "Diwali",
  startDate: "2099-11-05",
  endDate: "2099-11-05",
  timezone: "Asia/Kolkata",
  startTime: null,
  endTime: null,
  isActive: true,
  ...extra,
});

const booking = { tutorId: "tutor-1", studentId: "student-1", at: new Date("2099-11-05T10:00:00.000Z"), durationMinutes: 60, zone: "Asia/Kolkata" };

describe("closureProblem", () => {
  beforeEach(() => {
    findMany.mockReset();
  });

  it("refuses a class inside a platform closure", async () => {
    findMany.mockResolvedValue([day("platform")]);
    expect(await closureProblem(booking)).toMatch(/falls inside a closure .*Diwali/);
  });

  it("refuses a class inside this tutor's leave", async () => {
    findMany.mockResolvedValue([day("tutor", { tutorId: "tutor-1" })]);
    expect(await closureProblem(booking)).not.toBeNull();
  });

  it("ignores another tutor's leave", async () => {
    findMany.mockResolvedValue([day("tutor", { tutorId: "tutor-2" })]);
    expect(await closureProblem(booking)).toBeNull();
  });

  it("books normally when holidays cannot be read", async () => {
    findMany.mockRejectedValue(new Error("down"));
    expect(await closureProblem(booking)).toBeNull();
  });
});
