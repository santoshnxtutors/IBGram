/**
 * The IA / EE workspace — teacherplan.md §7 Phase T6.
 *
 * > *"The IA / EE document — long-form, collaborative, with the criterion
 * > checklist down the side. Internal Assessment is where IB families spend
 * > real money and where nobody has built anything good."*
 *
 * Pure. No React, no Prisma, no LiveKit. The component owns the transport and
 * the server action owns the writes; everything that decides what a document
 * IS lives here so it can be tested without any of them.
 *
 * ## Paragraphs, not a string
 *
 * A long-form document edited by two people cannot be one `string` on the
 * wire. Two peers typing in different paragraphs would each send the whole
 * body, and the later packet would erase the other's work wholesale — the
 * failure every naive shared editor has, and it is worst exactly when the
 * document is long, which is the case this feature exists for.
 *
 * So the document is a list of addressed paragraphs, each carrying its own
 * `version` / `versionNonce`, and merging reuses `winner()` from `board.ts`
 * unchanged. Same convergence rule as the whiteboard: higher version wins, a
 * tie breaks on the nonce, and both peers reach the SAME arbitrary answer, so
 * they cannot diverge permanently.
 *
 * It is deliberately NOT a character-level CRDT. That is the right answer for
 * Google Docs and the wrong one here: an IA session is a tutor and one student
 * working through a draft paragraph by paragraph, usually talking rather than
 * typing simultaneously into the same sentence. Paragraph granularity costs a
 * lost keystroke in a genuinely rare collision and saves an entire dependency,
 * a merge algorithm nobody on this codebase can debug, and the memory it
 * carries on a phone.
 */

import { type BoardElement, winner } from "./board";

/* -------------------------------------------------------------------------- */
/* 1 — the criteria                                                           */
/* -------------------------------------------------------------------------- */

export type Criterion = {
  /** "A", "B", … — what the subject guide calls it. */
  key: string;
  title: string;
  /** Marks available for this criterion. */
  marks: number;
  /** What the examiner is actually looking for, in one sentence. */
  looksFor: string;
};

export type CriterionSet = {
  id: string;
  /** What a tutor calls it in the picker. */
  label: string;
  /**
   * Which guide these came from, and when they were last checked.
   *
   * Carried as data and SHOWN in the UI rather than left in a comment,
   * because IB rewrites subject guides on a rolling cycle and a checklist that
   * silently describes a retired syllabus is worse than no checklist: the
   * student writes to it and loses marks against the current one.
   */
  source: string;
  criteria: Criterion[];
};

/**
 * The Extended Essay, which is the same five criteria for every subject.
 *
 * The most stable thing in this file — the A–E structure and the 34-mark total
 * have held across the current guide's lifetime.
 */
export const EE_CRITERIA: CriterionSet = {
  id: "ee",
  label: "Extended Essay",
  source: "EE guide, A–E, 34 marks",
  criteria: [
    {
      key: "A",
      title: "Focus and method",
      marks: 6,
      looksFor: "A sharp research question, a subject that genuinely fits it, and a method the essay actually follows.",
    },
    {
      key: "B",
      title: "Knowledge and understanding",
      marks: 6,
      looksFor: "Sources used with understanding rather than quoted at, and subject terminology used accurately throughout.",
    },
    {
      key: "C",
      title: "Critical thinking",
      marks: 12,
      looksFor: "Analysis and evaluation that argues, not summarises. Worth more than any other criterion — spend the time here.",
    },
    {
      key: "D",
      title: "Presentation",
      marks: 4,
      looksFor: "Structure, layout, citations and a contents page that match the expected format. Cheap marks, routinely dropped.",
    },
    {
      key: "E",
      title: "Engagement",
      marks: 6,
      looksFor: "The RPPF, in the student's own voice: decisions made, things that went wrong, what they would do differently.",
    },
  ],
};

/** Mathematics AA and AI internal assessment — the exploration. */
export const MATHS_IA_CRITERIA: CriterionSet = {
  id: "maths-ia",
  label: "Maths IA (AA / AI)",
  source: "Mathematics guide, A–E, 20 marks",
  criteria: [
    { key: "A", title: "Presentation", marks: 4, looksFor: "Coherent, organised and concise. A reader should not have to reconstruct the argument." },
    { key: "B", title: "Mathematical communication", marks: 4, looksFor: "Correct notation, defined variables, and every symbol explained the first time it appears." },
    { key: "C", title: "Personal engagement", marks: 3, looksFor: "Evidence the student chose this and thought about it themselves, not a topic handed to them." },
    { key: "D", title: "Reflection", marks: 3, looksFor: "Reflection that changes the direction of the work, not a paragraph bolted on at the end." },
    { key: "E", title: "Use of mathematics", marks: 6, looksFor: "Mathematics at or beyond the level of the course, correct, and relevant to the question asked." },
  ],
};

