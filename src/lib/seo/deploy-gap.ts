import { normalisePath } from "./orphans";

/**
 * Content that exists here and not there.
 *
 * Pure. Takes two lists of paths — what this checkout believes it publishes,
 * and what the live site actually serves — and reports the difference.
 *
 * ## Why this is not paranoia
 *
 * The blog rewrite sat undeployed for twenty-seven days. Every post existed on
 * disk, the build was green, the work was "done", and 2,735 internal links
 * pointed at pages the live site had never heard of. Nobody noticed, because
 * every signal anyone was looking at — the repository, the tests, the build —
 * was telling the truth about the wrong machine.
 *
 * "It built" is not evidence that it shipped. This is the check that says so.
 *
 * ## Both directions matter
 *
 * **Missing** — in the sitemap, not live. Content written and not deployed,
 * which is the 27-day failure.
 *
 * **Stale** — live, not in the sitemap. A page that was removed from the
 * source and is still being served: it keeps collecting links and impressions,
 * and it is invisible to every local check. Reporting only the first direction
 * is how a deleted section lives on for a year.
 */

export type DeployGap = {
  /** In the sitemap, absent from the live site. Written and never deployed. */
  missing: string[];
  /** Live, absent from the sitemap. Deleted from source and still served. */
  stale: string[];
  /**
   * The TRUE counts, before the display cap.
   *
   * `missing` and `stale` are truncated to `limit` so a page can render them.
   * Every judgement about severity must use these instead: reading
   * `missing.length` means a gap of ten thousand and a gap of one hundred look
   * identical, and with a small `limit` a real gap can be dismissed as
   * trivial. A capped list that is mistaken for a complete one is the same
   * failure as a truncated table that looks finished.
   */
  missingTotal: number;
  staleTotal: number;
  /** Paths present in both. */
  matched: number;
  /** How many paths each side claimed. */
  expected: number;
  live: number;
  /** 0-100. 100 means the live site serves exactly what this checkout says. */
  agreement: number;
  /** A sentence to put on a screen. */
  verdict: string;
};

/**
 * Compare what should be live with what is.
 *
 * Both sides are normalised through `normalisePath`, so a trailing-slash
 * difference between the sitemap and the server does not report every page on
 * the site as both missing and stale at once — which is the shape of mistake
 * that makes a report like this get ignored.
 */
export function findDeployGap(input: {
  /** Paths this checkout believes it publishes. */
  expected: readonly string[];
  /** Paths the live site actually serves. */
  live: readonly string[];
  /** Paths that are deliberately live-only, e.g. a legacy redirect target. */
  ignore?: readonly string[];
  /** Cap the reported lists; the counts are always complete. */
  limit?: number;
}): DeployGap {
  const limit = input.limit ?? 100;

  const normalise = (list: readonly string[]): Set<string> => {
    const out = new Set<string>();
    for (const entry of list) {
      const path = normalisePath(entry);
      if (path) out.add(path);
    }
    return out;
  };

  const expected = normalise(input.expected);
  const live = normalise(input.live);
  const ignore = normalise(input.ignore ?? []);

  const missing: string[] = [];
  for (const path of expected) {
    if (ignore.has(path)) continue;
    if (!live.has(path)) missing.push(path);
  }

  const stale: string[] = [];
  for (const path of live) {
    if (ignore.has(path)) continue;
    if (!expected.has(path)) stale.push(path);
  }

  missing.sort();
  stale.sort();

  const considered = [...expected].filter((p) => !ignore.has(p)).length;
  const matched = considered - missing.length;

  /**
   * Agreement is measured against what we EXPECT to be live.
   *
   * Not against the union of both sides. A deploy that shipped everything and
   * also serves fifty stale pages has deployed correctly and has a separate
   * cleanup problem — folding the two into one number would make a successful
   * deploy look like a partial one and train people to ignore the figure.
   */
  const agreement = considered > 0 ? Math.round((matched / considered) * 100) : 100;

  return {
    missing: missing.slice(0, limit),
    stale: stale.slice(0, limit),
    missingTotal: missing.length,
    staleTotal: stale.length,
    matched,
    expected: considered,
    live: live.size,
    agreement,
    verdict: verdictFor({ missing: missing.length, stale: stale.length, agreement, considered }),
  };
}

function verdictFor(input: {
  missing: number;
  stale: number;
  agreement: number;
  considered: number;
}): string {
  if (input.considered === 0) {
    return "Nothing to compare — this checkout claims to publish no pages.";
  }
  if (input.missing === 0 && input.stale === 0) {
    return "The live site serves exactly what this checkout publishes.";
  }
  if (input.missing === 0) {
    return `Everything is deployed. ${input.stale} page(s) are still served but no longer in the sitemap — removed from source and not from the server.`;
  }
  if (input.agreement < 50) {
    return `Only ${input.agreement}% of this checkout's pages are live. ${input.missing} page(s) have been written and never deployed — this looks like a deploy that did not happen, not a few stragglers.`;
  }
  return `${input.missing} page(s) are in the sitemap and not live. Content is written and not deployed; "it built" is not evidence that it shipped.`;
}

/**
 * Group a gap by first path segment.
 *
 * The same reasoning as the orphan report: a flat list of 800 missing paths is
 * not actionable, and "/blog/ is entirely missing" is — it names one content
 * set and one deploy.
 */
export function gapBySet(paths: readonly string[]): Array<{ set: string; count: number }> {
  const sets = new Map<string, number>();
  for (const path of paths) {
    const set = path.split("/")[1] || "(root)";
    sets.set(set, (sets.get(set) ?? 0) + 1);
  }
  return [...sets.entries()]
    .map(([set, count]) => ({ set, count }))
    .sort((a, b) => b.count - a.count || a.set.localeCompare(b.set));
}

/**
 * Is this gap worth stopping for?
 *
 * A handful of paths is a race between a sitemap regeneration and a deploy. A
 * whole set is a deploy that did not happen.
 */
export function isSeriousGap(gap: DeployGap, threshold = 25): boolean {
  // `missingTotal`, never `missing.length` — the latter is capped for display,
  // so with a small limit a gap of thousands would read as a gap of a few.
  if (gap.missingTotal === 0) return false;
  if (gap.agreement < 95) return true;
  return gap.missingTotal >= threshold;
}
