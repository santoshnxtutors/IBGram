/**
 * Past-paper mode — and the one rule the whole file is shaped around.
 *
 * §T6: *"pull a real paper by subject, level, session and question straight
 * onto the board. **The markscheme is visible to the tutor and hidden from the
 * student until released.**"*
 *
 * A leaked markscheme devalues the question for every student at once, so the
 * design target is not "the current payload happens to have no markscheme".
 * That is true of every payload until somebody adds a spread. The target is
 * that there is **no object anywhere that holds a question and its markscheme
 * together**, so a spread has nothing to leak.
 *
 * Four independent things have to be true for a markscheme to reach a student,
 * and each one is enforced in a different place:
 *
 * 1. **No field for it.** `PaperQuestion` and `StudentQuestion` have no
 *    markscheme property. `Markscheme` is a separate type keyed by question
 *    id, and `PastPaperSource` fetches it through a separate method — no call
 *    in this module returns both.
 * 2. **An allow-list projection, never a delete.** `toStudentPayload` names
 *    every key it copies. The alternative — `const copy = { ...question };
 *    delete copy.markscheme` — is how this leaks: a nested copy survives the
 *    delete, and the next field somebody adds flows through silently.
 * 3. **Two frames, never a flag.** The wire carries `{ t: "open" }` with a
 *    question or `{ t: "release" }` with a markscheme, never one frame with
 *    both and never `released: boolean`. A flag means the bytes were already
 *    in the student's browser and only the UI was hiding them.
 * 4. **Separate server actions.** The markscheme is read by a tutor-only
 *    action; the broadcast carries the student payload. See
 *    `paper-actions.ts`.
 *
 * The catalogue itself (`paper-catalogue.ts`) is `server-only`, so the
 * markscheme text is not in any browser bundle either — a student's devtools
 * have nothing to find.
 */

/* -------------------------------------------------------------- the content */

export const SUBJECTS = ["physics", "chemistry", "maths-aa", "maths-ai"] as const;
export type Subject = (typeof SUBJECTS)[number];

/** What a tutor calls each one. The codes are for urls, not for people. */
export const SUBJECT_LABELS: Record<Subject, string> = {
  physics: "Physics",
  chemistry: "Chemistry",
  "maths-aa": "Maths AA",
  "maths-ai": "Maths AI",
};

export const LEVELS = ["HL", "SL"] as const;
export type Level = (typeof LEVELS)[number];

/**
 * A question, as the tutor's side of the room knows it.
 *
 * **There is deliberately no markscheme field.** Adding one would undo the
 * whole file: the picker holds a list of these in client state, and the day a
 * markscheme lives on this type is the day it is in the tutor's bundle and one
 * careless broadcast from the student's.
 */
export type PaperQuestion = {
  id: string;
  subject: Subject;
  level: Level;
  /**
   * Which set it belongs to.
   *
   * Ours, always — "IBGram Practice Set 1", never "May 2024". A session label
   * that names a real IB sitting claims to be that paper, and we do not hold
   * a licence to ship one. See the header of `paper-catalogue.ts`.
   */
  session: string;
  paper: string;
  questionNumber: string;
  marks: number;
  topic: string;
  text: string;
  /**
   * The tutor's prompt for teaching it — the usual wrong turn, the thing worth
   * saying out loud. Not an answer, but still not the student's: it gives away
   * where the question bites.
   *
   * `toStudentPayload` drops it, which is also what makes that projection
   * testable as something other than an identity function.
   */
  tutorHint?: string;
};

/** One award line of a markscheme: what earns the marks, and how many. */
export type MarkschemePoint = { marks: number; text: string };

/**
 * The answer, as a separate record.
 *
 * Keyed by question id rather than nested in the question, because nesting is
 * what makes a leak one spread away. Nothing in this module ever puts a
 * `Markscheme` and a `PaperQuestion` in the same object.
 */
export type Markscheme = {
  questionId: string;
  totalMarks: number;
  points: MarkschemePoint[];
  /** Examiner-style guidance: accepted alternatives, where marks are lost. */
  note?: string;
};

/**
 * Where questions come from.
 *
 * `paper-catalogue.ts` is the only implementation today and it is ours. The
 * interface exists because a licensed paper library is the obvious next step
 * and the licence is the blocker, not the code — when one is signed it plugs
 * in here and nothing else changes.
 *
 * The shape is the point: `questions()` and `question()` return questions,
 * `markscheme()` returns a markscheme, and **no method returns both**. A
 * source that handed back `{ question, markscheme }` would put the two in one
 * object at the boundary and every guard downstream would be decoration.
 */
export interface PastPaperSource {
  readonly id: string;
  readonly label: string;
  questions(): Promise<PaperQuestion[]>;
  question(id: string): Promise<PaperQuestion | null>;
  markscheme(questionId: string): Promise<Markscheme | null>;
}

