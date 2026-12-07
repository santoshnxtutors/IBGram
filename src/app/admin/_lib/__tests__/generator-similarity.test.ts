import { describe, expect, it } from "vitest";

import {
  OPENING_THRESHOLD,
  SIMILARITY_THRESHOLD,
  shingles,
  similarity,
  worstMatch,
} from "../generator-similarity";

/**
 * The similarity gate.
 *
 * This is the part of the queue that does a job nothing else does: a batch run
 * generates forty pages from one template, and without a gate the forty are
 * the same page with the place name swapped — which is the duplicate-content
 * failure the SEO scripts in `scripts/*-seo` each carry their own copy of this
 * check to prevent.
 *
 * The numbers below are the real ones. A pair of pages that differ only in a
 * place name must score ABOVE the threshold (held back), and two pages written
 * independently about the same subject must score below it (let through) — a
 * gate that fails either way is worse than none, because a gate that cries
 * wolf is a gate somebody raises the threshold on until it never fires.
 */

const AREA_TEMPLATE = (place: string) =>
  `IB home tutoring in ${place} is delivered by vetted IB tutors who teach the full diploma ` +
  `programme at home. Our ${place} tutors cover Maths AA, Maths AI, Physics, Chemistry and ` +
  `Economics, and travel across ${place} for lessons at a time that suits the family. ` +
  `Book a free consultation to be matched with an IB tutor in ${place} this week.`;

describe("shingles", () => {
  it("takes overlapping four-word windows and drops punctuation and case", () => {
    expect([...shingles("One two three four five")]).toEqual([
      "one two three four",
      "two three four five",
    ]);
    expect([...shingles("One, two! Three? Four.")]).toEqual(["one two three four"]);
  });

  it("is empty for a text shorter than one window, so it cannot match anything", () => {
    expect(shingles("one two three").size).toBe(0);
  });
});

describe("similarity", () => {
  it("is 1 for the same text and 0 for unrelated text", () => {
    const text = AREA_TEMPLATE("DLF Phase 5");
    expect(similarity(text, text)).toBe(1);
    expect(similarity(text, "The quick brown fox jumped over the lazy dog again and again")).toBe(0);
  });

  it("is 0 rather than 1 when either side is too short to shingle", () => {
    // A generator that returned an empty body must not be reported as a
    // perfect match against every other page.
    expect(similarity("", AREA_TEMPLATE("Sector 56"))).toBe(0);
    expect(similarity("one two", "one two")).toBe(0);
  });

  it("is symmetric", () => {
    const a = AREA_TEMPLATE("Golf Course Road");
    const b = AREA_TEMPLATE("Sector 56");
    expect(similarity(a, b)).toBeCloseTo(similarity(b, a), 10);
  });

  it("catches two template pages that differ only in the place name", () => {
    const score = similarity(AREA_TEMPLATE("Golf Course Road"), AREA_TEMPLATE("Sector 56"));
    expect(score).toBeGreaterThan(SIMILARITY_THRESHOLD);
  });

  it("lets two independently written pages about the same subject through", () => {
    const written =
      "Finding an IB tutor in Sector 56 usually comes down to two questions: can they teach " +
      "the subject at HL, and can they get to you. We publish both answers on every tutor " +
      "profile, along with the schools their current students attend and the hours they have " +
      "free this term, so a parent can decide without a phone call.";
    expect(similarity(AREA_TEMPLATE("Sector 56"), written)).toBeLessThan(SIMILARITY_THRESHOLD);
  });
});

describe("worstMatch", () => {
  const candidate = AREA_TEMPLATE("Sector 56");

  it("blocks on the closest match, not the first one examined", () => {
    const verdict = worstMatch(
      candidate,
      [
        { label: "/unrelated/", text: "Completely different prose about something else entirely here" },
        { label: "/golf-course-road/", text: AREA_TEMPLATE("Golf Course Road") },
      ],
      SIMILARITY_THRESHOLD,
      "in-job",
    );
    expect(verdict.blocked).toBe(true);
    expect(verdict.against).toBe("/golf-course-road/");
    expect(verdict.kind).toBe("in-job");
  });

  it("still names the closest page when the overlap is real but under the threshold", () => {
    // Under the bar, so it is let through — but the operator is told what it
    // was nearest to, because "38% like the page next door" is the signal that
    // the next batch of these is going to fail.
    const nearby =
      "IB home tutoring in Sector 56 is delivered by vetted tutors who travel across the city, " +
      "and the first consultation is free.";
    const verdict = worstMatch(candidate, [{ label: "/sector-55/", text: nearby }], SIMILARITY_THRESHOLD, "in-job");
    expect(verdict.blocked).toBe(false);
    expect(verdict.score).toBeGreaterThan(0);
    expect(verdict.against).toBe("/sector-55/");
  });

  it("names nothing when there is no overlap at all", () => {
    // Not "/unrelated/ at 0%", which reads as a near miss. A page that shares
    // not one four-word phrase with anything is not close to anything.
    const verdict = worstMatch(
      candidate,
      [{ label: "/unrelated/", text: "Completely different prose about something else entirely here" }],
      SIMILARITY_THRESHOLD,
      "in-job",
    );
    expect(verdict).toEqual({ blocked: false, score: 0, against: null, kind: "none" });
  });

  it("passes an empty corpus — the first page of a run has nothing to be like", () => {
    const verdict = worstMatch(candidate, [], SIMILARITY_THRESHOLD, "in-job");
    expect(verdict).toEqual({ blocked: false, score: 0, against: null, kind: "none" });
  });

  it("holds an opening that duplicates an existing page's opening", () => {
    const opening =
      "IB tutors in Sector 56 Gurgaon. Vetted diploma programme teachers at home or online. " +
      "Book a free consultation and be matched this week with a tutor who teaches your subject.";
    const verdict = worstMatch(
      opening,
      [{ label: "/gurgaon/sector-56/", text: opening }],
      OPENING_THRESHOLD,
      "existing",
    );
    expect(verdict.blocked).toBe(true);
    expect(verdict.kind).toBe("existing");
  });

  it("keeps the two thresholds apart, so a short opening is judged more strictly", () => {
    expect(OPENING_THRESHOLD).toBeGreaterThan(SIMILARITY_THRESHOLD);
  });
});
