import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  userTimezone: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
  studentProfile: { findMany: vi.fn() },
  city: { findMany: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const { saveZone, savedZones, studentZones } = await import("../student-zones");

beforeEach(() => {
  vi.clearAllMocks();
  db.userTimezone.findMany.mockResolvedValue([]);
  db.studentProfile.findMany.mockResolvedValue([]);
  db.city.findMany.mockResolvedValue([]);
});

describe("where a student is", () => {
  it("takes their saved zone, then their contact window, then their city, and leaves the rest unknown", async () => {
    db.userTimezone.findMany.mockResolvedValue([{ userId: "saved", timezone: "America/New_York" }]);
    db.studentProfile.findMany.mockResolvedValue([
      { userId: "contact", city: "Dubai", contactTimezone: "Europe/Lisbon" },
      { userId: "city", city: " lisbon ", contactTimezone: null },
      { userId: "nowhere", city: "Atlantis", contactTimezone: null },
    ]);
    db.city.findMany.mockResolvedValue([{ name: "Lisbon", timezone: "Europe/Lisbon" }]);

    const zones = await studentZones(["saved", "contact", "city", "nowhere", null]);

    expect(Object.fromEntries(zones)).toEqual({
      saved: "America/New_York",
      contact: "Europe/Lisbon",
      city: "Europe/Lisbon",
    });
    // The saved student is not looked up again.
    expect(db.studentProfile.findMany.mock.calls[0]?.[0]).toMatchObject({ where: { userId: { in: ["contact", "city", "nowhere"] } } });
  });

  it("reads a missing table as not known instead of failing the page", async () => {
    db.userTimezone.findMany.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "P2021" }));
    expect((await savedZones(["u-1"])).size).toBe(0);
  });
});

describe("saving a zone", () => {
  it("never lets this device overwrite a zone the person chose", async () => {
    db.userTimezone.findUnique.mockResolvedValue({ timezone: "Europe/Lisbon", source: "chosen" });
    expect(await saveZone("u-1", "Asia/Kolkata", "device")).toBe(true);
    expect(db.userTimezone.upsert).not.toHaveBeenCalled();
  });

  it("lets a person's own choice replace a device read", async () => {
    db.userTimezone.findUnique.mockResolvedValue({ timezone: "Asia/Kolkata", source: "device" });
    await saveZone("u-1", "Asia/Dubai", "chosen");
    expect(db.userTimezone.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { timezone: "Asia/Dubai", source: "chosen" } }),
    );
  });

  it("refuses a zone the runtime does not know", async () => {
    expect(await saveZone("u-1", "Mars/Olympus", "chosen")).toBe(false);
    expect(db.userTimezone.upsert).not.toHaveBeenCalled();
  });
});
