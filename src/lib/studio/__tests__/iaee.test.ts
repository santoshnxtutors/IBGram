import { describe, expect, it } from "vitest";

import {
  CRITERION_SETS,
  EE_CRITERIA,
  MATHS_IA_CRITERIA,
  MAX_PARAGRAPHS,
  MAX_PARAGRAPH_LENGTH,
  SCIENCES_IA_CRITERIA,
  type Checklist,
  type Paragraph,
  changedSince,
  criterionSet,
  forCriterion,
  isCriterionState,
  mergeParagraphs,
  nextCriterion,
  parseParagraph,
  progress,
  totalMarks,
  versionsOf,
  visible,
  wordCount,
  wordCountNote,
} from "../iaee";

/**
 * The IA / EE workspace — teacherplan.md §7 Phase T6.
 *
 * Two blocks matter more than the rest.
 *
 * **Convergence**, because a long-form document that diverges silently is the
 * single worst outcome this feature can have: a student and a tutor spend an
 * hour each looking at a different essay and neither finds out until the
 * deadline.
 *
 * **Weighting**, because EE criterion C is 12 of 34 marks and a progress bar
 * that counts criteria rather than marks tells a student they are nearly done
 * when the part carrying a third of the grade is untouched.
 */

const para = (over: Partial<Paragraph> = {}): Paragraph => ({
  id: "p1",
  version: 1,
  versionNonce: 100,
  text: "The research question asks whether…",
  criterion: "A",
  ...over,
});

