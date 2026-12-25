import { describe, expect, it } from "vitest";

import {
  answerHash,
  check,
  countedMarks,
  emptyRevealState,
  fairUseOn,
  gateReveal,
  giveUp,
  hasReveal,
  methodIndex,
  minSample,
  noteServed,
  openFull,
  readRevealState,
  REVEAL_DEFAULTS,
  revealSettingErrors,
  revealSettingsOf,
  revealView,
  sameEverywhere,
  stageOf,
  stuck,
  tooFast,
  weakContent,
  type MarkedPart,
  type RevealState,
} from "../reveal";

/**
 * "Try first, then see": the per-part state machine, what counts, the fair-use
 * guard, and the view cut-down that decides what may reach the browser.
 */

const S = REVEAL_DEFAULTS;
const T0 = Date.UTC(2026, 11, 25, 10, 0, 0);
const MIN = 60_000;

const part = (label: string, got: number, given: string, extra: Partial<MarkedPart> = {}): MarkedPart => ({ label, kind: "num", marks: 2, got, given, ...extra });
/** A state where question q1 was served ten minutes before T0: time is never the issue unless a test says so. */
const served = (ids = ["q1"]): RevealState => noteServed(emptyRevealState(), ids, T0 - 10 * MIN);

describe("settings", () => {
  it("defaults, then the pool's, then the product's own valid values", () => {
    expect(revealSettingsOf()).toEqual({ retries: 1, minSecondsPerMark: 15, window: 30, weakShare: 0.8, cooldownSeconds: 20, enabled: true });
    expect(revealSettingsOf({ retries: 2, window: 40 }, { retries: 0, weakShare: 2 })).toMatchObject({ retries: 0, window: 40, weakShare: 0.8 });
    expect(revealSettingsOf({ enabled: false }).enabled).toBe(false);
  });

  it("the validator names what is wrong in details.reveal", () => {
    expect(revealSettingErrors(undefined)).toEqual([]);
    expect(revealSettingErrors({ retries: 1, enabled: true, weakShare: 0.75 })).toEqual([]);
    expect(revealSettingErrors({ retries: 1.5 })[0]).toContain("retries is a whole number");
    expect(revealSettingErrors({ enabled: "no" })[0]).toContain("enabled is true or false");
    expect(revealSettingErrors({ colour: 1 })[0]).toContain("not a reveal setting");
    expect(revealSettingErrors([1])[0]).toContain("is an object");
  });
});

