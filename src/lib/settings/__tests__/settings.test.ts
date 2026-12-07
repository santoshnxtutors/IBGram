import { describe, expect, it } from "vitest";

import { DEFAULT_BUSINESS_HOURS } from "@/lib/leads/sla";
import { DEFAULT_POLICY, quoteCancellation } from "@/lib/sessions/cancellation";

import {
  SETTINGS_DEFAULTS,
  SETTINGS_KEYS,
  groupProblem,
  isMoneyGroup,
  parseGroup,
  parseStrict,
  type SettingsGroup,
} from "../types";

/**
 * The settings contract.
 *
 * Three things here are load-bearing, and each one has already been a defect in
 * some shape elsewhere in this codebase:
 *
 *   1. **An unconfigured environment must behave exactly as the code did
 *      before settings existed.** The whole phase is a no-op for anyone who
 *      never opens the page, and the only way that is true is if the defaults
 *      ARE the constants — not a retyped copy of them.
 *   2. **A stored value that cannot be read must not take a page down.** The
 *      cancellation policy is read on the path that prices a cancellation and
 *      the business hours on the path that creates a lead from the public
 *      contact form. Neither may throw because a row is malformed.
 *   3. **Every zod rule carries its own message.** The bundled zod renders
 *      "Invalid input" for any rule left without one, and a form that says
 *      "Invalid input" next to seven fields tells an operator nothing.
 */

const GROUPS = Object.keys(SETTINGS_KEYS) as SettingsGroup[];

describe("defaults are the constants, not a copy of them", () => {
  it("cancellation defaults to DEFAULT_POLICY exactly", () => {
    expect(SETTINGS_DEFAULTS.cancellation).toEqual(DEFAULT_POLICY);
  });

  it("business hours default to DEFAULT_BUSINESS_HOURS exactly", () => {
    expect(SETTINGS_DEFAULTS.businessHours).toEqual({
      startHour: DEFAULT_BUSINESS_HOURS.startHour,
      endHour: DEFAULT_BUSINESS_HOURS.endHour,
      workingDays: [...DEFAULT_BUSINESS_HOURS.workingDays],
    });
  });

  /**
   * The promise the phase makes in one assertion: an environment with no
   * settings row quotes the same fee it quoted yesterday.
   */
  it("an unconfigured environment quotes the same fee as the hardcoded policy", () => {
    const input = {
      scheduledAt: new Date("2026-03-02T10:00:00Z"),
      sessionValue: "2000",
      now: new Date("2026-03-02T00:00:00Z"),
      reason: "student" as const,
    };
    const fromDefault = quoteCancellation({ ...input, policy: DEFAULT_POLICY });
    const fromSettings = quoteCancellation({
      ...input,
      policy: parseGroup("cancellation", null).value,
    });
    expect(fromSettings.fee.toString()).toBe(fromDefault.fee.toString());
    expect(fromSettings.explanation).toBe(fromDefault.explanation);
  });

  it("every group has a default that satisfies its own schema", () => {
    for (const group of GROUPS) {
      expect(groupProblem(group, SETTINGS_DEFAULTS[group])).toBeNull();
    }
  });
});

describe("a bad stored value falls back instead of throwing", () => {
  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "24"],
    ["an array", [1, 2, 3]],
    ["the wrong shape", { freeHours: "soon" }],
    ["a fee above 100%", { ...DEFAULT_POLICY, lateFeePercent: 5000 }],
  ])("%s reads as the default", (_label, stored) => {
    const parsed = parseGroup("cancellation", stored);
    expect(parsed.value).toEqual(DEFAULT_POLICY);
  });

  it("reports WHICH of those was a row it could not read", () => {
    // Nothing stored is not a problem; a stored value it cannot read is.
    expect(parseGroup("cancellation", null).ok).toBe(true);
    expect(parseGroup("cancellation", { freeHours: "soon" }).ok).toBe(false);
  });

  it("keeps a good stored value", () => {
    const stored = { freeHours: 12, lateFeePercent: 40, noShowFeePercent: 80, consumesSession: false };
    expect(parseGroup("cancellation", stored)).toEqual({ value: stored, ok: true });
  });
});

describe("validation messages are written, never zod's fallback", () => {
  /**
   * The bundled zod renders "Invalid input" for a rule with no message. This
   * asserts the real sentence, so adding a rule without one fails here rather
   * than in front of an operator.
   */
  it.each([
    ["cancellation", { ...DEFAULT_POLICY, lateFeePercent: 150 }, /percentage between 0 and 100/],
    ["cancellation", { ...DEFAULT_POLICY, freeHours: -1 }, /between 0 and 720/],
    ["cancellation", { ...DEFAULT_POLICY, consumesSession: "yes" }, /yes or a no/],
    ["businessHours", { startHour: 9, endHour: 19, workingDays: [] }, /at least one working day/],
    ["businessHours", { startHour: 19, endHour: 9, workingDays: [1] }, /later than the opening hour/],
    ["businessHours", { startHour: 9, endHour: 30, workingDays: [1] }, /between 0 and 23/],
    ["site", { ...SETTINGS_DEFAULTS.site, domain: "ibgram.com" }, /full URL/],
    ["site", { ...SETTINGS_DEFAULTS.site, contactEmail: "nope" }, /@/],
    ["seo", { ...SETTINGS_DEFAULTS.seo, robots: "maybe" }, /index or noindex/],
    ["retention", { ...SETTINGS_DEFAULTS.retention, auditLog: 99_999 }, /keep forever/],
  ] as const)("%s rejects with a sentence", (group, value, pattern) => {
    const problem = groupProblem(group, value);
    expect(problem).not.toBeNull();
    expect(problem).not.toMatch(/^Invalid input$/);
    expect(problem).toMatch(pattern);
  });
});

describe("the save path narrows before it writes", () => {
  it("returns null for anything the schema refuses", () => {
    expect(parseStrict("cancellation", { ...DEFAULT_POLICY, lateFeePercent: 150 })).toBeNull();
  });

  it("strips a key nobody declared rather than storing it", () => {
    const value = parseStrict("cancellation", { ...DEFAULT_POLICY, tutorSharePercent: 90 });
    expect(value).toEqual(DEFAULT_POLICY);
    expect(value).not.toHaveProperty("tutorSharePercent");
  });
});

describe("the money groups are named", () => {
  it("cancellation is one, so its save needs a confirmed reason", () => {
    expect(isMoneyGroup("cancellation")).toBe(true);
  });

  it("a descriptive group is not", () => {
    expect(isMoneyGroup("seo")).toBe(false);
  });
});

describe("keys", () => {
  it("are unique and namespaced, so nothing collides with another feature's row", () => {
    const keys = GROUPS.map((group) => SETTINGS_KEYS[group]);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key.startsWith("settings.")).toBe(true);
    // The one SiteSetting row that predates this surface, which must not be
    // in the range these keys claim.
    expect(keys).not.toContain("notifications.email.halted");
  });
});
