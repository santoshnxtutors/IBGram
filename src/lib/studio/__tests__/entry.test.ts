import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A reload is a new page of the same tab: a fresh copy of this module reading
 * the storage the last one wrote. Each test gets one, so what one page has
 * itself gone into never leaks into the next.
 */
const page = async () => {
  vi.resetModules();
  return import("../entry");
};

const CHOICE = { cameraId: "cam-1", microphoneId: null, video: true, micOn: true, camOn: false };
const HOUR = 60 * 60_000;

beforeEach(() => {
  sessionStorage.clear();
});

describe("a tab coming back into a class", () => {
  it("finds what the last page went in with", async () => {
    (await page()).keepEntry("ts_1", CHOICE, 1_000);
    const reloaded = await page();
    expect(reloaded.hasEntry("ts_1")).toBe(true);
    expect(reloaded.keptEntry("ts_1", 1_000 + HOUR)).toEqual(CHOICE);
  });

  it("is not this page walking back in: that is a new entry, and gets the check", async () => {
    const same = await page();
    same.keepEntry("ts_1", CHOICE, 1_000);
    expect(same.hasEntry("ts_1")).toBe(false);
    expect(same.keptEntry("ts_1", 1_000)).toBeNull();
  });

  it("trusts nothing older than the longest lesson", async () => {
    (await page()).keepEntry("ts_1", CHOICE, 1_000);
    const reloaded = await page();
    expect(reloaded.keptEntry("ts_1", 1_000 + 4 * HOUR)).toEqual(CHOICE);
    expect(reloaded.keptEntry("ts_1", 1_000 + 4 * HOUR + 1)).toBeNull();
  });

  it("is forgotten when the class was left on purpose, so the next page of the tab gets the check", async () => {
    const left = await page();
    left.keepEntry("ts_1", CHOICE, 1_000);
    left.keepEntry("ts_2", CHOICE, 1_000);
    left.forgetEntry("ts_1");
    const back = await page();
    expect(back.hasEntry("ts_1")).toBe(false);
    expect(back.keptEntry("ts_1", 1_000)).toBeNull();
    // Another class this tab is in keeps its own.
    expect(back.keptEntry("ts_2", 1_000)).toEqual(CHOICE);
  });

  it("belongs to one class, and shrugs off anything it cannot read", async () => {
    (await page()).keepEntry("ts_1", CHOICE, 1_000);
    sessionStorage.setItem("ibgram.studio.entered.ts_2", "{not json");
    const reloaded = await page();
    expect(reloaded.hasEntry("ts_3")).toBe(false);
    expect(reloaded.keptEntry("ts_2", 1_000)).toBeNull();
  });
});
