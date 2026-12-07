import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_BUSINESS_HOURS } from "@/lib/leads/sla";
import { DEFAULT_POLICY } from "@/lib/sessions/cancellation";

import { SETTINGS_KEYS } from "../types";

/**
 * Reading settings must never fail.
 *
 * `activeCancellationPolicy()` sits on the path that prices a cancellation and
 * `activeBusinessHours()` on the path that creates a lead from the public
 * contact form. If either throws because the `SiteSetting` table has not been
 * migrated, or because a row holds nonsense, the result is a 500 on a money
 * action and a 500 on the contact form.
 *
 * The missing-table case is matched by CODE (P2021 / 42P01 / P2022 / 42703),
 * never by message text — a message match breaks silently the day Prisma
 * rewords it, and the failure mode is the public form going down.
 */

const db = vi.hoisted(() => ({ siteSetting: { findMany: vi.fn() } }));
vi.mock("@/lib/db", () => ({ prisma: db }));

// `react.cache` memoises per request; in a test there is no request, so each
// import gets its own module instance and the memo must be reset between cases.
async function freshStore() {
  vi.resetModules();
  return import("../store");
}

function row(key: string, value: unknown) {
  return { key, value, updatedAt: new Date("2026-04-01T09:00:00.000Z") };
}

beforeEach(() => {
  db.siteSetting.findMany.mockReset();
});

describe("a missing table reads as the built-in defaults", () => {
  it.each([["P2021"], ["42P01"], ["P2022"], ["42703"]])("%s does not throw", async (code) => {
    db.siteSetting.findMany.mockRejectedValue(Object.assign(new Error("boom"), { code }));
    const store = await freshStore();

    await expect(store.activeCancellationPolicy()).resolves.toEqual(DEFAULT_POLICY);
    await expect(store.activeBusinessHours()).resolves.toEqual({
      startHour: DEFAULT_BUSINESS_HOURS.startHour,
      endHour: DEFAULT_BUSINESS_HOURS.endHour,
      workingDays: [...DEFAULT_BUSINESS_HOURS.workingDays],
    });
    await expect(store.maintenanceState()).resolves.toMatchObject({ on: false });
  });

  it("finds the code on a wrapped cause too", async () => {
    db.siteSetting.findMany.mockRejectedValue(
      Object.assign(new Error("wrapped"), { cause: Object.assign(new Error("inner"), { code: "42P01" }) }),
    );
    const store = await freshStore();
    await expect(store.activeCancellationPolicy()).resolves.toEqual(DEFAULT_POLICY);
  });

  it("says so, so the admin surface can explain rather than show a 500", async () => {
    db.siteSetting.findMany.mockRejectedValue(Object.assign(new Error("boom"), { code: "P2021" }));
    const store = await freshStore();
    const snapshot = await store.readSettings();
    expect(snapshot.schemaGap).toMatch(/SiteSetting table/);
  });
});

describe("any OTHER database failure still propagates", () => {
  /**
   * A dropped connection is not "the schema has not been migrated". Treating
   * one as the other would quietly serve the default fee during an outage,
   * which is a money decision made by a network blip.
   */
  it("does not swallow a connection error", async () => {
    db.siteSetting.findMany.mockRejectedValue(Object.assign(new Error("connection lost"), { code: "P1001" }));
    const store = await freshStore();
    await expect(store.activeCancellationPolicy()).rejects.toThrow("connection lost");
  });
});

describe("a configured row is what the callers get", () => {
  it("returns the stored policy, not the constant", async () => {
    db.siteSetting.findMany.mockResolvedValue([
      row(SETTINGS_KEYS.cancellation, {
        freeHours: 12,
        lateFeePercent: 40,
        noShowFeePercent: 75,
        consumesSession: false,
      }),
    ]);
    const store = await freshStore();
    await expect(store.activeCancellationPolicy()).resolves.toEqual({
      freeHours: 12,
      lateFeePercent: 40,
      noShowFeePercent: 75,
      consumesSession: false,
    });
  });

  it("carries the row version, so a stale form cannot overwrite a newer save", async () => {
    db.siteSetting.findMany.mockResolvedValue([row(SETTINGS_KEYS.cancellation, DEFAULT_POLICY)]);
    const store = await freshStore();
    const snapshot = await store.readSettings();
    expect(snapshot.cancellation.version).toBe("2026-04-01T09:00:00.000Z");
    // No row at all means there is nothing to compare against.
    expect(snapshot.seo.version).toBeNull();
  });

  /**
   * One query for all six groups, not one per group. (Per-REQUEST memoisation
   * is React cache(), which does nothing outside a request scope, so it
   * cannot be asserted here — what can be is that a single read covers the
   * whole set rather than fetching a key at a time.)
   */
  it("reads every group in ONE query", async () => {
    db.siteSetting.findMany.mockResolvedValue([]);
    const store = await freshStore();
    await store.readSettings();
    expect(db.siteSetting.findMany).toHaveBeenCalledTimes(1);
    const where = db.siteSetting.findMany.mock.calls[0][0].where.key.in;
    expect(where).toEqual(expect.arrayContaining(Object.values(SETTINGS_KEYS)));
  });
});

describe("an unreadable row serves the default and admits it", () => {
  it("does not hand a caller a half-parsed policy", async () => {
    db.siteSetting.findMany.mockResolvedValue([
      row(SETTINGS_KEYS.cancellation, { freeHours: 12, lateFeePercent: "forty" }),
    ]);
    const store = await freshStore();
    await expect(store.activeCancellationPolicy()).resolves.toEqual(DEFAULT_POLICY);

    const snapshot = await store.readSettings();
    expect(snapshot.cancellation.unreadable).toBe(true);
    expect(snapshot.cancellation.configured).toBe(false);
  });
});

describe("the maintenance notice is never empty", () => {
  it("falls back to a sentence that promises nothing", async () => {
    db.siteSetting.findMany.mockResolvedValue([
      row(SETTINGS_KEYS.maintenance, { on: true, message: "   ", until: "" }),
    ]);
    const store = await freshStore();
    const state = await store.maintenanceState();
    expect(state.on).toBe(true);
    expect(state.message.trim().length).toBeGreaterThan(10);
  });
});
