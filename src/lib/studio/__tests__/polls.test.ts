import { describe, expect, it } from "vitest";

import {
  MAX_OPTIONS,
  MAX_QUESTION_LENGTH,
  POLL_OPTIONS,
  castVote,
  closePoll,
  encodePollMessage,
  mayFire,
  newPoll,
  parsePollMessage,
  revealPoll,
  studentView,
  tally,
  voteCount,
} from "../polls";

/**
 * Polls, and the two things a student must never receive.
 *
 * §7 T6 asks the tutor to *"decide whether the class sees it"*. In a class of
 * two, showing that one answer was wrong names the student who gave it — so
 * the distribution is private until the tutor chooses, and that is a rule with
 * a test rather than a convention with a comment.
 */

const tutor = { role: "tutor", canPublish: true };

function quiz() {
  return newPoll({ id: "p1", shape: "abcd", question: "Which is a scalar?", owner: "t1", answer: 2 });
}

describe("a poll fires in two keystrokes", () => {
  it("a shape implies its options, so nobody types a radio list mid-lesson", () => {
    expect(POLL_OPTIONS.truefalse).toEqual(["True", "False"]);
    expect(POLL_OPTIONS.abcd).toHaveLength(4);
    expect(POLL_OPTIONS.confidence).toHaveLength(5);
  });

  it("trims a question and caps it, so a wall of text cannot be pushed to a screen", () => {
    const poll = newPoll({
      id: "p1",
      shape: "truefalse",
      question: `  ${"x".repeat(MAX_QUESTION_LENGTH + 80)}  `,
      owner: "t1",
    });
    expect(poll.question).toHaveLength(MAX_QUESTION_LENGTH);
  });

  it("drops a correct answer that is not one of the shape's options", () => {
    expect(newPoll({ id: "p1", shape: "truefalse", question: "Q", owner: "t1", answer: 3 }).answer)
      .toBeNull();
    expect(newPoll({ id: "p1", shape: "truefalse", question: "Q", owner: "t1", answer: 1 }).answer)
      .toBe(1);
  });

  it("opens open, unrevealed and empty", () => {
    const poll = quiz();
    expect(poll.open).toBe(true);
    expect(poll.revealed).toBe(false);
    expect(voteCount(poll)).toBe(0);
  });
});

describe("one vote per participant", () => {
  it("a second vote replaces the first rather than adding to the count", () => {
    let poll = quiz();
    poll = castVote(poll, "s1", 0);
    poll = castVote(poll, "s1", 3);
    expect(voteCount(poll)).toBe(1);
    expect(tally(poll)).toEqual([0, 0, 0, 1]);
  });

  it("counts each voter once across several students", () => {
    let poll = quiz();
    poll = castVote(poll, "s1", 2);
    poll = castVote(poll, "s2", 2);
    poll = castVote(poll, "s3", 0);
    expect(tally(poll)).toEqual([1, 0, 2, 0]);
    expect(voteCount(poll)).toBe(3);
  });

  it("ignores a choice outside the shape's options instead of throwing", () => {
    const poll = quiz();
    expect(castVote(poll, "s1", 9)).toBe(poll);
    expect(castVote(poll, "s1", -1)).toBe(poll);
    expect(castVote(poll, "s1", 1.5)).toBe(poll);
  });

  it("refuses a vote once the poll is closed", () => {
    const closed = closePoll(castVote(quiz(), "s1", 0));
    expect(voteCount(castVote(closed, "s2", 1))).toBe(1);
  });
});

describe("closing is not revealing", () => {
  it("a closed poll still hides the distribution from a student", () => {
    const closed = closePoll(castVote(quiz(), "s1", 0));
    expect(closed.revealed).toBe(false);
    expect(studentView(closed, "s1").counts).toBeNull();
  });

  it("revealing closes as well, and cannot be undone by revealing again", () => {
    const revealed = revealPoll(quiz());
    expect(revealed.open).toBe(false);
    expect(revealPoll(revealed)).toBe(revealed);
  });
});

