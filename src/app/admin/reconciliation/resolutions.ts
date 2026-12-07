/**
 * How a mismatch may be closed.
 *
 * Its own module, with no `"use server"` and no imports, because three places
 * need it: the server action that validates the submission, the page that
 * prints what a resolved row was closed with, and the client control that
 * offers the choice. A `"use server"` file may only export async functions, so
 * this cannot live beside the action that uses it.
 *
 * A typed kind rather than free text alone: "resolved" on its own is
 * unreadable six months later and cannot be counted, so the kind says what KIND
 * of thing happened and the written reason says what happened. Both are stored.
 */

export const RESOLUTIONS = [
  { value: "recorded_late", label: "Our row now exists (webhook replayed, or recorded by hand)" },
  { value: "amount_corrected", label: "Our amount was wrong and has been corrected" },
  { value: "gateway_deduction", label: "A gateway deduction, not a shortfall" },
  { value: "settled_later", label: "Settled in a later batch" },
  { value: "duplicate_line", label: "Duplicate line in the report" },
  { value: "written_off", label: "Written off — accepted as a loss" },
  { value: "no_action", label: "Investigated, nothing to do" },
] as const;

export type ResolutionKind = (typeof RESOLUTIONS)[number]["value"];

const LABELS: Record<string, string> = Object.fromEntries(
  RESOLUTIONS.map((resolution) => [resolution.value, resolution.label]),
);

/** `Object.hasOwn`, because the kind arrives from a form and from the database. */
export function isResolutionKind(value: string): value is ResolutionKind {
  return Object.hasOwn(LABELS, value);
}

/**
 * The label for a stored resolution.
 *
 * Rows are stored as `kind: the written reason`, so the stored string is split
 * on the first colon. An unknown kind prints as itself rather than as nothing —
 * a resolution written by an older build must still be readable.
 */
export function describeResolution(stored: string | null): { label: string; reason: string } {
  if (!stored) return { label: "—", reason: "" };
  const split = stored.indexOf(":");
  const kind = split >= 0 ? stored.slice(0, split).trim() : stored.trim();
  const reason = split >= 0 ? stored.slice(split + 1).trim() : "";
  return { label: Object.hasOwn(LABELS, kind) ? LABELS[kind]! : kind, reason };
}
