/**
 * The recap, assembled.
 *
 * §5.7.9 of `adminplan.md` settled this and the wording matters: *"Auto recap
 * is **assembled, not generated**: the lesson note's topics, the board
 * snapshots, the homework set, the pinned doubts and the attendance, in a
 * fixed template. Free, instant, explainable, and it cannot hallucinate what
 * was taught in a class a parent paid for."*
 *
 * ## There is no language model here and there must not be one
 *
 * Every line this module emits is either a heading from the fixed template
 * below or a value handed to it in `RecapInput`. Nothing is paraphrased,
 * nothing is summarised, nothing is inferred. That is the whole property: a
 * parent reading this is reading rows that exist, so the recap can never
 * describe a lesson that did not happen — and `recap.test.ts` asserts exactly
 * that by whitelisting the template strings and proving every other line
 * traces to an input.
 *
 * A section with no rows says so plainly ("No homework was set") rather than
 * reaching for filler. Filler is the failure mode a model would have; the
 * deterministic version only fails by being blunt, which is recoverable,
 * because the tutor edits this before it goes anywhere.
 *
 * ## There is no `privateNote` on `RecapInput`
 *
 * Deliberately, and for the same reason `ReportSession` in `t3-rules.ts` has
 * none: `LessonNote` keeps the private half in its own column so a
 * family-facing body can be **built from named fields** rather than
 * **filtered of a spread**. A field declared here, even unused, is the first
 * half of the leak. The recap is the one payload in the room that a parent
 * reads, so the field does not exist on the way in.
 *
 * Pure: no Prisma, no React, no clock. Dates arrive pre-formatted, because a
 * zone belongs to the reader and this module has no way to know whose zone it
 * is rendering for.
 */

import { ATTENDANCE_LABELS, type AttendanceStatus } from "@/lib/sessions/attendance";

import type { AttendanceProposal, PresenceRecord } from "./attendance";

/* -------------------------------------------------------------------------- */
/* 1 — the fixed template                                                     */
/* -------------------------------------------------------------------------- */

export type RecapSectionKey = "topics" | "board" | "homework" | "doubts" | "attendance";

/**
 * The five sections, in this order, always.
 *
 * Fixed so a parent who reads a recap every week reads the same shape every
 * week, and so the traceability test has a closed set of strings to whitelist.
 * A section is never dropped for being empty — "No homework was set" is
 * information, and a missing heading reads as an oversight.
 */
export const RECAP_SECTION_ORDER: readonly RecapSectionKey[] = [
  "topics",
  "board",
  "homework",
  "doubts",
  "attendance",
];

export const RECAP_HEADINGS: Record<RecapSectionKey, string> = {
  topics: "What we covered",
  board: "On the board",
  homework: "Homework",
  doubts: "Questions pinned in class",
  attendance: "Attendance",
};

/**
 * What a section says when it has no rows.
 *
 * Plain, past tense, and never apologetic: "No homework was set" is a fact
 * about the lesson. The alternative — inventing a sentence about consolidation
 * or revision — is the exact thing §5.7.9 refused.
 */
export const RECAP_EMPTY: Record<RecapSectionKey, string> = {
  topics: "No topics were written down for this class.",
  board: "No board pages were saved with this class.",
  homework: "No homework was set.",
  doubts: "No questions were pinned in class.",
  attendance: "Attendance has not been marked yet.",
};

/** The only phrase the attendance section adds to a name it was given. */
export const RECAP_NOT_MARKED = "not marked yet";

export type RecapSection = {
  key: RecapSectionKey;
  heading: string;
  /** One line per input row, or exactly one `RECAP_EMPTY` sentence. */
  lines: string[];
  /** True when there was no row for this section. */
  empty: boolean;
};

export type Recap = {
  headline: string;
  sections: RecapSection[];
  /** The whole thing as text. This is what the tutor edits and what is sent. */
  body: string;
};

/* -------------------------------------------------------------------------- */
/* 2 — the inputs, each one a row that exists                                 */
/* -------------------------------------------------------------------------- */

/** One board page, as the room recorded it. */
export type RecapBoardPage = {
  /** The page's own label — "Page 2", or whatever the tutor titled it. */
  label: string;
  /** The IB syllabus point this page was tagged to, if it was tagged. */
  syllabusPoint?: string | null;
};

/** One confirmed mark. Proposals never reach the recap — only confirmed rows. */
export type RecapAttendee = {
  name: string;
  status: AttendanceStatus | null;
};

export type RecapInput = {
  studentName: string;
  subject: string;
  /** Pre-formatted in the reader's zone by the caller. */
  date: string;
  topicsCovered: string | null;
  homework: string | null;
  /** `YYYY-MM-DD`, or whatever the caller formatted. Shown, never computed. */
  homeworkDue: string | null;
  boardPages: readonly RecapBoardPage[];
  doubts: readonly { text: string }[];
  attendance: readonly RecapAttendee[];
};

