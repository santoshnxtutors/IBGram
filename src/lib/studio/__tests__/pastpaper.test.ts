import { describe, expect, it } from "vitest";

import {
  EMPTY_VIEW,
  LEVELS,
  MAX_QUERY_LENGTH,
  STUDENT_QUESTION_KEYS,
  SUBJECTS,
  applyFrame,
  encodeFrame,
  openFrame,
  parseFrame,
  releaseFrame,
  searchQuestions,
  sessionsOf,
  toStudentPayload,
} from "../pastpaper";
import { MARKSCHEMES, QUESTIONS, catalogue } from "../paper-catalogue";

/**
 * Past-paper mode: the picker, the projection and the release sequence.
 *
 * The leak is covered next door in `markscheme.test.ts`. This file covers the
 * things that make the feature usable and the catalogue trustworthy — a tutor
 * who cannot find question 4 in two seconds stops using the feature, and a
 * markscheme whose marks do not add up to the question's is worse than none at
 * all because they will teach from it.
 */

type Question = (typeof QUESTIONS)[number];

const first = QUESTIONS[0] as Question;

/* ---------------------------------------------------------- the catalogue */

describe("the authored catalogue", () => {
  it("has a usable spread of questions across the four courses", () => {
    expect(QUESTIONS.length).toBeGreaterThanOrEqual(12);

    const courses = new Set(QUESTIONS.map((question) => `${question.subject} ${question.level}`));
    expect(courses).toContain("physics HL");
    expect(courses).toContain("chemistry SL");
    expect(courses).toContain("maths-aa HL");
    expect(courses).toContain("maths-ai SL");
  });

  it("has a unique id for every question", () => {
    expect(new Set(QUESTIONS.map((question) => question.id)).size).toBe(QUESTIONS.length);
  });

  it("pairs every question with a markscheme and every markscheme with a question", () => {
    for (const question of QUESTIONS) {
      expect(MARKSCHEMES[question.id], `${question.id} has no markscheme`).toBeTruthy();
    }
    for (const [id, markscheme] of Object.entries(MARKSCHEMES)) {
      expect(QUESTIONS.some((question) => question.id === id), `${id} has no question`).toBe(true);
      expect(markscheme.questionId).toBe(id);
    }
  });

  it("awards exactly the marks the question is worth", () => {
    /**
     * The failure this catches is a tutor teaching from a markscheme that
     * adds up to 6 on a 7-mark question and telling a student the paper is
     * wrong. Every award line is checked, not just the total.
     */
    for (const question of QUESTIONS) {
      const markscheme = MARKSCHEMES[question.id]!;
      const awarded = markscheme.points.reduce((total, point) => total + point.marks, 0);

      expect(markscheme.totalMarks, `${question.id} total`).toBe(question.marks);
      expect(awarded, `${question.id} award lines`).toBe(question.marks);
      expect(question.marks).toBeGreaterThan(0);
    }
  });

  it("never labels a set as a real IB sitting", () => {
    /**
     * IB past papers are copyright IBO and are not in this repository. A
     * session label naming a real sitting claims to be that paper, which is
     * both a licensing problem and a lie to the student looking at it.
     */
    for (const question of QUESTIONS) {
      expect(question.session).toMatch(/IBGram/);
      expect(question.session).not.toMatch(/\d{4}/);
      expect(question.session).not.toMatch(/\b(may|november|specimen)\b/i);
    }
  });

  it("has a question a tutor could actually teach from", () => {
    // A placeholder gets through every other test in this file. The mark
    // allocation is the stronger signal — `[3]` against a part is how a real
    // paper is laid out, and nobody writes one into filler text. Length is
    // kept as a floor only: the shortest genuine question here is a one-line
    // "prove by induction" at 6 marks.
    for (const question of QUESTIONS) {
      expect(question.text, `${question.id} has no mark allocation`).toMatch(/\[\d+\]/);
      expect(question.text.length, `${question.id} is too short to be real`).toBeGreaterThan(100);
      expect(question.topic.length).toBeGreaterThan(8);
      expect(MARKSCHEMES[question.id]!.points.length).toBeGreaterThan(1);
      expect(question.text.toLowerCase()).not.toContain("lorem");
    }
  });

  it("answers through the source interface the licensed library will use", async () => {
    expect((await catalogue.questions()).length).toBe(QUESTIONS.length);
    expect((await catalogue.question(first.id))?.id).toBe(first.id);
    expect(await catalogue.question("nope")).toBeNull();
    expect((await catalogue.markscheme(first.id))?.questionId).toBe(first.id);
    expect(await catalogue.markscheme("nope")).toBeNull();
  });
});

