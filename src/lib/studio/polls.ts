/**
 * Polls and exit quizzes — the shapes, the tally, and what a student may see.
 *
 * §7 T6: *"fire one in two keystrokes, see the distribution instantly, decide
 * whether the class sees it."* Each clause is a design constraint here:
 *
 *   - **Two keystrokes** means a small set of ready shapes rather than a form.
 *     Pick a shape, type the question, Enter. The options are implicit, so
 *     nobody builds a radio-button list mid-lesson.
 *   - **Instantly** means the distribution is folded as votes arrive over the
 *     data channel, not read back from the database.
 *   - **Decide whether the class sees it** is the part that matters most, and
 *     it is a privacy rule, not a preference. In a class of two, revealing
 *     that one student got it wrong names that student. So the distribution
 *     belongs to the tutor until they choose to show it.
 *
 * ## The two leaks this file exists to prevent
 *
 * 1. **The distribution before reveal.** `studentView` is built by naming
 *    every key it emits. It is never a spread of the poll with fields
 *    deleted — a delete-list silently leaks the next field somebody adds to
 *    `Poll`, and the field somebody adds is the one worth hiding.
 * 2. **The correct answer of an exit quiz.** `poll.open` deliberately carries
 *    no answer across the wire. A student with devtools open reads every
 *    packet their browser receives, so an answer broadcast at open time is an
 *    answer published. It travels only in `poll.reveal`, after the tutor has
 *    decided to show it.
 *
 * There is a third, subtler one: every packet on a LiveKit topic reaches every
 * participant by default, so a broadcast vote would let any student tally the
 * room. Votes are therefore **addressed to the poll's owner alone**
 * (`destinationIdentities`) — see `Polls.tsx`. This module keeps that rule
 * honest by never exposing per-identity votes through `studentView`.
 *
 * Pure on purpose: no React, no Prisma, no LiveKit. The rules about hostile
 * input and about who may see what are the part worth testing on their own.
 */

/** This feature's data-channel topic. One topic per feature, as `Board.tsx` does. */
export const POLL_TOPIC = "poll";

/**
 * The ready shapes.
 *
 * Three, and no "custom options" — a custom shape is a form, and a form is the
 * thing a tutor does not have time for while a class watches them type. These
 * three cover what a lesson actually asks: a check (True/False), a question
 * off a paper (A–D), and "did that land" (1–5).
 */
export const POLL_SHAPES = ["truefalse", "abcd", "confidence"] as const;
export type PollShape = (typeof POLL_SHAPES)[number];

export const POLL_OPTIONS: Readonly<Record<PollShape, readonly string[]>> = {
  truefalse: ["True", "False"],
  abcd: ["A", "B", "C", "D"],
  confidence: ["1 — lost", "2", "3", "4", "5 — could teach it"],
};

/** What the tutor presses. The key beside each is the one keystroke. */
export const POLL_SHAPE_LABELS: Readonly<Record<PollShape, { label: string; key: string }>> = {
  truefalse: { label: "True / False", key: "t" },
  abcd: { label: "A B C D", key: "a" },
  confidence: { label: "Confidence 1–5", key: "c" },
};

/** The most options any shape has, which is the ceiling every vote is checked against. */
export const MAX_OPTIONS = 5;

/**
 * A question is one line, asked out loud as well as typed.
 *
 * Short enough that it cannot be used to push a wall of text onto a student's
 * screen, long enough for a real exam question stem.
 */
export const MAX_QUESTION_LENGTH = 200;

/** The `StudioEvent.kind` values this feature writes. Allow-listed server-side. */
export const POLL_EVENT_KINDS = ["poll.open", "poll.vote", "poll.close", "poll.reveal"] as const;

