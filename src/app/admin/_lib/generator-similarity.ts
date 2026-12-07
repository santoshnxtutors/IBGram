/**
 * The generator's similarity gate, as pure functions.
 *
 * Split out of `generator-queue.ts` rather than living beside the queue it
 * serves, for the reason this codebase has split pure logic out twice before:
 * the queue imports Prisma, the audit spine and the generator itself, and a
 * module that heavy cannot be loaded by the test runner in reasonable time —
 * the first version of `generator-queue.test.ts` timed out during collection,
 * before a single assertion ran.
 *
 * So the rule that decides whether forty generated pages are forty pages or
 * one page forty times is a function with a test, and the queue re-exports it.
 *
 * No imports at all, deliberately.
 */

/**
 * Jaccard overlap of 4-word shingles, above which two pages are the same page.
 *
 * 0.4 for full prose, which is where the corpus checks in `scripts/*-seo`
 * settle: below it two pages about neighbouring areas legitimately share
 * boilerplate; above it they share paragraphs.
 */
export const SIMILARITY_THRESHOLD = 0.4;

/**
 * The same test against an existing page's opening, which is short, so a
 * higher bar — three sentences about "IB tutors in <area>" overlap heavily by
 * construction and only a near-copy clears 0.6.
 */
export const OPENING_THRESHOLD = 0.6;

/**
 * Overlapping 4-word windows, lower-cased, punctuation dropped.
 *
 * Four words is what the generator scripts use (`scripts/tutor-jobs-seo/check.ts`
 * and its siblings): short enough to catch a rewritten sentence, long enough
 * that two pages sharing a vocabulary do not look like two pages sharing a
 * text.
 */
export function shingles(text: string, size = 4): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const out = new Set<string>();
  for (let index = 0; index + size <= words.length; index += 1) {
    out.add(words.slice(index, index + size).join(" "));
  }
  return out;
}

/**
 * Jaccard: shared shingles over total distinct shingles.
 *
 * Zero when either side is too short to shingle. That case is not academic —
 * a generator that returns an empty body would otherwise be reported as a
 * perfect match against everything, and the gate would block the whole run
 * with a reason that points nowhere.
 */
export function similarity(a: string, b: string, size = 4): number {
  const left = shingles(a, size);
  const right = shingles(b, size);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const shingle of left) if (right.has(shingle)) shared += 1;
  return shared / (left.size + right.size - shared);
}

export type SimilarityVerdict = {
  blocked: boolean;
  score: number;
  /** What it is too close to: another page in this run, or one that exists. */
  against: string | null;
  kind: "in-job" | "existing" | "none";
};

/** The worst match wins — one duplicated passage is enough to fail the page. */
export function worstMatch(
  candidate: string,
  others: Array<{ label: string; text: string }>,
  threshold: number,
  kind: "in-job" | "existing",
): SimilarityVerdict {
  let best: SimilarityVerdict = { blocked: false, score: 0, against: null, kind: "none" };
  for (const other of others) {
    const score = similarity(candidate, other.text);
    if (score > best.score) best = { blocked: score >= threshold, score, against: other.label, kind };
  }
  return best;
}