/* -------------------------------------------------------------- the picker */

describe("searchQuestions", () => {
  it("returns everything when nothing is filtered", () => {
    expect(searchQuestions(QUESTIONS, {})).toHaveLength(QUESTIONS.length);
  });

  it("narrows by subject", () => {
    const found = searchQuestions(QUESTIONS, { subject: "chemistry" });
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((question) => question.subject === "chemistry")).toBe(true);
  });

  it("narrows by level", () => {
    const found = searchQuestions(QUESTIONS, { level: "SL" });
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((question) => question.level === "SL")).toBe(true);
  });

  it("narrows by set", () => {
    const [set] = sessionsOf(QUESTIONS);
    const found = searchQuestions(QUESTIONS, { session: set });
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((question) => question.session === set)).toBe(true);
  });

  it("treats Q4, q4 and 4 as the same question number", () => {
    const expected = searchQuestions(QUESTIONS, { questionNumber: first.questionNumber });
    expect(expected.length).toBeGreaterThan(0);

    for (const typed of [`Q${first.questionNumber}`, `q ${first.questionNumber}`, ` ${first.questionNumber} `]) {
      expect(searchQuestions(QUESTIONS, { questionNumber: typed })).toEqual(expected);
    }
  });

  it("ANDs the filters, because that is what four dropdowns look like they do", () => {
    const found = searchQuestions(QUESTIONS, { subject: "physics", level: "SL" });
    expect(found).toHaveLength(0);
  });

  it("searches the topic, the question text and the subject name from one box", () => {
    expect(searchQuestions(QUESTIONS, { query: "induction" }).length).toBeGreaterThan(0);
    expect(searchQuestions(QUESTIONS, { query: "normally distributed" }).length).toBeGreaterThan(0);
    expect(searchQuestions(QUESTIONS, { query: "Chemistry" }).length).toBeGreaterThan(0);
  });

  it("ignores case, because a tutor types fast", () => {
    expect(searchQuestions(QUESTIONS, { query: "INDUCTION" })).toEqual(
      searchQuestions(QUESTIONS, { query: "induction" }),
    );
  });

  it("finds nothing for a word that is not there, rather than everything", () => {
    expect(searchQuestions(QUESTIONS, { query: "zzzznotaword" })).toHaveLength(0);
  });

  it("puts a ceiling on the query, since it reaches a filter on every keystroke", () => {
    const prefix = first.text.slice(0, MAX_QUERY_LENGTH);
    // The first 120 characters match; the tail does not. If the ceiling were
    // not applied the whole string would be searched for and match nothing.
    const found = searchQuestions(QUESTIONS, { query: `${prefix}zzzznotaword` });
    expect(found.some((question) => question.id === first.id)).toBe(true);
  });

  it("lists each set once, in a stable order", () => {
    const sets = sessionsOf(QUESTIONS);
    expect(new Set(sets).size).toBe(sets.length);
    expect(sets).toEqual([...sets].sort());
  });
});

/* ---------------------------------------------------------- the projection */

describe("toStudentPayload", () => {
  it("carries every field the student needs, unchanged", () => {
    const payload = toStudentPayload(first);

    for (const key of STUDENT_QUESTION_KEYS) {
      expect(payload[key], `${key} was changed or dropped`).toEqual(first[key]);
    }
  });

  it("keeps the marks as a number, so the panel can show tabular figures", () => {
    expect(typeof toStudentPayload(first).marks).toBe("number");
  });
});

/* --------------------------------------------------------------- the wire */