/** The sciences investigation (biology, chemistry, physics). */
export const SCIENCES_IA_CRITERIA: CriterionSet = {
  id: "sciences-ia",
  label: "Sciences IA (scientific investigation)",
  source: "Sciences guide, first assessment 2025, 24 marks",
  criteria: [
    { key: "A", title: "Research design", marks: 6, looksFor: "A focused question, named variables, and a method somebody else could repeat." },
    { key: "B", title: "Data analysis", marks: 6, looksFor: "Raw data recorded with uncertainties, processed correctly, and presented so the trend is visible." },
    { key: "C", title: "Conclusion", marks: 6, looksFor: "A conclusion that answers the question and is justified by the data, with reference to accepted science." },
    { key: "D", title: "Evaluation", marks: 6, looksFor: "Real limitations with real impact on the result — not 'human error' and not 'more trials'." },
  ],
};

export const CRITERION_SETS: readonly CriterionSet[] = [
  EE_CRITERIA,
  MATHS_IA_CRITERIA,
  SCIENCES_IA_CRITERIA,
] as const;

export function criterionSet(id: string): CriterionSet | null {
  return CRITERION_SETS.find((set) => set.id === id) ?? null;
}

/** Total marks available in a set. Derived, never typed twice. */
export function totalMarks(set: CriterionSet): number {
  return set.criteria.reduce((sum, criterion) => sum + criterion.marks, 0);
}

/* -------------------------------------------------------------------------- */
/* 2 — the checklist                                                          */
/* -------------------------------------------------------------------------- */

/** Where one criterion stands, as the tutor has marked it. */
export type CriterionState = "not-started" | "drafted" | "needs-work" | "done";

export const CRITERION_STATES: readonly CriterionState[] = [
  "not-started",
  "drafted",
  "needs-work",
  "done",
] as const;

export function isCriterionState(value: unknown): value is CriterionState {
  return typeof value === "string" && (CRITERION_STATES as readonly string[]).includes(value);
}

export const CRITERION_LABELS: Record<CriterionState, string> = {
  "not-started": "Not started",
  drafted: "Drafted",
  "needs-work": "Needs work",
  done: "Done",
};

export type Checklist = Record<string, CriterionState>;

/**
 * How far through the criteria this draft is, as a percentage.
 *
 * **Weighted by marks, not by criterion count.** EE criterion C is worth 12 of
 * 34 marks — a third of the essay — and counting it as one of five would tell
 * a student they are 80% done when the part that carries the grade is
 * untouched. `needs-work` counts for nothing: it is a criterion that has been
 * looked at and found wanting, which is not progress toward a mark.
 */
export function progress(set: CriterionSet, checklist: Checklist): number {
  const total = totalMarks(set);
  if (total === 0) return 0;

  const done = set.criteria.reduce((sum, criterion) => {
    const state = checklist[criterion.key];
    if (state === "done") return sum + criterion.marks;
    // A draft is real work, and showing zero for it makes the bar feel stuck.
    if (state === "drafted") return sum + criterion.marks / 2;
    return sum;
  }, 0);

  return Math.round((done / total) * 100);
}

/**
 * What to do next, named.
 *
 * The criterion worth the most marks that is not done yet. Not the first
 * unstarted one in order — a student with A, B and D drafted and C untouched
 * should be sent to C, because C is twelve marks and D is four.
 */
export function nextCriterion(set: CriterionSet, checklist: Checklist): Criterion | null {
  const outstanding = set.criteria.filter((criterion) => checklist[criterion.key] !== "done");
  if (outstanding.length === 0) return null;

  return outstanding.reduce((best, criterion) => (criterion.marks > best.marks ? criterion : best));
}

/* -------------------------------------------------------------------------- */
/* 3 — the document                                                           */
/* -------------------------------------------------------------------------- */

/**
 * One paragraph.
 *
 * `version` and `versionNonce` are deliberately the same two fields a
 * `BoardElement` carries, so `winner()` merges a paragraph without a second
 * convergence rule existing in this codebase. Two rules is how two surfaces
 * end up disagreeing about who won.
 */
export type Paragraph = {
  id: string;
  version: number;
  versionNonce: number;
  text: string;
  /** Which criterion this paragraph is working on, if the tutor has said. */
  criterion: string | null;
  /** Soft-deleted, because removing it locally cannot remove it on the peer. */
  deleted?: boolean;
};

