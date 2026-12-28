/**
 * A student's own remark on a question: how it felt (one), why (any), a line to themselves, and what they highlighted.
 * What was hard and what still waits then follows them: in the bank's filter, on the card and in My list.
 *
 * Pure: the server, the browser and the tests share it.
 */

import { cleanHighlights, type Highlight } from "./highlights";

export const FEELS = ["ok", "struggling", "later"] as const;
export type Feel = (typeof FEELS)[number];
export const FEEL_WORDS: Record<Feel, string> = { ok: "I'm OK with this", struggling: "Struggling", later: "Will do" };

export const WHYS = ["start", "forgot", "slip", "misread", "slow", "exam"] as const;
export type Why = (typeof WHYS)[number];
/** What each reason says, and one thing to try when it keeps coming back. */
export const WHY_WORDS: Record<Why, { label: string; tip: string | null }> = {
  start: { label: "Did not know how to start", tip: "Read the topic's worked example again, then try the first line of a new question on your own." },
  forgot: { label: "Forgot a formula or fact", tip: "Write it from memory before each session, then check it." },
  slip: { label: "Small slip in the working", tip: "Leave two minutes to check signs, brackets and rounding." },
  misread: { label: "Misread the question", tip: "Underline the command word and the units before you write anything." },
  slow: { label: "Took too long", tip: "Aim for about one minute a mark, and move on when a part is stuck." },
  exam: { label: "Good one to see again before the exam", tip: null },
};

export const NOTE_MAX = 280;

export type Remark = { feel: Feel | null; whys: Why[]; note: string | null; highlights: Highlight[] };
/** A remark with the question it is on, for lists and filters. */
export type RemarkItem = Remark & {
  /** The question's id. */
  ref: string;
  topic: string | null;
  title: string;
  detail: string;
  /** When it was last changed. */
  at: string;
  best?: number;
  max?: number;
  /** When it was last answered. */
  triedAt?: string;
};

export const EMPTY: Remark = { feel: null, whys: [], note: null, highlights: [] };
export const isEmpty = (r: Remark) => !r.feel && r.whys.length === 0 && !r.note && r.highlights.length === 0;

/** What a browser sent, made safe; null when it is not a remark at all. */
export function cleanRemark(input: unknown): Remark | null {
  if (!input || typeof input !== "object") return null;
  const { feel, whys, note, highlights } = input as Record<string, unknown>;
  if (feel !== null && feel !== undefined && !(FEELS as readonly unknown[]).includes(feel)) return null;
  const words = typeof note === "string" ? note.replace(/\s+/g, " ").trim().slice(0, NOTE_MAX) : "";
  return { feel: (feel as Feel | null | undefined) ?? null, whys: WHYS.filter((w) => Array.isArray(whys) && whys.includes(w)), note: words || null, highlights: cleanHighlights(highlights) };
}

type Mark = { best: number; max: number };
/** "I'm OK with this", but marks were lost: the most useful kind of question to see again. */
export const sureButWrong = (r: { feel: Feel | null }, mark: Mark | null | undefined) => r.feel === "ok" && !!mark && mark.best < mark.max;
/** "Will do", and since then it was done. */
export const nowDone = (r: Pick<RemarkItem, "feel" | "at" | "triedAt">) => r.feel === "later" && !!r.triedAt && r.triedAt > r.at;

/** The views of a list of remarks: one for each feeling, and the ones worth finding on their own. */
export const REMARK_VIEWS = ["struggling", "later", "sure", "ok", "note", "coloured"] as const;
export type RemarkView = (typeof REMARK_VIEWS)[number];
export const VIEW_WORDS: Record<RemarkView, string> = { struggling: FEEL_WORDS.struggling, later: FEEL_WORDS.later, sure: "Felt OK, but lost marks", ok: FEEL_WORDS.ok, note: "With my note", coloured: "With my highlights" };

export function inView(r: RemarkItem, view: RemarkView): boolean {
  if (view === "sure") return sureButWrong(r, r.max === undefined ? null : { best: r.best ?? 0, max: r.max });
  if (view === "note") return !!r.note;
  if (view === "coloured") return r.highlights.length > 0;
  if (view === "later") return r.feel === "later" && !nowDone(r);
  return r.feel === view;
}

/** The reason ticked most, once it is a pattern and not one bad day. */
export function topReason(items: readonly Pick<Remark, "whys">[], from = 3): { why: Why; count: number } | null {
  const best = WHYS.filter((w) => WHY_WORDS[w].tip)
    .map((why) => ({ why, count: items.filter((r) => r.whys.includes(why)).length }))
    .reduce((a, b) => (b.count > a.count ? b : a));
  return best.count >= from ? best : null;
}