describe("only the tutor fires a poll", () => {
  it("a student may not", () => {
    expect(mayFire({ role: "student", canPublish: true })).toBe(false);
  });

  it("an invisible observer may not, even as staff", () => {
    expect(mayFire({ role: "staff", canPublish: false })).toBe(false);
    expect(mayFire({ role: "tutor", canPublish: false })).toBe(false);
  });

  it("the tutor may", () => {
    expect(mayFire(tutor)).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* The projection — the test that must never be deleted                      */
/* -------------------------------------------------------------------------- */

describe("a student payload carries nobody else's answer and no distribution before reveal", () => {
  function voted() {
    let poll = quiz();
    poll = castVote(poll, "amelia", 0);
    poll = castVote(poll, "rohan", 2);
    poll = castVote(poll, "yuki", 2);
    return poll;
  }

  it("holds exactly the allow-listed keys, so a new field on Poll cannot leak", () => {
    // The point of asserting the key set rather than a few absences: the next
    // field added to `Poll` is the one worth hiding, and a delete-list
    // projection would ship it silently. This fails instead.
    expect(Object.keys(studentView(voted(), "amelia")).sort()).toEqual(
      ["answer", "counts", "id", "myChoice", "open", "options", "question", "shape", "total"].sort(),
    );
  });

  it("never names another voter, in the object or in its serialised form", () => {
    const view = studentView(voted(), "amelia");
    const wire = JSON.stringify(view);
    for (const other of ["rohan", "yuki"]) {
      expect(wire).not.toContain(other);
    }
    expect(view.myChoice).toBe(0);
  });

  it("hides the distribution and the total before reveal", () => {
    const view = studentView(voted(), "amelia");
    expect(view.counts).toBeNull();
    expect(view.total).toBeNull();
  });

  it("hides the exit quiz's correct answer before reveal", () => {
    const poll = voted();
    expect(poll.answer).toBe(2);
    expect(studentView(poll, "amelia").answer).toBeNull();
    expect(JSON.stringify(studentView(poll, "amelia"))).not.toContain('"answer":2');
  });

  it("shows a non-voter nothing of their own, and still no distribution", () => {
    const view = studentView(voted(), "stranger");
    expect(view.myChoice).toBeNull();
    expect(view.counts).toBeNull();
  });

  it("shows the distribution and the answer only after the tutor reveals", () => {
    const view = studentView(revealPoll(voted()), "amelia");
    expect(view.counts).toEqual([1, 0, 2, 0]);
    expect(view.answer).toBe(2);
    expect(view.total).toBe(3);
    // Still aggregate only: a revealed poll says how many, never who.
    expect(JSON.stringify(view)).not.toContain("rohan");
  });
});

/* -------------------------------------------------------------------------- */
/* The wire                                                                   */
/* -------------------------------------------------------------------------- */

describe("a malformed packet is dropped, never thrown", () => {
  it("rejects a non-object, an unknown kind and a missing id", () => {
    for (const raw of [null, 7, "poll", [], {}, { kind: "poll.nuke", id: "p1" }, { kind: "poll.close" }]) {
      expect(parsePollMessage(raw)).toBeNull();
    }
  });

  it("rejects an open with an unknown shape or an empty question", () => {
    expect(parsePollMessage({ kind: "poll.open", id: "p1", shape: "essay", question: "Q" })).toBeNull();
    expect(parsePollMessage({ kind: "poll.open", id: "p1", shape: "abcd", question: "   " })).toBeNull();
  });

  it("rejects a vote that is not a whole number inside the option range", () => {
    for (const choice of [-1, 1.5, MAX_OPTIONS, "2", null, Number.NaN]) {
      expect(parsePollMessage({ kind: "poll.vote", id: "p1", choice })).toBeNull();
    }
    expect(parsePollMessage({ kind: "poll.vote", id: "p1", choice: 3 })).toEqual({
      kind: "poll.vote",
      id: "p1",
      choice: 3,
    });
  });

  it("rejects a reveal whose counts are not a bounded list of whole numbers", () => {
    for (const counts of [[], [1, -1], [1, 2.5], ["1"], new Array(MAX_OPTIONS + 1).fill(0)]) {
      expect(parsePollMessage({ kind: "poll.reveal", id: "p1", counts, answer: null })).toBeNull();
    }
  });

  it("ignores anything the body claims about the sender", () => {
    const parsed = parsePollMessage({
      kind: "poll.open",
      id: "p1",
      shape: "truefalse",
      question: "Is it true?",
      // All of it discarded: the SFU's identity is the fact, the body is a claim.
      owner: "t1",
      identity: "t1",
      role: "tutor",
      answer: 1,
    });
    expect(parsed).toEqual({ kind: "poll.open", id: "p1", shape: "truefalse", question: "Is it true?" });
  });

  it("an open packet never carries the correct answer across the wire", () => {
    // A student reads every packet their browser receives. An answer broadcast
    // at open time is an answer published.
    const wire = encodePollMessage({
      kind: "poll.open",
      id: "p1",
      shape: "abcd",
      question: "Which is a scalar?",
    });
    expect(wire).not.toContain("answer");
    expect(parsePollMessage(JSON.parse(wire))).not.toHaveProperty("answer");
  });

  it("caps a long id rather than refusing it", () => {
    expect(parsePollMessage({ kind: "poll.close", id: "x".repeat(200) })?.id).toHaveLength(64);
  });
});