export type IaEeDocument = {
  setId: string;
  title: string;
  paragraphs: Paragraph[];
  checklist: Checklist;
};

/** A paragraph read off the wire is unknown data until this says otherwise. */
export function parseParagraph(raw: unknown): Paragraph | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;

  const id = candidate.id;
  if (typeof id !== "string" || !id || id.length > 64) return null;

  const version = candidate.version;
  const versionNonce = candidate.versionNonce;
  if (typeof version !== "number" || !Number.isFinite(version)) return null;
  if (typeof versionNonce !== "number" || !Number.isFinite(versionNonce)) return null;

  const text = candidate.text;
  if (typeof text !== "string") return null;

  const criterion = candidate.criterion;

  return {
    id,
    version,
    versionNonce,
    // A ceiling, because this arrives from another browser. A paragraph longer
    // than this is a paste of an entire essay into one block, which the
    // paragraph model cannot merge usefully anyway.
    text: text.slice(0, MAX_PARAGRAPH_LENGTH),
    criterion: typeof criterion === "string" && criterion.length <= 8 ? criterion : null,
    deleted: candidate.deleted === true,
  };
}

export const MAX_PARAGRAPH_LENGTH = 8_000;
export const MAX_PARAGRAPHS = 400;

/**
 * Merge incoming paragraphs into the local document.
 *
 * Order follows the LOCAL document with genuinely new paragraphs appended, for
 * the same reason `reconcile` does it on the board: reordering on every merge
 * would make the other person's paragraph jump position under the cursor
 * mid-sentence.
 *
 * `winner` is `board.ts`'s, applied to the two shared fields. A tie on
 * `version` breaks on the random `versionNonce`, so both peers pick the same
 * arbitrary winner and the documents cannot drift apart permanently.
 */
export function mergeParagraphs(
  local: readonly Paragraph[],
  incoming: readonly Paragraph[],
): Paragraph[] {
  const merged = local.map((paragraph) => ({ ...paragraph }));
  const index = new Map(merged.map((paragraph, at) => [paragraph.id, at]));

  for (const theirs of incoming) {
    const at = index.get(theirs.id);
    if (at === undefined) {
      if (merged.length >= MAX_PARAGRAPHS) continue;
      index.set(theirs.id, merged.length);
      merged.push({ ...theirs });
      continue;
    }

    const mine = merged[at]!;
    const won = winner(mine as unknown as BoardElement, theirs as unknown as BoardElement);
    merged[at] = won as unknown as Paragraph;
  }

  return merged;
}

/** The paragraphs that have changed since we last sent, so we send a diff. */
export function changedSince(
  paragraphs: readonly Paragraph[],
  sent: ReadonlyMap<string, number>,
): Paragraph[] {
  return paragraphs.filter((paragraph) => sent.get(paragraph.id) !== paragraph.version);
}

export function versionsOf(paragraphs: readonly Paragraph[]): Map<string, number> {
  return new Map(paragraphs.map((paragraph) => [paragraph.id, paragraph.version]));
}

/** What is actually shown: the undeleted paragraphs, in document order. */
export function visible(paragraphs: readonly Paragraph[]): Paragraph[] {
  return paragraphs.filter((paragraph) => !paragraph.deleted);
}

/** Paragraphs working on one criterion, for the checklist's "show me" action. */
export function forCriterion(paragraphs: readonly Paragraph[], key: string): Paragraph[] {
  return visible(paragraphs).filter((paragraph) => paragraph.criterion === key);
}

/**
 * The word count that matters.
 *
 * Both the EE (4,000) and every IA have a hard limit, and going over is one of
 * the few ways to lose marks that has nothing to do with the work. Counted
 * across visible paragraphs only — a deleted paragraph is not in the essay.
 */
export function wordCount(paragraphs: readonly Paragraph[]): number {
  return visible(paragraphs).reduce((sum, paragraph) => {
    const words = paragraph.text.trim().split(/\s+/).filter(Boolean);
    return sum + words.length;
  }, 0);
}

/** Known limits, so the counter can say how much room is left. */
export const WORD_LIMITS: Record<string, number> = {
  ee: 4_000,
  "maths-ia": 2_400,
  "sciences-ia": 3_000,
};

/**
 * How the word count should read to a student.
 *
 * Warns at 90% rather than only at the limit: a student who finds out they are
 * over at 4,100 words has to cut, and cutting after the fact is how a good
 * argument becomes a choppy one.
 */