describe("two people editing cannot end up with different documents", () => {
  it("takes the higher version", () => {
    const mine = para({ version: 1, text: "mine" });
    const theirs = para({ version: 2, text: "theirs" });

    expect(mergeParagraphs([mine], [theirs])[0]!.text).toBe("theirs");
    expect(mergeParagraphs([theirs], [mine])[0]!.text).toBe("theirs");
  });

  it("breaks a version tie the SAME way on both peers", () => {
    /**
     * The property the whole feature rests on. Two clients editing from the
     * same base both produce version n+1; if they resolved the tie differently
     * the documents diverge and never reconverge, which is worse than losing
     * an edit because nobody notices.
     */
    const mine = para({ version: 2, versionNonce: 10, text: "mine" });
    const theirs = para({ version: 2, versionNonce: 99, text: "theirs" });

    const onMyScreen = mergeParagraphs([mine], [theirs])[0]!.text;
    const onTheirScreen = mergeParagraphs([theirs], [mine])[0]!.text;

    expect(onMyScreen).toBe(onTheirScreen);
    expect(onMyScreen).toBe("theirs");
  });

  it("appends a paragraph it has never seen rather than dropping it", () => {
    const merged = mergeParagraphs([para({ id: "a" })], [para({ id: "b", text: "new" })]);
    expect(merged.map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("keeps local order, so a remote edit does not move a paragraph under the cursor", () => {
    const local = [para({ id: "a" }), para({ id: "b" }), para({ id: "c" })];
    const incoming = [para({ id: "c", version: 5, text: "edited" }), para({ id: "a", version: 5 })];

    expect(mergeParagraphs(local, incoming).map((p) => p.id)).toEqual(["a", "b", "c"]);
  });

  it("never mutates either side", () => {
    const mine = [para({ version: 1 })];
    const theirs = [para({ version: 9, text: "theirs" })];
    const snapshot = JSON.stringify({ mine, theirs });

    mergeParagraphs(mine, theirs);
    expect(JSON.stringify({ mine, theirs })).toBe(snapshot);
  });

  it("refuses to grow past the paragraph ceiling", () => {
    const local = Array.from({ length: MAX_PARAGRAPHS }, (_, i) => para({ id: `p${i}` }));
    const merged = mergeParagraphs(local, [para({ id: "one-too-many" })]);
    expect(merged).toHaveLength(MAX_PARAGRAPHS);
  });

  it("converges after three rounds of crossed edits", () => {
    // Simulates the real race: both type, both send, both merge, both send again.
    let a = [para({ id: "x", version: 1, versionNonce: 5, text: "a1" })];
    let b = [para({ id: "x", version: 1, versionNonce: 7, text: "b1" })];

    for (let round = 0; round < 3; round += 1) {
      const nextA = mergeParagraphs(a, b);
      const nextB = mergeParagraphs(b, a);
      a = nextA;
      b = nextB;
    }

    expect(a[0]!.text).toBe(b[0]!.text);
  });
});

describe("a paragraph off the wire is untrusted", () => {
  it.each([null, undefined, 42, "text", [], {}, { id: "" }, { id: "a" }])(
    "refuses %s",
    (hostile) => {
      expect(parseParagraph(hostile)).toBeNull();
    },
  );

  it("refuses a non-numeric version rather than merging against NaN", () => {
    // NaN comparisons are all false, so a NaN version would make `winner`
    // return the local paragraph forever and the peer's edits would vanish.
    expect(parseParagraph({ ...para(), version: "2" })).toBeNull();
    expect(parseParagraph({ ...para(), versionNonce: null })).toBeNull();
    expect(parseParagraph({ ...para(), version: Number.NaN })).toBeNull();
  });

  it("caps a pasted essay rather than storing it whole", () => {
    const huge = parseParagraph({ ...para(), text: "x".repeat(MAX_PARAGRAPH_LENGTH + 500) });
    expect(huge!.text).toHaveLength(MAX_PARAGRAPH_LENGTH);
  });

  it("drops a criterion key that is not a key", () => {
    expect(parseParagraph({ ...para(), criterion: "a".repeat(40) })!.criterion).toBeNull();
    expect(parseParagraph({ ...para(), criterion: 7 })!.criterion).toBeNull();
  });

  it("never throws, for any input", () => {
    for (const hostile of [Symbol("x"), () => {}, new Map(), Number.NaN]) {
      expect(() => parseParagraph(hostile as unknown)).not.toThrow();
    }
  });
});

describe("progress is weighted by marks, not by criterion count", () => {
  it("does not call a student 80% done with the 12-mark criterion untouched", () => {
    /**
     * EE: A 6, B 6, C 12, D 4, E 6 = 34. Four of five criteria done is 80% by
     * count and 22/34 = 65% by marks — and the 12 missing marks are the
     * criterion that carries the grade.
     */
    const checklist: Checklist = { A: "done", B: "done", D: "done", E: "done", C: "not-started" };
    expect(progress(EE_CRITERIA, checklist)).toBe(65);
  });

  it("counts a draft as half, so the bar is not stuck at zero during the work", () => {
    expect(progress(EE_CRITERIA, { C: "drafted" })).toBe(18); // 6 of 34
  });

  it("counts 'needs work' as nothing — it has been looked at and found wanting", () => {
    expect(progress(EE_CRITERIA, { C: "needs-work" })).toBe(0);
  });

  it("is 0 for an empty checklist and 100 when everything is done", () => {
    expect(progress(EE_CRITERIA, {})).toBe(0);
    const all: Checklist = Object.fromEntries(EE_CRITERIA.criteria.map((c) => [c.key, "done"]));
    expect(progress(EE_CRITERIA, all)).toBe(100);
  });

  it("ignores a checklist key that is not in the set", () => {
    expect(progress(EE_CRITERIA, { Z: "done" })).toBe(0);
  });
});

describe("what to do next", () => {
  it("sends the student to the biggest outstanding criterion, not the first", () => {
    // A is first in order; C is worth twelve marks. C wins.
    const next = nextCriterion(EE_CRITERIA, { B: "done", D: "done" });
    expect(next!.key).toBe("C");
  });

  it("returns null when everything is done", () => {
    const all: Checklist = Object.fromEntries(EE_CRITERIA.criteria.map((c) => [c.key, "done"]));
    expect(nextCriterion(EE_CRITERIA, all)).toBeNull();
  });

  it("treats 'needs work' as outstanding", () => {
    const all: Checklist = Object.fromEntries(EE_CRITERIA.criteria.map((c) => [c.key, "done"]));
    expect(nextCriterion(EE_CRITERIA, { ...all, C: "needs-work" })!.key).toBe("C");
  });
});

describe("the criterion sets", () => {
  it("totals the marks the guides actually award", () => {
    expect(totalMarks(EE_CRITERIA)).toBe(34);
    expect(totalMarks(MATHS_IA_CRITERIA)).toBe(20);
    expect(totalMarks(SCIENCES_IA_CRITERIA)).toBe(24);
  });

  it("names its source, so a retired syllabus is visible rather than silent", () => {
    // A checklist that quietly describes an old guide is worse than none: the
    // student writes to it and loses marks against the current one.
    for (const set of CRITERION_SETS) {
      expect(set.source.length).toBeGreaterThan(8);
      expect(set.criteria.length).toBeGreaterThan(0);
    }
  });

  it("gives every criterion something an examiner is looking for", () => {
    for (const set of CRITERION_SETS) {
      for (const criterion of set.criteria) {
        expect(criterion.looksFor.length).toBeGreaterThan(20);
        expect(criterion.marks).toBeGreaterThan(0);
      }
    }
  });

  it("has unique keys inside each set", () => {
    for (const set of CRITERION_SETS) {
      const keys = set.criteria.map((c) => c.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it("looks a set up by id and refuses an unknown one", () => {
    expect(criterionSet("ee")).toBe(EE_CRITERIA);
    expect(criterionSet("nope")).toBeNull();
  });

  it("knows its states", () => {
    expect(isCriterionState("done")).toBe(true);
    expect(isCriterionState("finished")).toBe(false);
  });
});

describe("the word count", () => {
  it("counts only visible paragraphs — a deleted one is not in the essay", () => {
    const paragraphs = [
      para({ id: "a", text: "one two three" }),
      para({ id: "b", text: "four five", deleted: true }),
    ];
    expect(wordCount(paragraphs)).toBe(3);
    expect(visible(paragraphs).map((p) => p.id)).toEqual(["a"]);
  });

  it("does not count whitespace as words", () => {
    expect(wordCount([para({ text: "   \n\n  " })])).toBe(0);
    expect(wordCount([para({ text: "one   two\n\nthree" })])).toBe(3);
  });

  it("warns at 90% rather than only once over", () => {
    // Finding out at 4,100 words means cutting, and cutting after the fact is
    // how a good argument becomes a choppy one.
    const near = wordCountNote("ee", 3_700);
    expect(near.over).toBe(false);
    expect(near.text).toMatch(/left/);
  });

  it("says how far over, not just that it is over", () => {
    const over = wordCountNote("ee", 4_250);
    expect(over.over).toBe(true);
    expect(over.text).toMatch(/250 over/);
  });

  it("stays quiet well under the limit", () => {
    const fine = wordCountNote("ee", 1_000);
    expect(fine.over).toBe(false);
    expect(fine.text).not.toMatch(/left|over/);
  });

  it("still counts when the set has no published limit", () => {
    const note = wordCountNote("unknown-set", 900);
    expect(note.over).toBe(false);
    expect(note.text).toMatch(/900 words/);
  });
});

describe("working on one criterion at a time", () => {
  it("gathers the paragraphs tagged to it, excluding deleted ones", () => {
    const paragraphs = [
      para({ id: "a", criterion: "C" }),
      para({ id: "b", criterion: "A" }),
      para({ id: "c", criterion: "C", deleted: true }),
    ];
    expect(forCriterion(paragraphs, "C").map((p) => p.id)).toEqual(["a"]);
  });

  it("returns nothing for a criterion with no paragraphs rather than everything", () => {
    expect(forCriterion([para({ criterion: "A" })], "E")).toEqual([]);
  });
});

describe("sending a diff rather than the document", () => {
  it("sends only what changed", () => {
    const paragraphs = [para({ id: "a", version: 2 }), para({ id: "b", version: 1 })];
    const sent = new Map([["a", 2], ["b", 1]]);

    expect(changedSince(paragraphs, sent)).toEqual([]);
    expect(changedSince([para({ id: "a", version: 3 }), paragraphs[1]!], sent).map((p) => p.id)).toEqual(["a"]);
  });

  it("treats a paragraph never sent as changed", () => {
    expect(changedSince([para({ id: "new" })], new Map()).map((p) => p.id)).toEqual(["new"]);
  });

  it("records the versions it sent", () => {
    expect(versionsOf([para({ id: "a", version: 4 })]).get("a")).toBe(4);
  });
});
