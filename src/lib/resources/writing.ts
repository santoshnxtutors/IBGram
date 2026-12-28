/**
 * What a student writes inside a Concept Room: an answer before ours is shown, a missing step, a note of their own.
 * It is kept with the place it was written and what that place asked, so My list can say what was written and where.
 *
 * Pure: the server, the browser and the tests share it.
 */

export const WRITING_MAX = 2000;
/** The place in every section for the student's own note. */
export const NOTE = "note";

/** How close their own words came to ours; the student's call. */
export const SAIDS = ["had", "partly", "not"] as const;
export type Said = (typeof SAIDS)[number];
export const SAID_WORDS: Record<Said, string> = { had: "I had it", partly: "Partly", not: "Not yet" };

export type Writing = { text: string; said: Said | null };
export type WritingItem = Writing & {
  /** `placeKey`: one place in one topic. */
  ref: string;
  /** The topic's path and title. */
  topic: string;
  title: string;
  /** The section's id, and its title when it was written. */
  section: string;
  part: string;
  /** What was asked there, as HTML; null for a note. */
  ask: string | null;
  at: string;
  /** Written, but the server has not kept it yet. */
  unsaved?: boolean;
};

export const placeKey = (topic: string, section: string, place: string) => `${topic}#${section}/${place}`;
export const isBlank = (w: Writing) => !w.text && !w.said;

/** What a browser sent, made safe; null when it is not writing at all. Lines and spaces stay as they were typed. */
export function cleanWriting(input: unknown): Writing | null {
  if (!input || typeof input !== "object") return null;
  const { text, said } = input as Record<string, unknown>;
  if (typeof text !== "string" || text.length > WRITING_MAX * 2) return null;
  if (said !== null && said !== undefined && !(SAIDS as readonly unknown[]).includes(said)) return null;
  // The database takes every character but this one.
  const words = text.replaceAll("\u0000", "").replace(/\r\n/g, "\n").slice(0, WRITING_MAX);
  return { text: words.trim() ? words : "", said: (said as Said | null | undefined) ?? null };
}
