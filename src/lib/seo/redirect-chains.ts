import { normalisePath } from "./orphans";

/**
 * Redirects that do not land in one hop.
 *
 * Pure. Takes a flat list of exact-path redirect rules and walks them, so the
 * rule can be tested instead of trusted.
 *
 * ## The two things this is looking for
 *
 * **A chain.** `/a/ -> /b/ -> /c/`. Every hop costs a round trip, Google
 * follows a limited number of them before giving up, and the link equity that
 * survives the walk is not what arrived at the first URL. One hop is correct;
 * two is a rule somebody added without checking where the destination already
 * pointed, which is how `/courses/` and `/tutor-profile/` style tables grow.
 *
 * **A loop.** `/a/ -> /b/ -> /a/`, or the single-rule version `/a/ -> /a/`.
 * This is the one that matters: a crawler following it never terminates on its
 * own, the browser shows ERR_TOO_MANY_REDIRECTS, and the page is simply gone
 * from the index. A loop is not a slower chain — it is an outage on that URL.
 *
 * ## What it does NOT walk
 *
 * Exact paths only. A Next.js rule with a `:param` or a `*` cannot be resolved
 * without the request it would match, so pattern rules are counted and
 * reported as skipped rather than guessed at. A checker that silently ignores
 * half its input is worse than one that says what it left out.
 */

export type RedirectRule = {
  source: string;
  destination: string;
  /** 301/302/307/308. Carried through to the report, never interpreted. */
  status?: number | null;
  /** Where the rule came from, e.g. "code" or "database". */
  origin?: string;
};

export type RedirectChain = {
  kind: "loop" | "chain";
  /** The URL a crawler asks for first. */
  start: string;
  /** Every URL in the walk, in order. A loop repeats its entry point at the end. */
  hops: string[];
  /** The URL that finally answers, or null when the walk never terminates. */
  final: string | null;
  /** How many 3xx responses a crawler follows. */
  length: number;
  /** Which rule tables took part, so the fix has an address. */
  origins: string[];
};

export type RedirectChainReport = {
  /** Loops first, then the longest chains. Capped — read `total`. */
  chains: RedirectChain[];
  /** How many chains and loops exist in full, before the display cap. */
  total: number;
  /** How many of them are in `chains`. */
  shown: number;
  capped: boolean;
  loops: number;
  /** The worst hop count found. */
  longest: number;
  /** Exact-path rules walked. */
  rules: number;
  /** Rules with a `:param` or `*`, which cannot be walked without a request. */
  skippedPatterns: string[];
  /**
   * One source declared twice with different destinations.
   *
   * Which one wins depends on table order, which means the answer depends on
   * something nobody is looking at. Reported separately because it is not a
   * chain — it is two rules fighting.
   */
  conflictingSources: Array<{ source: string; destinations: string[] }>;
  verdict: string;
};

/** A rule whose source is a pattern cannot be resolved without a request. */
function isPattern(path: string): boolean {
  return path.includes(":") || path.includes("*") || path.includes("(");
}

/**
 * Walk every redirect source to the end and report the ones that take more
 * than one hop, or never end.
 */
export function findRedirectChains(input: {
  rules: readonly RedirectRule[];
  /** Cap the reported list. The counts are always complete. */
  limit?: number;
}): RedirectChainReport {
  const limit = input.limit ?? 100;

  const next = new Map<string, { to: string; origin: string }>();
  const skippedPatterns: string[] = [];
  const seenDestinations = new Map<string, Set<string>>();

  for (const rule of input.rules) {
    const rawSource = (rule.source ?? "").trim();
    const rawDestination = (rule.destination ?? "").trim();
    if (!rawSource || !rawDestination) continue;

    if (isPattern(rawSource) || isPattern(rawDestination)) {
      skippedPatterns.push(rawSource);
      continue;
    }

    const source = normalisePath(rawSource);
    const destination = normalisePath(rawDestination);
    // An off-site destination normalises to null. It terminates the walk by
    // definition — nothing on this site redirects again — so it is not a chain.
    if (!source || !destination) continue;

    const claimed = seenDestinations.get(source) ?? new Set<string>();
    claimed.add(destination);
    seenDestinations.set(source, claimed);

    // First rule wins, matching how an ordered redirect table is applied.
    if (!next.has(source)) next.set(source, { to: destination, origin: rule.origin ?? "unknown" });
  }

  const conflictingSources = [...seenDestinations.entries()]
    .filter(([, destinations]) => destinations.size > 1)
    .map(([source, destinations]) => ({ source, destinations: [...destinations].sort() }))
    .sort((a, b) => a.source.localeCompare(b.source));

  const chains: RedirectChain[] = [];
  /** A loop is the same cycle whichever node you enter it at; report it once. */
  const loopsSeen = new Set<string>();

  for (const start of next.keys()) {
    const hops: string[] = [start];
    const visited = new Set<string>([start]);
    const origins = new Set<string>();

    let current = start;
    let looped = false;

    for (;;) {
      const step = next.get(current);
      if (!step) break;
      origins.add(step.origin);
      hops.push(step.to);
      if (visited.has(step.to)) {
        looped = true;
        break;
      }
      visited.add(step.to);
      current = step.to;
    }

    const length = hops.length - 1;

    if (looped) {
      const key = [...visited].sort().join(">");
      if (loopsSeen.has(key)) continue;
      loopsSeen.add(key);
      chains.push({
        kind: "loop",
        start,
        hops,
        final: null,
        length,
        origins: [...origins].sort(),
      });
      continue;
    }

    // One hop is what a redirect is for. Only report the ones that are not.
    if (length < 2) continue;

    chains.push({
      kind: "chain",
      start,
      hops,
      final: hops[hops.length - 1]!,
      length,
      origins: [...origins].sort(),
    });
  }

  // Loops first: a loop is an outage, a chain is a tax.
  chains.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "loop" ? -1 : 1;
    return b.length - a.length || a.start.localeCompare(b.start);
  });

  const loops = chains.filter((chain) => chain.kind === "loop").length;
  const longest = chains.reduce((worst, chain) => Math.max(worst, chain.length), 0);

  return {
    chains: chains.slice(0, limit),
    total: chains.length,
    shown: Math.min(chains.length, limit),
    capped: chains.length > limit,
    loops,
    longest,
    rules: next.size,
    skippedPatterns,
    conflictingSources,
    verdict: verdictFor({ total: chains.length, loops, longest, rules: next.size }),
  };
}

function verdictFor(input: { total: number; loops: number; longest: number; rules: number }): string {
  if (input.rules === 0) return "No exact-path redirect rules were supplied, so nothing was walked.";
  if (input.loops > 0) {
    return `${input.loops} redirect loop(s). A looping URL never answers — the browser gives up and Google drops the page. Fix these before anything else on this board.`;
  }
  if (input.total === 0) {
    return `All ${input.rules} redirect rules land in one hop.`;
  }
  return `${input.total} redirect(s) take more than one hop, the worst ${input.longest}. Point each source straight at its final destination.`;
}