/* ----------------------------------------------------------- the projection */

/**
 * What a student may see. Every field named, nothing inherited.
 *
 * Distinct from `PaperQuestion` on purpose: the two types differ by
 * `tutorHint`, so the projection below is real code with a real effect, and a
 * test can prove it drops something rather than proving nothing.
 */
export type StudentQuestion = {
  id: string;
  subject: Subject;
  level: Level;
  session: string;
  paper: string;
  questionNumber: string;
  marks: number;
  topic: string;
  text: string;
};

/** The exact key set a student payload may have. Asserted by the leak test. */
export const STUDENT_QUESTION_KEYS = [
  "id",
  "subject",
  "level",
  "session",
  "paper",
  "questionNumber",
  "marks",
  "topic",
  "text",
] as const;

/**
 * Build the student's copy of a question.
 *
 * An allow-list: nine keys, written out, read one at a time. Not
 * `{ ...question }` and not a delete of the fields we do not want.
 *
 * The parameter is typed `PaperQuestion`, but TypeScript's structural typing
 * means a *variable* with extra properties satisfies it — which is exactly the
 * case this has to survive, because the object may have come from a database
 * row, a future source implementation, or a crafted data-channel frame. Naming
 * the keys means extra properties are not copied, whatever they are called.
 */
export function toStudentPayload(question: PaperQuestion): StudentQuestion {
  return {
    id: question.id,
    subject: question.subject,
    level: question.level,
    session: question.session,
    paper: question.paper,
    questionNumber: question.questionNumber,
    marks: question.marks,
    topic: question.topic,
    text: question.text,
  };
}

/* ----------------------------------------------------------------- the wire */

/**
 * Everything that crosses the `"paper"` data-channel topic.
 *
 * Three frames, and the discriminant is load-bearing. An `open` frame has a
 * question and no markscheme; a `release` frame has a markscheme and no
 * question. There is no frame with both, and there is no `released` flag on a
 * question — "released" is an event that happens at a moment, not a property
 * of bytes that were already sent.
 */
export type PaperFrame =
  | { t: "open"; question: StudentQuestion }
  | { t: "release"; markscheme: Markscheme }
  | { t: "close" };

/** Ceilings, because every one of these arrives from another browser. */
export const MAX_QUESTION_TEXT = 4_000;
export const MAX_MARKSCHEME_POINTS = 24;
export const MAX_POINT_TEXT = 1_000;
export const MAX_QUERY_LENGTH = 120;

export function openFrame(question: PaperQuestion): PaperFrame {
  return { t: "open", question: toStudentPayload(question) };
}

export function releaseFrame(markscheme: Markscheme): PaperFrame {
  return { t: "release", markscheme };
}

export function encodeFrame(frame: PaperFrame): string {
  return JSON.stringify(frame);
}

/* ----------------------------------------------------------------- reading */

function str(value: unknown, limit: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > limit) return null;
  return text;
}

function marks(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (!Number.isInteger(value) || value < 0 || value > 60) return null;
  return value;
}

/**
 * Read a student question off the wire, field by field.
 *
 * The same allow-list as `toStudentPayload`, applied to untrusted input: a
 * crafted `open` frame carrying `question.markscheme` produces a question with
 * no such key, because no code here copies a key it did not name. A receiver
 * that did `setQuestion(frame.question)` would paint whatever was sent.
 */
export function readStudentQuestion(raw: unknown): StudentQuestion | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;

  const id = str(source.id, 128);
  const session = str(source.session, 120);
  const paper = str(source.paper, 60);
  const questionNumber = str(source.questionNumber, 20);
  const topic = str(source.topic, 160);
  const text = str(source.text, MAX_QUESTION_TEXT);
  const total = marks(source.marks);

  const subject = SUBJECTS.find((candidate) => candidate === source.subject);
  const level = LEVELS.find((candidate) => candidate === source.level);

  if (!id || !session || !paper || !questionNumber || !topic || !text) return null;
  if (total === null || !subject || !level) return null;

  return { id, subject, level, session, paper, questionNumber, marks: total, topic, text };
}

/** Read a markscheme off the wire. Same rules, same ceilings. */
export function readMarkscheme(raw: unknown): Markscheme | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;

  const questionId = str(source.questionId, 128);
  const totalMarks = marks(source.totalMarks);
  if (!questionId || totalMarks === null) return null;
  if (!Array.isArray(source.points) || source.points.length > MAX_MARKSCHEME_POINTS) return null;

  const points: MarkschemePoint[] = [];
  for (const entry of source.points) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const point = entry as Record<string, unknown>;
    const earned = marks(point.marks);
    const text = str(point.text, MAX_POINT_TEXT);
    if (earned === null || !text) return null;
    points.push({ marks: earned, text });
  }
  if (points.length === 0) return null;

  const note = str(source.note, MAX_POINT_TEXT);
  return note ? { questionId, totalMarks, points, note } : { questionId, totalMarks, points };
}