describe("the per-part state machine", () => {
  it("an untried part is not marked and stays open; a tried one moves on its own", () => {
    const out = check(served(), S, { questionId: "q1", parts: [part("a", 0, "5"), part("b", 0, "")], now: T0 });
    expect(stageOf(out.state.q.q1.p.a, S)).toBe("retry");
    expect(out.state.q.q1.p.b).toBeUndefined();
    expect(stageOf(out.state.q.q1.p.b, S)).toBe("open");
  });

  it("right first time: the scheme opens, the worked solution waits for a click", () => {
    const out = check(served(), S, { questionId: "q1", parts: [part("a", 2, "6")], now: T0 });
    expect(stageOf(out.state.q.q1.p.a, S)).toBe("scheme");
    expect(out.events).toEqual([{ questionId: "q1", part: "a", route: "correct", weak: false }]);
    const full = openFull(out.state, S, { questionId: "q1", label: "a", now: T0 + 1000 });
    expect(stageOf(full.state.q.q1.p.a, S)).toBe("full");
  });

  it("wrong once: Not yet and one more try; wrong again: the method step", () => {
    const one = check(served(), S, { questionId: "q1", parts: [part("a", 0, "5")], now: T0 });
    expect(stageOf(one.state.q.q1.p.a, S)).toBe("retry");
    expect(one.events).toEqual([]);
    const two = check(one.state, S, { questionId: "q1", parts: [part("a", 0, "7")], now: T0 + MIN });
    expect(stageOf(two.state.q.q1.p.a, S)).toBe("method");
    expect(two.events[0]).toMatchObject({ route: "second-try" });
  });

  it("the same answer checked again is not a new try", () => {
    const one = check(served(), S, { questionId: "q1", parts: [part("a", 0, "5")], now: T0 });
    const again = check(one.state, S, { questionId: "q1", parts: [part("a", 0, " 5 ")], now: T0 + MIN });
    expect(again.state.q.q1.p.a.t).toBe(1);
    expect(stageOf(again.state.q.q1.p.a, S)).toBe("retry");
  });

  it("right on the second try opens the scheme, but the first try's marks still count", () => {
    const one = check(served(), S, { questionId: "q1", parts: [part("a", 1, "5")], now: T0 });
    const two = check(one.state, S, { questionId: "q1", parts: [part("a", 2, "6")], now: T0 + MIN });
    expect(stageOf(two.state.q.q1.p.a, S)).toBe("scheme");
    expect(two.state.q.q1.p.a.g).toBe(1);
    expect(countedMarks(two.state.q.q1)).toBe(1);
    expect(two.counted).toBe(false);
    expect(one.counted).toBe(true);
  });

  it("retries are a setting: 0 opens the method step on the first wrong answer, 2 gives two more tries", () => {
    const none = check(served(), { ...S, retries: 0 }, { questionId: "q1", parts: [part("a", 0, "5")], now: T0 });
    expect(stageOf(none.state.q.q1.p.a, { retries: 0 })).toBe("method");
    let state = served();
    for (const given of ["5", "7"]) state = check(state, { ...S, retries: 2 }, { questionId: "q1", parts: [part("a", 0, given)], now: T0 }).state;
    expect(stageOf(state.q.q1.p.a, { retries: 2 })).toBe("retry");
  });

  it("I'm stuck before any try: the method step, and the part counts 0", () => {
    const out = stuck(served(), S, { questionId: "q1", part: part("a", 2, ""), now: T0 });
    expect(stageOf(out.state.q.q1.p.a, S)).toBe("method");
    expect(out.state.q.q1.p.a.g).toBe(0);
    expect(out.counted).toBe(true);
    // Served ten minutes ago: an honest struggle, not a weak reveal.
    expect(out.events[0]).toMatchObject({ route: "stuck", weak: false });
  });

  it("I'm stuck with nothing typed is weak only when pressed sooner than minSecondsPerMark x the part's marks", () => {
    const fresh = noteServed(emptyRevealState(), ["q1"], T0);
    // 2 marks x 15 s = 30 s.
    const fast = stuck(fresh, S, { questionId: "q1", part: part("a", 0, ""), now: T0 + 20_000 });
    expect(fast.events[0]).toMatchObject({ route: "stuck", weak: true });
    const slow = stuck(fresh, S, { questionId: "q1", part: part("a", 0, ""), now: T0 + 31_000 });
    expect(slow.events[0]).toMatchObject({ route: "stuck", weak: false });
    // An honest student stuck on 8 of 10 parts, each after real time, is never flagged.
    let state = served(Array.from({ length: 10 }, (_, i) => `h${i}`));
    for (let i = 0; i < 8; i += 1) state = stuck(state, S, { questionId: `h${i}`, part: part("a", 0, ""), now: T0 + i * MIN }).state;
    expect(state.w.every((row) => row[1] === 0)).toBe(true);
    expect(fairUseOn(state, S)).toBe(false);
    expect(state.flag).toBeUndefined();
  });

  it("I'm stuck after a first try keeps the first try's marks", () => {
    const one = check(served(), S, { questionId: "q1", parts: [part("a", 1, "5")], now: T0 });
    const out = stuck(one.state, S, { questionId: "q1", part: part("a", 1, "5"), now: T0 + MIN });
    expect(out.state.q.q1.p.a.g).toBe(1);
    expect(out.counted).toBe(false);
  });

  it("a mastery set's untried part opens only through give-up", () => {
    const refused = stuck(served(), S, { questionId: "q1", part: part("a", 0, ""), now: T0, needsTry: true });
    expect(refused.ok).toBe(false);
    const out = giveUp(served(), S, { questionId: "q1", parts: [part("a", 0, ""), part("b", 0, "")], now: T0 });
    expect(stageOf(out.state.q.q1.p.a, S)).toBe("full");
    expect(stageOf(out.state.q.q1.p.b, S)).toBe("full");
    expect(countedMarks(out.state.q.q1)).toBe(0);
    expect(out.events.map((e) => e.route)).toEqual(["give-up", "give-up"]);
  });

  it("opening part (a) never opens part (b)", () => {
    const a = stuck(served(), S, { questionId: "q1", part: part("a", 0, "3"), now: T0 });
    const full = openFull(a.state, S, { questionId: "q1", label: "a", now: T0 + MIN });
    expect(stageOf(full.state.q.q1.p.a, S)).toBe("full");
    expect(stageOf(full.state.q.q1.p.b, S)).toBe("open");
    expect(openFull(full.state, S, { questionId: "q1", label: "b", now: T0 + MIN }).ok).toBe(false);
  });

  it("self-marked parts open once something is written, or on paper; a blank self part stays shut", () => {
    const self = (given: string, paper = false) => part("c", 0, given, { kind: "self", paper });
    expect(check(served(), S, { questionId: "q1", parts: [self("")], now: T0 }).state.q.q1?.p.c).toBeUndefined();
    expect(stageOf(check(served(), S, { questionId: "q1", parts: [self("Let n = 2k, so n^2 = 4k^2")], now: T0 }).state.q.q1.p.c, S)).toBe("scheme");
    const paper = check(served(), S, { questionId: "q1", parts: [self("", true)], now: T0 });
    expect(stageOf(paper.state.q.q1.p.c, S)).toBe("scheme");
    expect(paper.events[0]).toMatchObject({ route: "self", weak: false });
  });
});

