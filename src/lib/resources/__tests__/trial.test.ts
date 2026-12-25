import { describe, expect, it } from "vitest";

import { keepSelling } from "../importer";
import { offerDetailErrors } from "../offer";
import {
  admitMock,
  admitQuestions,
  admitSolutions,
  coveredByPaid,
  decideTrial,
  emptyUsage,
  isTrialFull,
  istDay,
  limitedAccount,
  readUsage,
  spreadByDifficulty,
  summariseUsage,
  TRIAL_DEFAULTS,
  trialFullMessage,
  trialLimitErrors,
  trialLimitsOf,
  type Candidate,
  type TrialUsage,
} from "../trial";

/**
 * Trial limits (owner, 24 Dec 2026): a paid 7-day trial opens a share of the
 * course, not all of it: 150 questions, 5 per topic, 40 an India day, 60
 * solutions, 1 mock, 2 Paper 3 investigations, 30 sets an hour; any of them
 * overridable per trial product in details.trial.limits.
 */

const NOON_IST = new Date("2026-12-25T06:30:00Z");
const qs = (n: number, topic: string, from = 0, p3 = false): Candidate[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${topic}-${from + i}`, topic, p3 }));

describe("limits", () => {
  it("defaults to the owner's starting values", () => {
    expect(TRIAL_DEFAULTS).toEqual({ maxQuestions: 150, perTopic: 5, perDay: 40, maxSolutions: 60, mocks: 1, p3: 2, setsPerHour: 30 });
    expect(trialLimitsOf({})).toEqual(TRIAL_DEFAULTS);
    expect(trialLimitsOf(undefined)).toEqual(TRIAL_DEFAULTS);
  });

  it("takes overrides from details.trial.limits and keeps the defaults for the rest", () => {
    expect(trialLimitsOf({ limits: { maxQuestions: 200, mocks: 2 } })).toEqual({ ...TRIAL_DEFAULTS, maxQuestions: 200, mocks: 2 });
    // A bad stored value never loosens a limit: the default stands.
    expect(trialLimitsOf({ limits: { perTopic: -1, perDay: 2.5, mocks: "9" as unknown as number } })).toEqual(TRIAL_DEFAULTS);
  });

  it("rejects bad overrides in the validator", () => {
    expect(trialLimitErrors(undefined)).toEqual([]);
    expect(trialLimitErrors({ maxQuestions: 200, mocks: 0 })).toEqual([]);
    expect(trialLimitErrors([])).toHaveLength(1);
    expect(trialLimitErrors({ maxQuestion: 200 })[0]).toMatch(/maxQuestion is not a trial limit/);
    expect(trialLimitErrors({ perTopic: -1 })[0]).toMatch(/perTopic is a whole number/);
    expect(trialLimitErrors({ perDay: 2.5 })[0]).toMatch(/perDay/);
    expect(trialLimitErrors({ setsPerHour: 0 })[0]).toMatch(/setsPerHour is a whole number from 1 to 120/);
    expect(trialLimitErrors({ setsPerHour: 500 })).toHaveLength(1);

    expect(offerDetailErrors("dp-maths-aa-trial", { trial: { course: "dp-maths-aa", limits: { maxQuestions: 200 } } })).toEqual([]);
    expect(offerDetailErrors("dp-maths-aa-trial", { trial: { course: "dp-maths-aa", limits: { mocks: -2 } } })).toEqual(["details.trial.limits.mocks is a whole number from 0 to 100"]);
  });

  it("keeps the trial, limits included, when a re-import leaves it out", () => {
    const stored = { includes: ["dp-maths-aa-hl", "dp-maths-aa-sl"], trial: { course: "dp-maths-aa", limits: { maxQuestions: 200 } } };
    expect(keepSelling(stored, { outline: ["x"] }).trial).toEqual(stored.trial);
  });

  it("writes the owner's message, with the trial's own price", () => {
    expect(trialFullMessage(35)).toBe("Your 7-day trial has opened its share of this course. Unlock the full course: your $35 counts towards it.");
    expect(trialFullMessage(34.5)).toContain("$34.50");
    expect(isTrialFull(trialFullMessage())).toBe(true);
    expect(isTrialFull("Something went wrong")).toBe(false);
  });
});

describe("questions opened", () => {
  it("caps each topic at 5 and serves the same 5 again", () => {
    const first = admitQuestions(emptyUsage(), TRIAL_DEFAULTS, qs(8, "algebra"), NOON_IST);
    expect([...first.allowed]).toEqual(["algebra-0", "algebra-1", "algebra-2", "algebra-3", "algebra-4"]);
    expect(first.blocked).toBe(true);
    const again = admitQuestions(first.next, TRIAL_DEFAULTS, qs(8, "algebra"), NOON_IST);
    expect(again.allowed.size).toBe(5);
    expect(again.added).toEqual([]);
    // Another topic has its own five.
    expect(admitQuestions(first.next, TRIAL_DEFAULTS, qs(3, "calculus"), NOON_IST).added).toHaveLength(3);
  });

  it("caps an India day at 40, and the count starts again after IST midnight", () => {
    let usage: TrialUsage = emptyUsage();
    for (let t = 0; t < 8; t += 1) usage = admitQuestions(usage, TRIAL_DEFAULTS, qs(5, `t${t}`), NOON_IST).next;
    expect(Object.keys(usage.q)).toHaveLength(40);
    const late = new Date("2026-12-25T18:29:00Z"); // 23:59 IST, same India day
    expect(istDay(late)).toBe("2026-12-25");
    expect(admitQuestions(usage, TRIAL_DEFAULTS, qs(5, "t9"), late)).toMatchObject({ added: [], blocked: true });
    const next = new Date("2026-12-25T18:31:00Z"); // 00:01 IST on the 26th, still the 25th in UTC
    expect(istDay(next)).toBe("2026-12-26");
    expect(admitQuestions(usage, TRIAL_DEFAULTS, qs(5, "t9"), next).added).toHaveLength(5);
  });

  it("caps the whole trial at 150", () => {
    let usage: TrialUsage = emptyUsage();
    const limits = { ...TRIAL_DEFAULTS, perDay: 1000 };
    for (let t = 0; t < 40; t += 1) usage = admitQuestions(usage, limits, qs(5, `t${t}`), NOON_IST).next;
    expect(Object.keys(usage.q)).toHaveLength(150);
    const more = admitQuestions(usage, limits, [...qs(2, "t0"), ...qs(2, "new")], NOON_IST);
    expect(more.added).toEqual([]);
    expect(more.blocked).toBe(true);
    // What was opened before still opens.
    expect(more.allowed.has("t0-0")).toBe(true);
  });

  it("counts Paper 3 investigations against p3 (2), not their topic", () => {
    const out = admitQuestions(emptyUsage(), TRIAL_DEFAULTS, qs(4, "proof", 0, true), NOON_IST);
    expect(out.added).toEqual(["proof-0", "proof-1"]);
    expect(out.blocked).toBe(true);
    expect(summariseUsage(out.next, TRIAL_DEFAULTS, NOON_IST)).toMatchObject({ questions: 2, p3: 2, today: 2 });
    // The topic's ordinary five are untouched.
    expect(admitQuestions(out.next, TRIAL_DEFAULTS, qs(5, "proof", 10), NOON_IST).added).toHaveLength(5);
  });

  it("uses overrides", () => {
    const limits = trialLimitsOf({ limits: { perTopic: 2, maxQuestions: 3 } });
    const out = admitQuestions(emptyUsage(), limits, [...qs(3, "a"), ...qs(3, "b")], NOON_IST);
    expect(out.added).toEqual(["a-0", "a-1", "b-0"]);
  });

  it("spreads a topic's new questions across difficulties", () => {
    const items = [1, 1, 1, 2, 2, 3, 4].map((difficulty, i) => ({ id: `q${i}`, difficulty }));
    expect(spreadByDifficulty(items).map((q) => q.difficulty)).toEqual([1, 2, 3, 4, 1, 2, 1]);
  });

  it("reads a damaged stored state as nothing opened", () => {
    expect(readUsage(null)).toEqual(emptyUsage());
    expect(readUsage({ q: { a: { t: "x", d: "2026-12-25" }, b: "junk" }, s: ["a", "a", 3], m: "no" })).toEqual({ q: { a: { t: "x", d: "2026-12-25" } }, s: ["a"], m: [] });
  });
});

describe("solutions and mocks", () => {
  it("shows 60 worked solutions, then marks without them", () => {
    const ids = Array.from({ length: 70 }, (_, i) => `q${i}`);
    const out = admitSolutions(emptyUsage(), TRIAL_DEFAULTS, ids);
    expect(out.allowed.size).toBe(60);
    expect(out.blocked).toBe(true);
    expect(out.allowed.has("q61")).toBe(false);
    // A solution already shown is shown again.
    expect(admitSolutions(out.next, TRIAL_DEFAULTS, ["q3", "q65"])).toMatchObject({ added: [], blocked: true });
    expect(admitSolutions(out.next, TRIAL_DEFAULTS, ["q3"]).allowed.has("q3")).toBe(true);
  });

  it("opens one mock paper, the one picked first, and keeps it open", () => {
    const first = admitMock(emptyUsage(), TRIAL_DEFAULTS, "hl-mock-2-p2");
    expect(first).toMatchObject({ ok: true, added: true });
    expect(admitMock(first.next, TRIAL_DEFAULTS, "hl-mock-2-p2")).toMatchObject({ ok: true, added: false });
    expect(admitMock(first.next, TRIAL_DEFAULTS, "hl-mock-1-p1").ok).toBe(false);
    expect(admitMock(first.next, trialLimitsOf({ limits: { mocks: 2 } }), "hl-mock-1-p1").ok).toBe(true);
  });

  it("flags a trial near a cap", () => {
    const usage = admitSolutions(emptyUsage(), TRIAL_DEFAULTS, Array.from({ length: 48 }, (_, i) => `q${i}`)).next;
    expect(summariseUsage(usage, TRIAL_DEFAULTS, NOON_IST).near).toBe(true);
    expect(summariseUsage(emptyUsage(), TRIAL_DEFAULTS, NOON_IST).near).toBe(false);
  });
});

describe("who is limited", () => {
  const trials = new Set(["dp-maths-aa-trial"]);
  const open = { years: [1, 2], extended: true };
  const hl = (scopes: string[]) => ({ years: [1, 2], tier: "extended" as const, scopes });
  const sl = (scopes: string[]) => ({ years: [1, 2], tier: "standard" as const, scopes });

  it("limits a learner whose only access is the trial", () => {
    const out = decideTrial([hl(["product:dp-maths-aa-trial"]), sl(["product:dp-maths-aa-trial"])], trials, open);
    expect(out).toEqual({ trialSlug: "dp-maths-aa-trial", paid: { standard: [], extended: [] } });
  });

  it("does not limit a learner who also holds the full course, an exam pass, a seat or the Family Pass", () => {
    for (const scope of ["product:dp-maths-aa-hl", "product:dp-maths-aa-exam-2027", "product:family-pass", "all"]) {
      expect(decideTrial([hl(["product:dp-maths-aa-trial", scope]), sl(["product:dp-maths-aa-trial", scope])], trials, open)).toBeNull();
    }
  });

  it("limits only the HL part for a learner who bought SL", () => {
    const out = decideTrial([hl(["product:dp-maths-aa-trial"]), sl(["product:dp-maths-aa-trial", "product:dp-maths-aa-sl"])], trials, open);
    expect(out?.paid).toEqual({ standard: [1, 2], extended: [] });
    expect(coveredByPaid({ year: null, extended: false }, out!.paid)).toBe(true);
    expect(coveredByPaid({ year: 1, extended: true }, out!.paid)).toBe(false);
  });

  it("adds up paid access by year and tier together: HL year 1 + SL year 2 does not pay for HL year 2", () => {
    const year = (y: number, tier: "standard" | "extended", scopes: string[]) => ({ years: [y], tier, scopes });
    const siblings = [
      year(1, "extended", ["product:hl-1"]),
      year(2, "standard", ["product:sl-2"]),
      year(2, "extended", ["product:dp-maths-aa-trial"]),
    ];
    const out = decideTrial(siblings, trials, open);
    expect(out?.paid).toEqual({ standard: [1, 2], extended: [1] });
    expect(coveredByPaid({ year: 1, extended: true }, out!.paid)).toBe(true);
    expect(coveredByPaid({ year: 2, extended: false }, out!.paid)).toBe(true);
    expect(coveredByPaid({ year: 2, extended: true }, out!.paid)).toBe(false);
    // With HL year 2 paid too, nothing is left to limit.
    expect(decideTrial([...siblings, year(2, "extended", ["product:hl-2"])], trials, open)).toBeNull();
  });

  it("never limits tutors or staff", () => {
    expect(limitedAccount({ accountType: "student" })).toBe(true);
    expect(limitedAccount({ accountType: "tutor" })).toBe(false);
    expect(limitedAccount({ accountType: null })).toBe(false);
  });
});