export type Poll = {
  id: string;
  shape: PollShape;
  question: string;
  /**
   * Whoever fired it, as LiveKit reported the sender — never as the payload
   * claimed. Only the owner may close or reveal their own poll, which is what
   * stops a second participant hijacking a live question.
   */
  owner: string;
  /**
   * The correct option, for an exit quiz. `null` for an opinion poll.
   *
   * Held only by the tutor's own client until reveal. Never put on the wire at
   * open time — see the header.
   */
  answer: number | null;
  open: boolean;
  revealed: boolean;
  /**
   * Who chose what.
   *
   * A Map keyed by identity, so **a second vote replaces the first** rather
   * than adding to the count. An array of votes would let a student press a
   * button four times and move the distribution, which makes the one number
   * the tutor is reading a lie.
   */
  votes: ReadonlyMap<string, number>;
};

export function optionsOf(shape: PollShape): readonly string[] {
  return POLL_OPTIONS[shape];
}

function isShape(value: unknown): value is PollShape {
  return typeof value === "string" && (POLL_SHAPES as readonly string[]).includes(value);
}

/** A valid option index for this shape: a whole number inside the option list. */
export function isChoice(shape: PollShape, choice: unknown): choice is number {
  return (
    typeof choice === "number" &&
    Number.isInteger(choice) &&
    choice >= 0 &&
    choice < POLL_OPTIONS[shape].length
  );
}

export function newPoll(input: {
  id: string;
  shape: PollShape;
  question: string;
  owner: string;
  answer?: number | null;
}): Poll {
  const answer =
    input.answer !== undefined && input.answer !== null && isChoice(input.shape, input.answer)
      ? input.answer
      : null;

  return {
    id: input.id.slice(0, 64),
    shape: input.shape,
    question: input.question.trim().slice(0, MAX_QUESTION_LENGTH),
    owner: input.owner,
    answer,
    open: true,
    revealed: false,
    votes: new Map(),
  };
}

/**
 * Record one person's choice.
 *
 * Returns the poll unchanged — never throws — for a closed poll or an
 * out-of-range choice. Both arrive from another browser, and a packet that
 * does not make sense is dropped rather than allowed to take the feature down
 * for the rest of the lesson.
 */
export function castVote(poll: Poll, voter: string, choice: number): Poll {
  if (!poll.open) return poll;
  if (!voter) return poll;
  if (!isChoice(poll.shape, choice)) return poll;
  const votes = new Map(poll.votes);
  votes.set(voter, choice);
  return { ...poll, votes };
}

/** How many chose each option, in option order. */
export function tally(poll: Poll): number[] {
  const counts = new Array<number>(POLL_OPTIONS[poll.shape].length).fill(0);
  for (const choice of poll.votes.values()) {
    if (choice >= 0 && choice < counts.length) counts[choice] += 1;
  }
  return counts;
}

export function voteCount(poll: Poll): number {
  return poll.votes.size;
}

/** Closing stops new votes. It does NOT show anybody the distribution. */
export function closePoll(poll: Poll): Poll {
  return poll.open ? { ...poll, open: false } : poll;
}

/**
 * Show the class.
 *
 * Deliberately separate from closing: §7 T6 asks the tutor to *"decide whether
 * the class sees it"*, and a close that revealed would take the decision away
 * from them. Reveal is one-way, because un-showing something people have
 * already read is theatre.
 */
export function revealPoll(poll: Poll): Poll {
  return poll.revealed ? poll : { ...poll, open: false, revealed: true };
}

/**
 * Who may fire, close or reveal a poll.
 *
 * Only the tutor, and never an observer: an invisible ops observer has
 * `canPublish: false` from their token, and a poll is as much of an appearance
 * in the lesson as a chat line is.
 */
export function mayFire(sender: { role: string; canPublish: boolean }): boolean {
  return sender.canPublish && sender.role === "tutor";
}

/* -------------------------------------------------------------------------- */
/* What a student is allowed to see                                           */
/* -------------------------------------------------------------------------- */