describe("weak attempts", () => {
  it("blank, filler and mashed keys are weak; a short number is not", () => {
    for (const junk of ["", " ", "?", "idk", "I don't know", "asdfgh", "....", "aaaa", "no idea"]) expect(weakContent(junk, "num")).toBe(true);
    for (const fine of ["7", "-2", "3.5", "2π", "sqrt(2)", "1/3"]) expect(weakContent(fine, "num")).toBe(false);
    expect(weakContent("x", "expr")).toBe(false);
    expect(weakContent("-", "expr")).toBe(true);
    expect(weakContent("2", "mcq")).toBe(false);
    expect(weakContent("k", "self")).toBe(true);
    expect(weakContent("n = 2k so n² = 4k²", "self")).toBe(false);
  });

  it("the same text typed in every part is weak; one part alone is not", () => {
    const keys = (given: string[]) => given.map((g, i) => ({ key: String(i), kind: "num" as const, given: g }));
    expect([...sameEverywhere(keys(["1", "1"]))]).toEqual(["0", "1"]);
    expect(sameEverywhere(keys(["1", "2"])).size).toBe(0);
    expect(sameEverywhere(keys(["1"])).size).toBe(0);
    expect(sameEverywhere(keys(["1", "1"]), 3).size).toBe(0);
  });

  it("checked sooner than 15 seconds a mark after serving is too fast; unknown served time is not held against anyone", () => {
    expect(tooFast(T0, T0 + 20_000, 2, S)).toBe(true);
    expect(tooFast(T0, T0 + 31_000, 2, S)).toBe(false);
    expect(tooFast(undefined, T0, 2, S)).toBe(false);
  });

  it("a wrong answer checked too fast opens weak; a right answer is never weak", () => {
    const fresh = noteServed(emptyRevealState(), ["q1"], T0);
    const one = check(fresh, S, { questionId: "q1", parts: [part("a", 0, "5")], now: T0 + 5000 });
    const two = check(one.state, S, { questionId: "q1", parts: [part("a", 0, "7")], now: T0 + 9000 });
    expect(two.events[0]).toMatchObject({ route: "second-try", weak: true });
    const right = check(fresh, S, { questionId: "q1", parts: [part("a", 2, "6")], now: T0 + 1000 });
    expect(right.events[0]).toMatchObject({ route: "correct", weak: false });
  });

  it("a reload does not reset the served time within six hours", () => {
    const first = noteServed(emptyRevealState(), ["q1"], T0);
    expect(noteServed(first, ["q1"], T0 + 60 * MIN).sv.q1).toBe(T0);
    expect(noteServed(first, ["q1"], T0 + 7 * 60 * MIN).sv.q1).toBe(T0 + 7 * 60 * MIN);
  });
});

