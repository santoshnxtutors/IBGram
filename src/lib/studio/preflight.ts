/**
 * The pre-flight as it is kept: what a participant's device check found, saved
 * so the tutor (in the lobby) and ops can see it before the class goes wrong.
 *
 * Pure. The probes live in `Preflight.tsx`; the write in `preflight-actions.ts`.
 */

import { z } from "zod";

export const OUTCOMES = ["pass", "warn", "fail", "unknown"] as const;
export type PreflightOutcome = (typeof OUTCOMES)[number];

/**
 * What a browser may send. It is a claim from the client, so every string has
 * a ceiling and the shape is closed — this reaches a Json column and another
 * person's screen.
 */
export const preflightResultsSchema = z.object({
  checks: z
    .array(
      z.object({
        id: z.string({ message: "Each check needs an id." }).min(1, { message: "Each check needs an id." }).max(32, { message: "A check id is at most 32 characters." }),
        label: z.string({ message: "Each check needs a label." }).max(40, { message: "A check label is at most 40 characters." }),
        outcome: z.enum(OUTCOMES, { message: "A check outcome must be pass, warn, fail or unknown." }),
        detail: z.string({ message: "Each check needs a detail." }).max(400, { message: "A check detail is at most 400 characters." }),
      }),
      { message: "Checks must be a list." },
    )
    .max(10, { message: "At most 10 checks." }),
  /** "normal" | "low-bandwidth" as `recommendedMode` chose. */
  mode: z.string({ message: "Mode must be text." }).max(32, { message: "Mode is at most 32 characters." }),
  belowSpeechFloor: z.boolean({ message: "belowSpeechFloor must be true or false." }),
});

export type PreflightResults = z.infer<typeof preflightResultsSchema>;

export type PreflightSummary = {
  /** The worst outcome across checks — what the badge shows. */
  worst: PreflightOutcome;
  /** One line for the tutor: the checks that did not pass, or "All checks passed". */
  line: string;
  at: string;
  /** Run for this class, rather than carried over from an earlier one. */
  thisClass: boolean;
};

const RANK: Record<PreflightOutcome, number> = { pass: 0, unknown: 1, warn: 2, fail: 3 };

/**
 * Read a stored row back. Re-parsed, not trusted: the row was written by a
 * browser. Null when it does not parse, which the lobby shows as "no check".
 */
export function summarisePreflight(
  row: { results: unknown; createdAt: Date; sessionId: string | null },
  sessionId: string | null,
): PreflightSummary | null {
  const parsed = preflightResultsSchema.safeParse(row.results);
  if (!parsed.success) return null;
  const { checks, belowSpeechFloor } = parsed.data;

  let worst: PreflightOutcome = "pass";
  for (const check of checks) if (RANK[check.outcome] > RANK[worst]) worst = check.outcome;
  if (belowSpeechFloor) worst = "fail";

  const problems = checks
    .filter((check) => check.outcome === "fail" || check.outcome === "warn")
    .map((check) => `${check.label}: ${check.outcome === "fail" ? "problem" : "weak"}`);
  const line =
    problems.length > 0
      ? problems.join(" · ")
      : checks.length === 0
        ? "No checks recorded"
        : worst === "unknown"
          ? "Some checks could not be measured"
          : "All checks passed";

  return {
    worst,
    line,
    at: row.createdAt.toISOString(),
    thisClass: sessionId !== null && row.sessionId === sessionId,
  };
}

/**
 * How a summary is shown: a mark AND a word for every outcome, so the result
 * never rests on colour alone. Shared by the tutor's lobby and the admin wall.
 */
export const PREFLIGHT_TONE: Record<PreflightOutcome, { mark: string; colour: string; word: string }> = {
  pass: { mark: "✓", colour: "var(--ac-ok)", word: "Device check passed" },
  unknown: { mark: "?", colour: "var(--ac-ink-3)", word: "Device check incomplete" },
  warn: { mark: "!", colour: "var(--ac-warn)", word: "Device check: weak" },
  fail: { mark: "✕", colour: "var(--ac-danger)", word: "Device check: problem" },
};