export type StudentPollView = {
  id: string;
  shape: PollShape;
  question: string;
  options: readonly string[];
  open: boolean;
  /** This viewer's own choice, and nobody else's. Never a list of voters. */
  myChoice: number | null;
  /** Null until the tutor reveals. Not merely hidden — not present. */
  counts: readonly number[] | null;
  /** Null until the tutor reveals. */
  answer: number | null;
  /** Null until reveal: even the total says something about who abstained. */
  total: number | null;
};

/**
 * The only shape of a poll a student may receive.
 *
 * **Built by naming every key.** Not `{ ...poll }` with fields deleted, and
 * not a `delete` list: a deletion projection leaks whatever field is added to
 * `Poll` next, and this is a payload where the fields worth adding — who voted
 * what, the markscheme-shaped correct answer — are exactly the fields that
 * must not travel. `polls.test.ts` asserts the key set, so adding a field to
 * `Poll` fails a test instead of shipping a leak.
 */
export function studentView(poll: Poll, viewer: string): StudentPollView {
  const own = poll.votes.get(viewer);
  return {
    id: poll.id,
    shape: poll.shape,
    question: poll.question,
    options: POLL_OPTIONS[poll.shape],
    open: poll.open,
    myChoice: typeof own === "number" ? own : null,
    counts: poll.revealed ? tally(poll) : null,
    answer: poll.revealed ? poll.answer : null,
    total: poll.revealed ? poll.votes.size : null,
  };
}

/* -------------------------------------------------------------------------- */
/* The wire                                                                   */
/* -------------------------------------------------------------------------- */

export type PollMessage =
  /** Fired by the tutor. Carries NO answer — see the header. */
  | { kind: "poll.open"; id: string; shape: PollShape; question: string }
  /** Addressed to the owner alone, never broadcast. */
  | { kind: "poll.vote"; id: string; choice: number }
  | { kind: "poll.close"; id: string }
  /** The one packet that may carry the distribution, and only after the decision. */
  | { kind: "poll.reveal"; id: string; counts: number[]; answer: number | null };

const WIRE_KINDS: readonly string[] = POLL_EVENT_KINDS;

/**
 * Validate and normalise an incoming packet.
 *
 * Returns null for anything malformed. Nothing about the **sender** is read
 * from the body even if present: the identity comes from LiveKit's own
 * participant record at the receiving end, because a field in the payload is a
 * claim and the SFU's identity is a fact. Without that rule one student
 * reveals another's answers by sending a packet that says they are the tutor.
 */
export function parsePollMessage(raw: unknown): PollMessage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const candidate = raw as Record<string, unknown>;

  const kind = candidate.kind;
  if (typeof kind !== "string" || !WIRE_KINDS.includes(kind)) return null;

  const id = typeof candidate.id === "string" ? candidate.id.trim().slice(0, 64) : "";
  if (!id) return null;

  if (kind === "poll.close") return { kind, id };

  if (kind === "poll.open") {
    if (!isShape(candidate.shape)) return null;
    const question =
      typeof candidate.question === "string"
        ? candidate.question.trim().slice(0, MAX_QUESTION_LENGTH)
        : "";
    if (!question) return null;
    return { kind, id, shape: candidate.shape, question };
  }

  if (kind === "poll.vote") {
    const choice = candidate.choice;
    // Checked against the widest shape here; `castVote` re-checks against the
    // poll's own option count, which is the number that actually matters.
    if (typeof choice !== "number" || !Number.isInteger(choice) || choice < 0 || choice >= MAX_OPTIONS) {
      return null;
    }
    return { kind, id, choice };
  }

  const counts = candidate.counts;
  if (!Array.isArray(counts) || counts.length === 0 || counts.length > MAX_OPTIONS) return null;
  if (!counts.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 10_000)) {
    return null;
  }
  const answer = candidate.answer;
  const parsedAnswer =
    typeof answer === "number" && Number.isInteger(answer) && answer >= 0 && answer < MAX_OPTIONS
      ? answer
      : null;
  return { kind: "poll.reveal", id, counts: counts as number[], answer: parsedAnswer };
}

export function encodePollMessage(message: PollMessage): string {
  return JSON.stringify(message);
}