function lines(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function section(key: RecapSectionKey, rows: string[]): RecapSection {
  const empty = rows.length === 0;
  return {
    key,
    heading: RECAP_HEADINGS[key],
    lines: empty ? [RECAP_EMPTY[key]] : rows,
    empty,
  };
}

/* -------------------------------------------------------------------------- */
/* 3 — the assembly                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The lesson, written up from the rows that exist.
 *
 * Reads only the named fields above. Nothing is spread, no property this
 * module has not declared is touched, and every emitted line is either a
 * constant from section 1 or a value from `input`.
 */
export function buildRecap(input: RecapInput): Recap {
  const headline = `${input.studentName} — ${input.subject}, ${input.date}`;

  const homework = lines(input.homework);
  // The due date is appended as its own line rather than folded into the
  // homework sentence: a date on its own line is a date a student does not
  // skim past, and it keeps the homework text exactly as the tutor typed it.
  if (homework.length > 0 && input.homeworkDue) homework.push(`Due: ${input.homeworkDue}`);

  const sections: RecapSection[] = [
    section("topics", lines(input.topicsCovered)),
    section(
      "board",
      input.boardPages.map((page) =>
        page.syllabusPoint ? `${page.label} — ${page.syllabusPoint}` : page.label,
      ),
    ),
    section("homework", homework),
    section(
      "doubts",
      input.doubts.map((doubt) => doubt.text.trim()).filter((text) => text.length > 0),
    ),
    section(
      "attendance",
      input.attendance.map(
        (person) =>
          `${person.name}: ${person.status ? ATTENDANCE_LABELS[person.status] : RECAP_NOT_MARKED}`,
      ),
    ),
  ];

  const body = [
    headline,
    ...sections.flatMap((part) => ["", part.heading, ...part.lines.map((line) => `- ${line}`)]),
  ].join("\n");

  return { headline, sections, body };
}

/* -------------------------------------------------------------------------- */
/* 4 — the evidence a tutor confirms attendance against                       */
/* -------------------------------------------------------------------------- */

/**
 * What the room saw, in the shape the confirm control renders.
 *
 * `attendance.ts` already decides what the room *suggests*; this turns that
 * suggestion into the four facts teacherplan §T6 says must sit next to the
 * pre-filled mark — joined at, left at, minutes present, reconnections — so
 * the tutor is confirming a fact rather than accepting a guess.
 *
 * Structured rather than pre-formatted on purpose: a time has to be rendered
 * in the viewer's own zone, and this module has no zone.
 */
export type AttendanceEvidence = {
  joinedAt: Date | null;
  leftAt: Date | null;
  /** Total minutes connected, summed across reconnects where that was measured. */
  presentMinutes: number;
  /** How much of the scheduled class that was, 0-100. */
  coveragePercent: number;
  /**
   * How many times the line dropped and came back.
   *
   * Four reconnects is ONE attendance. The count is shown because it is the
   * difference between a lesson with a hiccup and a connection that never
   * held — and never because it counts against anybody.
   */
  rejoins: number;
  /** `attendance.ts`'s own sentences, shown verbatim under the mark. */
  reasons: string[];
  /**
   * The mark to pre-select, or null when the room cannot honestly propose one.
   *
   * Null for an uncertain timeline, and null for "partial" — which has no
   * equivalent among the four marks the ledger understands, so pre-filling it
   * would mean picking between "late" and "absent" on the tutor's behalf. That
   * choice moves money; it is not ours to make.
   */
  prefill: AttendanceStatus | null;
};

function presentMinutesOf(record: PresenceRecord, now: Date): number {
  if (!record.joinedAt) return 0;
  if (record.connectedSeconds != null && Number.isFinite(record.connectedSeconds)) {
    return Math.max(0, Math.round(record.connectedSeconds / 60));
  }
  const end = record.leftAt ?? now;
  return Math.max(0, Math.round((end.getTime() - record.joinedAt.getTime()) / 60_000));
}

function prefillOf(proposal: AttendanceProposal): AttendanceStatus | null {
  if (proposal.uncertain) return null;
  switch (proposal.status) {
    case "present":
      return "present";
    case "late":
      return "late";
    case "absent":
      return "absent";
    // "partial" deliberately falls through to null — see `prefill` above.
    default:
      return null;
  }
}

export function attendanceEvidence(
  record: PresenceRecord,
  proposal: AttendanceProposal,
  now: Date,
): AttendanceEvidence {
  return {
    joinedAt: record.joinedAt ?? null,
    leftAt: record.leftAt ?? null,
    presentMinutes: presentMinutesOf(record, now),
    coveragePercent: proposal.coveragePercent,
    rejoins: proposal.rejoins,
    reasons: proposal.evidence,
    prefill: prefillOf(proposal),
  };
}