describe("parseFrame", () => {
  it("drops anything that is not a frame, instead of throwing", () => {
    // One malformed packet must not take past-paper mode down for the rest of
    // the lesson, so every one of these returns null.
    for (const raw of [null, undefined, 0, "open", [], [openFrame(first)], {}, { t: "nope" }]) {
      expect(parseFrame(raw)).toBeNull();
    }
  });

  it("round-trips a frame a real sender produced", () => {
    const opened = parseFrame(JSON.parse(encodeFrame(openFrame(first))));
    expect(opened).toEqual(openFrame(first));

    const released = parseFrame(JSON.parse(encodeFrame(releaseFrame(MARKSCHEMES[first.id]!))));
    expect(released).toEqual(releaseFrame(MARKSCHEMES[first.id]!));

    expect(parseFrame({ t: "close" })).toEqual({ t: "close" });
  });

  it("drops an open frame with a field missing or the wrong type", () => {
    const good = toStudentPayload(first);

    expect(parseFrame({ t: "open", question: { ...good, text: "" } })).toBeNull();
    expect(parseFrame({ t: "open", question: { ...good, marks: "seven" } })).toBeNull();
    expect(parseFrame({ t: "open", question: { ...good, marks: 1.5 } })).toBeNull();
    expect(parseFrame({ t: "open", question: { ...good, subject: "biology" } })).toBeNull();
    expect(parseFrame({ t: "open", question: { ...good, level: "hl" } })).toBeNull();
    expect(parseFrame({ t: "open", question: null })).toBeNull();
  });

  it("drops an open frame whose text is over the ceiling", () => {
    const good = toStudentPayload(first);
    expect(parseFrame({ t: "open", question: { ...good, text: "x".repeat(5_000) } })).toBeNull();
  });

  it("drops a release frame with no award lines, or too many", () => {
    const good = MARKSCHEMES[first.id]!;

    expect(parseFrame({ t: "release", markscheme: { ...good, points: [] } })).toBeNull();
    expect(
      parseFrame({
        t: "release",
        markscheme: { ...good, points: Array.from({ length: 40 }, () => ({ marks: 1, text: "a" })) },
      }),
    ).toBeNull();
    expect(
      parseFrame({ t: "release", markscheme: { ...good, points: [{ marks: 1 }] } }),
    ).toBeNull();
  });
});

/* -------------------------------------------------------- release sequence */

describe("applyFrame", () => {
  const second = QUESTIONS[1] as Question;

  it("starts with nothing on screen", () => {
    expect(EMPTY_VIEW).toEqual({ question: null, markscheme: null });
  });

  it("puts a question up and replaces it when the next one goes up", () => {
    const one = applyFrame(EMPTY_VIEW, openFrame(first));
    expect(one.question?.id).toBe(first.id);

    const two = applyFrame(one, openFrame(second));
    expect(two.question?.id).toBe(second.id);
  });

  it("releases the markscheme only for the question that is open", () => {
    const opened = applyFrame(EMPTY_VIEW, openFrame(first));

    expect(applyFrame(opened, releaseFrame(MARKSCHEMES[second.id]!)).markscheme).toBeNull();
    expect(applyFrame(opened, releaseFrame(MARKSCHEMES[first.id]!)).markscheme?.questionId).toBe(
      first.id,
    );
  });

  it("takes the markscheme down with the question", () => {
    const released = applyFrame(
      applyFrame(EMPTY_VIEW, openFrame(first)),
      releaseFrame(MARKSCHEMES[first.id]!),
    );

    expect(applyFrame(released, { t: "close" })).toEqual(EMPTY_VIEW);
  });

  it("does not mutate the view it was given", () => {
    // Both sides fold frames into React state; a mutation here would make a
    // re-render show the previous question's answers.
    const opened = applyFrame(EMPTY_VIEW, openFrame(first));
    applyFrame(opened, releaseFrame(MARKSCHEMES[first.id]!));

    expect(opened.markscheme).toBeNull();
  });
});

/* --------------------------------------------------------------- constants */

describe("the vocabulary", () => {
  it("names the four courses the catalogue is written for", () => {
    expect([...SUBJECTS]).toEqual(["physics", "chemistry", "maths-aa", "maths-ai"]);
    expect([...LEVELS]).toEqual(["HL", "SL"]);
  });
});