export function wordCountNote(setId: string, count: number): { text: string; over: boolean } {
  const limit = WORD_LIMITS[setId];
  if (!limit) return { text: `${count.toLocaleString()} words`, over: false };

  if (count > limit) {
    return {
      text: `${count.toLocaleString()} of ${limit.toLocaleString()} words — ${(count - limit).toLocaleString()} over the limit.`,
      over: true,
    };
  }

  const left = limit - count;
  if (count >= limit * 0.9) {
    return {
      text: `${count.toLocaleString()} of ${limit.toLocaleString()} words — ${left.toLocaleString()} left.`,
      over: false,
    };
  }

  return { text: `${count.toLocaleString()} of ${limit.toLocaleString()} words`, over: false };
}

/* -------------------------------------------------------------------------- */
/* 4 — the stored document and its history                                    */
/* -------------------------------------------------------------------------- */

/**
 * The document as it is kept in `IaEeDocument.body`: plain text, paragraphs
 * separated by a blank line.
 *
 * Plain on purpose. The same row is edited between lessons from the tutor's
 * roster and the student's classes, in an ordinary text box, and a JSON body
 * would show up there as JSON. Criterion tags, the checklist and the set live
 * on in the room's `iaee.save` events; `paragraphsFromText` reattaches tags to
 * any paragraph whose text did not change.
 */
export function documentText(paragraphs: readonly Paragraph[]): string {
  return visible(paragraphs)
    .map((paragraph) => paragraph.text.trim())
    .filter(Boolean)
    .join("\n\n");
}

/** Small and stable: the same text gives the same id in every browser. */
function textHash(text: string): string {
  let hash = 5381;
  for (let at = 0; at < text.length; at++) hash = ((hash << 5) + hash + text.charCodeAt(at)) | 0;
  return (hash >>> 0).toString(36);
}

/**
 * Plain text back into paragraphs.
 *
 * A paragraph whose text is unchanged keeps its id, version and criterion
 * from `previous`; a new one gets an id derived from its position and text,
 * so two browsers loading the same body build the SAME paragraphs and their
 * merge does not double the document.
 */
export function paragraphsFromText(body: string, previous: readonly Paragraph[]): Paragraph[] {
  const pool = visible(previous);
  const used = new Set<string>();
  const chunks = body
    .split(/\n\s*\n/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .slice(0, MAX_PARAGRAPHS);

  return chunks.map((raw, index) => {
    const text = raw.slice(0, MAX_PARAGRAPH_LENGTH);
    const same = pool.find((paragraph) => !used.has(paragraph.id) && paragraph.text.trim() === text);
    if (same) {
      used.add(same.id);
      return { ...same, deleted: false };
    }
    const hash = textHash(text);
    return {
      id: `txt-${index}-${hash}`,
      version: 1,
      versionNonce: parseInt(hash, 36) % 2 ** 31,
      text,
      criterion: null,
    };
  });
}

/**
 * Replace the live document with a restored draft, as edits the peer will
 * accept.
 *
 * Every paragraph not in the draft is soft-deleted, every one in it is bumped
 * past its local version — a merge only ever lets a higher version win, so a
 * restore that did not bump would be ignored by the other browser.
 */
export function restoreOnto(
  local: readonly Paragraph[],
  restored: readonly Paragraph[],
  nonce: () => number,
): Paragraph[] {
  const mine = new Map(local.map((paragraph) => [paragraph.id, paragraph]));
  const keep = new Set(restored.map((paragraph) => paragraph.id));

  const next: Paragraph[] = restored.map((paragraph) => {
    const existing = mine.get(paragraph.id);
    if (!existing) return { ...paragraph, deleted: false };
    return {
      ...paragraph,
      version: Math.max(existing.version, paragraph.version) + 1,
      versionNonce: nonce(),
      deleted: false,
    };
  });

  for (const paragraph of local) {
    if (keep.has(paragraph.id) || paragraph.deleted) continue;
    next.push({ ...paragraph, deleted: true, version: paragraph.version + 1, versionNonce: nonce() });
  }
  return next;
}

/**
 * How often the history gets a new entry while one person keeps typing.
 *
 * Saves arrive every twenty seconds; a revision per save would bury the
 * history in near-identical rows. One person's run of edits inside this window
 * updates their newest revision instead; a different author, or a pause
 * longer than this, starts a new one.
 */
export const REVISION_EVERY_MS = 10 * 60_000;

export function revisionPlan(
  last: { createdAt: Date; authorUserId: string | null } | null,
  authorUserId: string,
  now: Date,
): "create" | "update" {
  if (!last || last.authorUserId !== authorUserId) return "create";
  return now.getTime() - last.createdAt.getTime() < REVISION_EVERY_MS ? "update" : "create";
}