describe("fair use", () => {
  /** n reveals through I'm stuck with nothing written, pressed the moment each question is served: weak every time. */
  const weakRun = (n: number, from = emptyRevealState(), at = T0) => {
    let state = from;
    for (let i = 0; i < n; i += 1) {
      const now = at + i * 30_000;
      state = stuck(noteServed(state, [`w${i}`], now), S, { questionId: `w${i}`, part: part("a", 0, ""), now }).state;
    }
    return state;
  };

  it("a new student's first few weak reveals never switch it on", () => {
    const state = weakRun(minSample(S) - 1);
    expect(state.w.every((row) => row[1] === 1)).toBe(true);
    expect(fairUseOn(state, S)).toBe(false);
  });

  it("switches on at the threshold, holds back a weak reveal with the calm words, and flags the account", () => {
    const state = weakRun(minSample(S));
    expect(fairUseOn(state, S)).toBe(true);
    expect(state.flag).toBe(true);
    expect(state.fu).toMatchObject({ on: 1, times: 1 });
    const held = stuck(noteServed(state, ["x"], T0 + 3_600_000), S, { questionId: "x", part: part("a", 0, ""), now: T0 + 3_600_000 });
    expect(held.refused).toMatchObject({ why: "weak", message: "To keep solutions useful, please try each part before opening it." });
    expect(held.state.q.x.p.a?.r).toBeUndefined();
    expect(held.state.fu?.refused).toBe(1);
  });

  it("in fair use a real attempt still opens, after the cool-down", () => {
    const state = weakRun(minSample(S));
    const last = state.lr;
    const soon = gateReveal(state, S, last + 5000, false);
    expect(soon).toMatchObject({ why: "cooldown", waitSeconds: 15 });
    expect(gateReveal(state, S, last + 21_000, false)).toBeNull();
    // A wrong last try with real working, served long ago, opens the method step.
    const tried = check({ ...state, sv: { ...state.sv, r1: T0 - 3_600_000 } }, S, { questionId: "r1", parts: [part("a", 0, "5")], now: last + 30_000 });
    const out = check(tried.state, S, { questionId: "r1", parts: [part("a", 0, "8")], now: last + 60_000 });
    expect(out.refused).toBeNull();
    expect(stageOf(out.state.q.r1.p.a, S)).toBe("method");
  });

  it("a weak last try in fair use is held: the box stays open (held), nothing is shown", () => {
    const state = weakRun(minSample(S));
    const one = check(state, S, { questionId: "h1", parts: [part("a", 0, "idk")], now: T0 + 3_600_000 });
    const two = check(one.state, S, { questionId: "h1", parts: [part("a", 0, "?")], now: T0 + 3_700_000 });
    expect(two.refused?.why).toBe("weak");
    expect(stageOf(two.state.q.h1.p.a, S)).toBe("held");
  });

  it("right answers are never held back and bring the weak share down until fair use switches off", () => {
    let state = weakRun(minSample(S));
    for (let i = 0; i < 30; i += 1) {
      const out = check({ ...state, sv: { ...state.sv, [`c${i}`]: T0 } }, S, { questionId: `c${i}`, parts: [part("a", 2, "6")], now: T0 + 3_600_000 + i * 1000 });
      expect(out.refused).toBeNull();
      state = out.state;
    }
    expect(fairUseOn(state, S)).toBe(false);
    expect(state.fu?.on).toBe(0);
    expect(state.flag).toBe(true);
    expect(state.w).toHaveLength(S.window);
  });

  it("a normal student (mostly real attempts, some stuck) never meets it", () => {
    let state = served(Array.from({ length: 40 }, (_, i) => `n${i}`));
    for (let i = 0; i < 40; i += 1) {
      const id = `n${i}`;
      const now = T0 + i * 3 * MIN;
      state =
        i % 4 === 0
          ? stuck(state, S, { questionId: id, part: part("a", 0, ""), now }).state
          : check(check(state, S, { questionId: id, parts: [part("a", 0, "5")], now }).state, S, { questionId: id, parts: [part("a", i % 2 ? 2 : 0, "7")], now: now + MIN }).state;
    }
    expect(fairUseOn(state, S)).toBe(false);
    expect(state.flag).toBeUndefined();
  });

  it("every reveal is logged with its part, route and weak flag", () => {
    const one = stuck(served(), S, { questionId: "q1", part: part("a", 0, ""), now: T0 });
    const two = openFull(one.state, S, { questionId: "q1", label: "a", now: T0 + 1000 });
    expect(two.state.log).toEqual([
      [T0, "q1", "a", "s", 0],
      [T0 + 1000, "q1", "a", "f", 0],
    ]);
    expect(two.state.n).toBe(1);
    expect(two.state.nw).toBe(0);
  });
});

