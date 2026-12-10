import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A tutor's own save, and what it may change about price and identity.
 *
 * The rate went straight from the form to the row — any amount up to 100,000,
 * in any currency, with no record of who set it — and an approved tutor could
 * swap currency (re-pricing every package families had been quoted) or rename
 * the public link that search engines and families already used.
 *
 *   1. A rate the tutor sets sits inside the platform band (Decision 4),
 *      checked in INR through the latest exchange rate.
 *   2. A rate ops set outside the band survives the tutor saving other fields.
 *   3. Once approved, currency and slug are fixed.
 *   4. Every rate change by the tutor leaves an audit row with before and after.
 */

type Args = { where?: Record<string, unknown>; data?: Record<string, unknown> };

const db = vi.hoisted(() => ({
  existing: null as Record<string, unknown> | null,
  fx: null as { rate: string } | null,
  calls: [] as Array<{ model: string; method: string; args: Args }>,
}));

vi.mock("../../../lib/prisma", () => {
  const answer = (model: string, method: string, args: Args) => {
    if (model === "tutor" && method === "findUnique") return args.where?.userId ? db.existing : null;
    if (model === "tutor" && method === "update") return db.existing;
    if (model === "fxRate") return db.fx;
    if (method === "findMany") return [];
    if (method === "findFirst") return { id: `${model}-1`, name: "Gurugram", slug: "gurugram" };
    return { id: `${model}-1`, name: "Gurugram", slug: "gurugram" };
  };
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_, method: string) => async (args: Args) => {
          db.calls.push({ model: name, method, args });
          return answer(name, method, args);
        },
      },
    );
  const tx = new Proxy({}, { get: (_, name: string) => model(name) });
  const prisma = {
    user: { findFirst: async () => ({ email: "t@example.com", accountType: "tutor", avatarUrl: null }) },
    // The read-back after the save is not under test: stop once the write commits.
    $transaction: async (work: (t: unknown) => Promise<unknown>) => {
      await work(tx);
      throw new Error("COMMITTED");
    },
  };
  return { prisma };
});

const { RATE_BAND_INR, rateBandProblem, upsertMyTutorProfile } = await import("../tutor-profile.service");

const body = (over: Record<string, unknown> = {}) => ({
  displayName: "Vikram Mehta",
  phone: "+91 9876543210",
  email: "t@example.com",
  country: "in",
  countryName: "India",
  state: "Haryana",
  city: "Gurugram",
  teachingModes: ["online"],
  ibSubjects: ["Physics"],
  hourlyRate: "2500",
  currency: "INR",
  slug: "",
  ...over,
});

const tutor = (over: Record<string, unknown> = {}) => ({
  id: "t-1",
  userId: "u-1",
  slug: "vikram-mehta",
  approved: true,
  hourlyRate: { toString: () => "2500" },
  currency: "INR",
  avatarUrl: null,
  profile: null,
  ...over,
});

const audits = () => db.calls.filter((c) => c.model === "auditLog" && c.method === "create").map((c) => c.args.data);
const tutorWrites = () => db.calls.filter((c) => c.model === "tutor" && (c.method === "update" || c.method === "create"));

beforeEach(() => {
  db.existing = tutor();
  db.fx = null;
  db.calls = [];
});

describe("rateBandProblem", () => {
  it("passes a rate inside the band and refuses one either side", () => {
    expect(rateBandProblem("2500", "INR", 1)).toBeNull();
    expect(rateBandProblem(String(RATE_BAND_INR.min - 1), "INR", 1)).toMatch(/run from 300 to 25,000 INR/);
    expect(rateBandProblem(String(RATE_BAND_INR.max + 1), "INR", 1)).not.toBeNull();
  });

  it("checks another currency through its exchange rate", () => {
    expect(rateBandProblem("60", "USD", 84)).toBeNull();
    expect(rateBandProblem("400", "USD", 84)).toMatch(/run from 4 to 297 USD/);
  });

  it("refuses a currency it cannot price, rather than waving the rate through", () => {
    expect(rateBandProblem("60", "NPR", null)).toMatch(/cannot check a rate in NPR/);
  });
});

describe("upsertMyTutorProfile", () => {
  it("refuses a new rate outside the band and writes nothing", async () => {
    await expect(upsertMyTutorProfile("u-1", body({ hourlyRate: "90000" }))).rejects.toMatchObject({ code: "RATE_OUT_OF_BAND" });
    expect(tutorWrites()).toEqual([]);
  });

  it("keeps an out-of-band rate ops set when the tutor saves other fields", async () => {
    db.existing = tutor({ hourlyRate: { toString: () => "40000.00" } });

    await expect(upsertMyTutorProfile("u-1", body({ hourlyRate: "40000" }))).rejects.toThrow("COMMITTED");
    expect(audits()).toEqual([]);
  });

  it("locks the currency once approved", async () => {
    await expect(upsertMyTutorProfile("u-1", body({ currency: "USD", hourlyRate: "60" }))).rejects.toMatchObject({ code: "CURRENCY_LOCKED" });
    expect(tutorWrites()).toEqual([]);
  });

  it("locks the public link once approved", async () => {
    await expect(upsertMyTutorProfile("u-1", body({ slug: "best-physics-tutor" }))).rejects.toMatchObject({ code: "SLUG_LOCKED" });
    expect(tutorWrites()).toEqual([]);
  });

  it("lets a profile still in review change both", async () => {
    db.existing = tutor({ approved: false });
    db.fx = { rate: "84" };

    await expect(upsertMyTutorProfile("u-1", body({ currency: "USD", hourlyRate: "60", slug: "vikram-physics" }))).rejects.toThrow("COMMITTED");
    expect(tutorWrites()[0]?.args.data).toMatchObject({ currency: "USD", hourlyRate: "60", slug: "vikram-physics" });
  });

  it("keeps the current currency when an older client sends none", async () => {
    db.existing = tutor({ currency: "AED", hourlyRate: { toString: () => "300" } });

    await expect(upsertMyTutorProfile("u-1", body({ currency: undefined, hourlyRate: "300" }))).rejects.toThrow("COMMITTED");
    expect(tutorWrites()[0]?.args.data).toMatchObject({ currency: "AED" });
  });

  it("records the tutor's rate change with what it replaced", async () => {
    await expect(upsertMyTutorProfile("u-1", body({ hourlyRate: "3000" }))).rejects.toThrow("COMMITTED");

    expect(audits()).toEqual([
      expect.objectContaining({
        actorId: "u-1",
        action: "tutor.rate_changed",
        entityType: "Tutor",
        entityId: "t-1",
        beforeJson: { hourlyRate: "2500", currency: "INR" },
        afterJson: { hourlyRate: "3000", currency: "INR", by: "tutor" },
      }),
    ]);
  });
});
