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

/* -------------------------------------------------------------------------- */
/* The live release versus GitHub main                                        */
/* -------------------------------------------------------------------------- */

/**
 * The path comparison above cannot see "merged to main, never deployed": the
 * crawler compares the live site with the live site's own sitemap, so a page
 * that only exists in git is absent from both sides. Commits can see it.
 */
export const GITHUB_REPO = "santoshnxtutors/IBGram";

/**
 * The commit a release folder was built from, or null.
 *
 * deploy.yml names every release `<7-char sha>-<run id>-<attempt>` and PM2 runs
 * the app with that folder as its working directory, so the folder name is
 * where the running server already knows its own commit. A dev checkout or the
 * pre-release layout has no commit to read, and gets null rather than a guess.
 */
export function releaseCommit(dir: string | null | undefined): string | null {
  const name = (dir ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const match = /^([0-9a-f]{7,40})-\d+-\d+$/i.exec(name);
  return match ? match[1]!.toLowerCase() : null;
}

export type CommitSummary = { sha: string; title: string; date: string | null };

export type CommitGap = {
  state: "up-to-date" | "behind" | "ahead" | "diverged" | "live-unknown" | "unchecked";
  /** The live release's commit, as short as the release folder spells it. */
  live: string | null;
  /** The newest commit on main, when GitHub answered. */
  main: CommitSummary | null;
  /** Commits on main the live release does not have, newest first; at most as many as were fetched. */
  notLive: CommitSummary[];
  /** The true count, which can exceed `notLive.length`. */
  notLiveTotal: number;
  /** Commits live carries that main does not: deployed from another branch, or main was rewound. */
  liveOnly: number;
  verdict: string;
};

function commitOf(raw: unknown): CommitSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as {
    sha?: unknown;
    commit?: { message?: unknown; committer?: { date?: unknown } | null; author?: { date?: unknown } | null };
  };
  if (typeof row.sha !== "string" || !row.sha) return null;
  const message = typeof row.commit?.message === "string" ? row.commit.message : "";
  const date = row.commit?.committer?.date ?? row.commit?.author?.date;
  return {
    sha: row.sha,
    title: message.split("\n")[0]!.trim() || "(no commit message)",
    date: typeof date === "string" ? date : null,
  };
}

const short = (sha: string) => sha.slice(0, 7);
const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * Compare the live release with GitHub main, from the two API answers.
 *
 * `commits` is `GET /repos/{repo}/commits?sha=main&per_page=N` (newest first)
 * and `compare` is `GET /repos/{repo}/compare/{live}...main?page=2`, which
 * carries the counts without the 1 MB of file diffs page 1 includes. Either is
 * null when its request failed or timed out. Pure, so every branch is tested
 * on fixtures without the network, and a GitHub outage renders "could not
 * check", never "up to date".
 */
export function compareLiveToMain(input: { live: string | null; commits: unknown; compare: unknown }): CommitGap {
  const list = Array.isArray(input.commits) ? input.commits : [];
  const main = commitOf(list[0]);
  const base = { live: input.live, main, notLive: [] as CommitSummary[], notLiveTotal: 0, liveOnly: 0 };

  if (!input.live) {
    return {
      ...base,
      state: "live-unknown",
      verdict:
        "This server is not running from a deploy release (its folder name carries no commit), so which commit is live cannot be read here. On the VPS it can.",
    };
  }

  const cmp = input.compare && typeof input.compare === "object" ? (input.compare as Record<string, unknown>) : null;
  const status = typeof cmp?.status === "string" ? cmp.status : null;
  if (!main || !cmp || !status) {
    return {
      ...base,
      state: "unchecked",
      verdict: `Could not check GitHub (it did not answer in time, or refused), so whether main has commits that are not live is unknown. Live is ${short(input.live)}.`,
    };
  }

  const ahead = Math.max(0, Number(cmp.ahead_by) || 0);
  const behind = Math.max(0, Number(cmp.behind_by) || 0);
  // The newest `ahead` commits on main are the ones live lacks (exact on a
  // linear history, which is how main is kept).
  const notLive = list
    .slice(0, ahead)
    .map(commitOf)
    .filter((commit): commit is CommitSummary => commit !== null);
  const gap = { ...base, notLive, notLiveTotal: ahead, liveOnly: behind };

  if (status === "identical" || (ahead === 0 && behind === 0)) {
    return { ...gap, state: "up-to-date", notLive: [], verdict: `Live is up to date: it runs ${short(main.sha)}, the newest commit on main.` };
  }
  if (ahead > 0 && behind === 0) {
    return {
      ...gap,
      state: "behind",
      verdict: `${plural(ahead, "commit on main is", "commits on main are")} not live. Live runs ${short(input.live)}; main is at ${short(main.sha)}.`,
    };
  }
  if (ahead === 0) {
    return {
      ...gap,
      state: "ahead",
      verdict: `Live runs ${plural(behind, "commit", "commits")} that main does not have, so it was deployed from another branch or main was rewound. Nothing on main is missing from live.`,
    };
  }
  return {
    ...gap,
    state: "diverged",
    verdict: `Live and main have diverged: ${plural(ahead, "commit on main is", "commits on main are")} not live, and live runs ${plural(behind, "commit", "commits")} that main does not have.`,
  };
}