/**
 * Parse one data-channel frame.
 *
 * Returns `null` for anything it does not recognise and never throws: one bad
 * packet must not take past-paper mode down for the rest of the lesson. The
 * sender's identity is never read from here — it comes from the LiveKit
 * participant argument at the call site.
 */
export function parseFrame(raw: unknown): PaperFrame | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const frame = raw as Record<string, unknown>;

  if (frame.t === "close") return { t: "close" };

  if (frame.t === "open") {
    const question = readStudentQuestion(frame.question);
    return question ? { t: "open", question } : null;
  }

  if (frame.t === "release") {
    const markscheme = readMarkscheme(frame.markscheme);
    return markscheme ? { t: "release", markscheme } : null;
  }

  return null;
}

/* ------------------------------------------------------------ what is shown */

/**
 * What past-paper mode looks like to whoever is holding it.
 *
 * Two independent slots. The student's `markscheme` is null until a `release`
 * frame arrives, and it is null because nothing has been received — not
 * because a flag is false.
 */
export type PaperView = {
  question: StudentQuestion | null;
  markscheme: Markscheme | null;
};

export const EMPTY_VIEW: PaperView = { question: null, markscheme: null };

/**
 * Fold one frame into the view.
 *
 * The three rules, each of which is a way this goes wrong in a lesson:
 *
 * - **`open` clears the markscheme.** Pulling up question 4 must not leave
 *   question 3's answers on the screen. This is the rule that makes "released"
 *   per-question rather than a mode the room is stuck in. The SAME question
 *   again is the tutor's screen coming back from a drop or a reload, and takes
 *   nothing away: a released markscheme cannot be unsent.
 * - **A `release` is dropped unless it names the open question.** A late or
 *   replayed frame cannot paint answers for a question nobody is looking at,
 *   and a markscheme arriving before any question is ignored outright.
 * - **`close` clears both**, so leaving past-paper mode leaves nothing behind.
 */
export function applyFrame(view: PaperView, frame: PaperFrame): PaperView {
  switch (frame.t) {
    case "open":
      return {
        question: frame.question,
        markscheme: view.question?.id === frame.question.id ? view.markscheme : null,
      };
    case "release":
      if (!view.question || view.question.id !== frame.markscheme.questionId) return view;
      return { question: view.question, markscheme: frame.markscheme };
    case "close":
      return EMPTY_VIEW;
  }
}

/* ------------------------------------------------------------------ picking */

export type PaperFilter = {
  subject?: Subject | null;
  level?: Level | null;
  session?: string | null;
  questionNumber?: string | null;
  query?: string | null;
};

/** The fields the picker searches. Satisfied by a question with or without hints. */
type Searchable = {
  subject: Subject;
  level: Level;
  session: string;
  paper: string;
  questionNumber: string;
  topic: string;
  text: string;
};

/** `Q4`, `q4`, ` 4 ` are the same question to a tutor typing fast. */
function normaliseNumber(value: string): string {
  return value.trim().toLowerCase().replace(/^q\s*/, "");
}

/**
 * Narrow the catalogue.
 *
 * Every clause is AND, which is what the four dropdowns above the list look
 * like they do. The free-text box is OR across the fields a tutor would type
 * into it — "projectile", "induction", "Set 2" — because a tutor who has to
 * remember which box a word belongs in uses the box twice.
 *
 * The §T6 design standard is why this is local and not a round trip: *"a
 * control that costs two seconds a click costs a tutor an hour a month."* The
 * list is a few hundred questions, fetched once, filtered on every keystroke.
 */
export function searchQuestions<T extends Searchable>(
  questions: readonly T[],
  filter: PaperFilter,
): T[] {
  const query = (filter.query ?? "").trim().slice(0, MAX_QUERY_LENGTH).toLowerCase();
  const session = (filter.session ?? "").trim().toLowerCase();
  const number = filter.questionNumber ? normaliseNumber(filter.questionNumber) : "";

  return questions.filter((question) => {
    if (filter.subject && question.subject !== filter.subject) return false;
    if (filter.level && question.level !== filter.level) return false;
    if (session && question.session.toLowerCase() !== session) return false;
    if (number && normaliseNumber(question.questionNumber) !== number) return false;
    if (!query) return true;

    return [
      question.topic,
      question.text,
      question.session,
      question.paper,
      question.questionNumber,
      SUBJECT_LABELS[question.subject],
    ].some((field) => field.toLowerCase().includes(query));
  });
}

/** The distinct session labels in a list, in the order a tutor would read them. */
export function sessionsOf(questions: readonly { session: string }[]): string[] {
  return [...new Set(questions.map((question) => question.session))].sort();
}
