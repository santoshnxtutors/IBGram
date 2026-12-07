import { describe, expect, it } from "vitest";

import { SYLLABUS, isHigherLevelOnly, slugifySubject, variantsOf } from "../topics";

/**
 * The syllabus is the denominator of the attainment band, and it is joined to
 * lesson notes on a STRING a tutor typed mid-lesson. That join is the whole
 * feature and it fails silently: a subject filed under a name no tutor writes
 * matches nothing, every band disappears, and the page shows "Not graded yet"
 * for a student who has been graded twenty times. There is no error anywhere
 * to find it by.
 *
 * The first version of this seed filed everything under bare names —
 * "Mathematics", "Physics" — while production's `TeachingSession.subject`
 * holds "IGCSE Maths", "Physics HL" and "Chemistry SL". It would have matched
 * nothing at all.
 */

/** The subject strings that are actually in the production database today. */
const REAL_SUBJECTS = ["Physics HL", "Chemistry SL", "IGCSE Maths", "Maths AA SL", "Mathematics", "Maths"];

function slugIndex(): Map<string, { subjectName: string; topics: number; curriculum: string }> {
  const out = new Map<string, { subjectName: string; topics: number; curriculum: string }>();
  for (const subject of SYLLABUS) {
    for (const variant of variantsOf(subject)) {
      out.set(slugifySubject(variant.subjectName), {
        subjectName: variant.subjectName,
        topics: variant.topics.length,
        curriculum: subject.curriculum,
      });
    }
  }
  return out;
}

describe("the names a tutor actually writes", () => {
  const slugs = slugIndex();

  it.each(REAL_SUBJECTS)("covers %s, which is in the production data", (subject) => {
    const found = slugs.get(slugifySubject(subject));
    expect(found, `no syllabus filed under "${subject}" — its band can never render`).toBeDefined();
    expect(found!.topics).toBeGreaterThan(0);
  });

  it("matches the normalisation the band itself uses", () => {
    /**
     * `slugifySubject` here MUST equal `norm()` in src/lib/student/week.ts and
     * `normaliseSubject()` in the home loader and client. Four copies of one
     * rule; if any drifts, the join breaks and nothing says so.
     */
    expect(slugifySubject("Physics HL")).toBe("physics hl");
    expect(slugifySubject("  English A: Language and Literature ")).toBe("english a language and literature");
    expect(slugifySubject("Maths/Further")).toBe("maths further");
    expect(slugifySubject("IGCSE  Maths")).toBe("igcse maths");
  });
});

describe("Higher and Standard level are different denominators", () => {
  it("gives SL a strictly smaller syllabus than HL", () => {
    /**
     * Not a tidiness point. An SL student measured against the HL syllabus can
     * never reach full coverage, and would watch their percentage sit
     * permanently short for topics they are not taught — which reads as a
     * tutor who is behind.
     */
    const levelled = SYLLABUS.filter((subject) => subject.levels);
    expect(levelled.length, "no levelled subjects to check").toBeGreaterThan(5);

    for (const subject of levelled) {
      const variants = variantsOf(subject);
      const hl = variants.find((v) => v.subjectName === `${subject.subjectName} HL`);
      const sl = variants.find((v) => v.subjectName === `${subject.subjectName} SL`);
      expect(hl, `${subject.subjectName} has no HL variant`).toBeDefined();
      expect(sl, `${subject.subjectName} has no SL variant`).toBeDefined();
      expect(sl!.topics.length, `${subject.subjectName} SL is not smaller than HL`).toBeLessThan(hl!.topics.length);
      expect(sl!.topics.some((row) => isHigherLevelOnly(row.topic))).toBe(false);
    }
  });

  it("recognises both ways an HL-only topic is written", () => {
    // The trailing marker on a shared topic, and the leading one where being
    // HL is the name of the thing. Missing the second made IB English's SL
    // syllabus identical to its HL one.
    expect(isHigherLevelOnly("Vectors (HL)")).toBe(true);
    expect(isHigherLevelOnly("HL essay")).toBe(true);
    expect(isHigherLevelOnly("Kinematics")).toBe(false);
    // Not a false positive on a word that merely starts with those letters.
    expect(isHigherLevelOnly("HLA antigens")).toBe(false);
  });

  it("does not invent levels for a course that has none", () => {
    // IGCSE has no HL/SL, and "IGCSE Physics SL" is a subject that does not
    // exist. Filing one would let a typo match a syllabus.
    const igcse = SYLLABUS.filter((subject) => subject.curriculum === "IGCSE");
    for (const subject of igcse) {
      expect(subject.levels ?? false, `${subject.subjectName} is IGCSE and must not be levelled`).toBe(false);
    }
  });
});

describe("the rows the seed will write", () => {
  it("has no duplicate (curriculum, slug, topic), which the unique index would reject", () => {
    /**
     * A duplicate fails the insert halfway through, leaving the table
     * part-seeded — cheaper to find here. Two aliases that normalise to the
     * same slug are the usual cause, which `variantsOf` drops on purpose.
     */
    const seen = new Set<string>();
    const dupes: string[] = [];
    for (const subject of SYLLABUS) {
      for (const variant of variantsOf(subject)) {
        const slug = slugifySubject(variant.subjectName);
        for (const row of variant.topics) {
          const key = `${subject.curriculum}/${slug}/${row.topic}`;
          if (seen.has(key)) dupes.push(key);
          seen.add(key);
        }
      }
    }
    expect(dupes).toEqual([]);
  });

  it("never files one name under two curricula with different topic sets", () => {
    /**
     * "Mathematics" exists in both IB and IGCSE, which is correct and fine —
     * the band matches on subject name only, so a student's IB Mathematics
     * notes would be measured against whichever row set came back.
     *
     * This test documents that the loader does NOT filter by curriculum, and
     * fails if a name appears in both with WILDLY different sizes, which is
     * the shape that would make a coverage figure meaningless.
     */
    const bySlug = new Map<string, number[]>();
    for (const subject of SYLLABUS) {
      for (const variant of variantsOf(subject)) {
        const slug = slugifySubject(variant.subjectName);
        bySlug.set(slug, [...(bySlug.get(slug) ?? []), variant.topics.length]);
      }
    }
    for (const [slug, sizes] of bySlug) {
      if (sizes.length < 2) continue;
      const min = Math.min(...sizes);
      const max = Math.max(...sizes);
      expect(max / min, `"${slug}" differs wildly between curricula: ${sizes.join(" vs ")}`).toBeLessThan(3);
    }
  });

  it("gives every subject a real syllabus rather than a token one", () => {
    // A subject with three topics produces a coverage figure that jumps from
    // 0% to 33% on one lesson, which is noise rather than progress.
    for (const subject of SYLLABUS) {
      const total = subject.units.reduce((sum, group) => sum + group.topics.length, 0);
      expect(total, `${subject.curriculum} ${subject.subjectName} has too few topics`).toBeGreaterThanOrEqual(10);
    }
  });

  it("has no empty or duplicated topic text within a subject", () => {
    for (const subject of SYLLABUS) {
      const topics = subject.units.flatMap((group) => group.topics);
      for (const topic of topics) expect(topic.trim().length).toBeGreaterThan(2);
      expect(new Set(topics).size, `${subject.subjectName} repeats a topic`).toBe(topics.length);
    }
  });
});