describe("state on disk", () => {
  it("reads anything unreadable as nothing tried, and keeps what it understands", () => {
    expect(readRevealState(null)).toEqual(emptyRevealState());
    const state = check(served(), S, { questionId: "q1", parts: [part("a", 0, "5")], now: T0 }).state;
    expect(readRevealState(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(readRevealState({ q: { q1: { a: 1, p: { a: { t: "x", r: "zz" } } } } }).q.q1.p.a).toEqual({ t: 0 });
  });

  it("nothing changed means the same state back, so the caller writes nothing", () => {
    const state = served();
    expect(noteServed(state, ["q1"], T0)).toBe(state);
    expect(check(state, S, { questionId: "q1", parts: [part("a", 0, "")], now: T0 }).state).toBe(state);
    const one = check(state, S, { questionId: "q1", parts: [part("a", 0, "5")], now: T0 }).state;
    expect(check(one, S, { questionId: "q1", parts: [part("a", 0, "5")], now: T0 + MIN }).state).toBe(one);
  });

  it("hashes answers by what they say, not their spacing; case matters (Co is not CO)", () => {
    expect(answerHash(" x  + 1 ")).toBe(answerHash("x + 1"));
    expect(answerHash("x+1")).not.toBe(answerHash("x+2"));
    expect(answerHash("Co")).not.toBe(answerHash("CO"));
  });

  it("a wrong Co then a right CO is a new try, right on the second try", () => {
    const one = check(served(), S, { questionId: "q1", parts: [part("a", 0, "Co", { kind: "chem" })], now: T0 });
    const two = check(one.state, S, { questionId: "q1", parts: [part("a", 2, "CO", { kind: "chem" })], now: T0 + MIN });
    expect(two.state.q.q1.p.a.t).toBe(2);
    expect(stageOf(two.state.q.q1.p.a, S)).toBe("scheme");
    expect(two.state.q.q1.p.a.g).toBe(0);
  });
});

describe("what the browser is sent", () => {
  const full = {
    id: "q1",
    code: "Q1",
    got: 2,
    max: 6,
    parts: (["a", "b", "c"] as const).map((label) => ({
      label,
      kind: "num" as const,
      criterion: null,
      got: label === "a" ? 2 : 0,
      max: 2,
      correct: label === "a",
      given: label === "c" ? "" : "5",
      note: null,
      solutionHtml: `<p>SOL-${label}</p>`,
      expectedHtml: `ANS-${label}`,
      scheme: [
        { code: "M1", marks: 1, text: `M-${label}`, html: `M-${label}` },
        { code: "A1", marks: 1, text: `A-${label}`, html: `A-${label}` },
      ],
      claimable: [label !== "a", false],
    })),
  };
  const sent = (view: unknown) => JSON.stringify(view);

  it("open and Not-yet parts carry no answer, scheme or solution; the method step carries one line only", () => {
    let state = served();
    state = check(state, S, { questionId: "q1", parts: [part("a", 2, "6"), part("b", 0, "5")], now: T0 }).state;
    const view = revealView(full, state.q.q1, S);
    const json = sent(view);
    expect(view.parts.map((p) => p.reveal?.stage)).toEqual(["scheme", "retry", "open"]);
    expect(json).toContain("M-a");
    expect(json).toContain("A-a");
    expect(json).not.toContain("SOL-a");
    for (const secret of ["M-b", "A-b", "SOL-b", "ANS-b", "M-c", "A-c", "SOL-c", "ANS-c"]) expect(json).not.toContain(secret);

    state = check(state, S, { questionId: "q1", parts: [part("b", 0, "8")], now: T0 + MIN }).state;
    const method = revealView(full, state.q.q1, S).parts[1];
    expect(method.reveal?.stage).toBe("method");
    expect(method.scheme).toEqual([{ code: "M1", marks: 1, text: "M-b", html: "M-b", index: 0 }]);
    expect(method.expectedHtml).toBeNull();
    expect(method.solutionHtml).toBe("");
    expect(method.claimable).toEqual([true, false]);
  });

  it("the full stage carries everything; the question's marks add up only what is shown", () => {
    const state = openFull(stuck(served(), S, { questionId: "q1", part: part("c", 0, ""), now: T0 }).state, S, { questionId: "q1", label: "c", now: T0 + 1000 }).state;
    const view = revealView(full, state.q.q1, S);
    expect(view.parts[2]).toMatchObject({ solutionHtml: "<p>SOL-c</p>", expectedHtml: "ANS-c", got: 0 });
    expect(view.got).toBe(0);
    expect(hasReveal(view)).toBe(true);
    expect(hasReveal(full)).toBe(false);
  });

  it("a mastery question with a part shut offers give-up; untried parts there offer no I'm stuck", () => {
    const view = revealView(full, undefined, S, { mastery: true });
    expect(view.giveUp).toBe(true);
    expect(view.parts.every((p) => p.reveal?.stuck === false)).toBe(true);
    expect(revealView(full, undefined, S).parts.every((p) => p.reveal?.stuck)).toBe(true);
  });

  it("a spent part is not marked again: guesses after the method step say nothing about right or wrong", () => {
    let state = served();
    state = check(state, S, { questionId: "q1", parts: [part("b", 0, "5")], now: T0 }).state;
    state = check(state, S, { questionId: "q1", parts: [part("b", 0, "8")], now: T0 + MIN }).state;
    expect(stageOf(state.q.q1.p.b, S)).toBe("method");
    // A third guess that happens to be right: no event, no new route, nothing counted.
    const guess = check(state, S, { questionId: "q1", parts: [part("b", 2, "6")], now: T0 + 2 * MIN });
    expect(guess.events).toEqual([]);
    expect(guess.counted).toBe(false);
    expect(guess.state.q.q1.p.b).toMatchObject({ r: "w", g: 0 });
    // The view is built from a marking where b is right; the record decides what it says.
    const marked = { ...full, parts: full.parts.map((p) => (p.label === "b" ? { ...p, got: 2, correct: true, note: "Right" } : p)) };
    const b = revealView(marked, guess.state.q.q1, S).parts[1];
    expect(b).toMatchObject({ correct: false, got: 0, note: null });
    // A held part (a weak last try in fair use) is not marked either.
    const held = { ...state, q: { ...state.q, q1: { ...state.q.q1, p: { ...state.q.q1.p, b: { t: 2, g: 0, h: "x" } } } } };
    const again = check(held, S, { questionId: "q1", parts: [part("b", 2, "6")], now: T0 + 3 * MIN });
    expect(again.events.every((e) => e.route !== "correct")).toBe(true);
    const shown = revealView(marked, held.q.q1, S).parts[1];
    expect(shown).toMatchObject({ correct: false, got: 0, note: null });
  });

  it("right on the second try shows full marks and the first try that counted", () => {
    let state = served();
    state = check(state, S, { questionId: "q1", parts: [part("b", 0, "5")], now: T0 }).state;
    state = check(state, S, { questionId: "q1", parts: [part("b", 2, "6")], now: T0 + MIN }).state;
    const marked = { ...full, parts: full.parts.map((p) => (p.label === "b" ? { ...p, got: 2, correct: true } : p)) };
    const view = revealView(marked, state.q.q1, S);
    expect(view.parts[1]).toMatchObject({ got: 2, correct: true, reveal: { route: "correct", counted: 0 } });
    expect(view.got).toBe(0);
  });

  it("the method step is the first M line", () => {
    expect(methodIndex([{ code: "A1" }, { code: "M1" }])).toBe(1);
    expect(methodIndex([{ code: "A1" }])).toBe(0);
  });
});
