import { describe, expect, it } from "vitest";

import {
  MIN_PITCH_CHARS,
  type Proposal,
  type ProposalState,
  SLOT_RANGE,
  STATE_RANK,
  TERMINAL_STATES,
  applyTransition,
  canSendProposal,
  canTransition,
  draftProblem,
  isTerminal,
} from "../proposal-state";

/**
 * The plan names two claims: transitions are one-way, and a declined proposal
 * cannot be re-sent to the same request.
 *
 * Both are about the same thing — a family's answer surviving. "Declined" means
 * somebody read the pitch and said no; a transition that walks it back erases
 * that, and a re-send ignores it.
 */

const AT = new Date("2026-03-04T11:00:00.000Z");

const proposal = (overrides: Partial<Proposal> = {}): Proposal => ({
  id: "prop_1",
  requestId: "req_1",
  tutorId: "tut_1",
  state: "sent",
  declineReason: null,
  history: [{ state: "sent", at: new Date("2026-03-01T09:00:00Z") }],
  ...overrides,
});

const ALL_STATES: ProposalState[] = [
  "sent",
  "viewed",
  "replied",
  "booked",
  "declined",
  "withdrawn",
  "expired",
];

describe("transitions are one-way", () => {
  it("moves forward along the ladder", () => {
    expect(canTransition("sent", "viewed").ok).toBe(true);
    expect(canTransition("viewed", "replied").ok).toBe(true);
    expect(canTransition("replied", "booked").ok).toBe(true);
    // A family can book straight off a proposal they never "replied" to.
    expect(canTransition("sent", "booked").ok).toBe(true);
  });

  it("never moves backwards", () => {
    expect(canTransition("replied", "viewed").ok).toBe(false);
    expect(canTransition("viewed", "sent").ok).toBe(false);
    expect(canTransition("booked", "replied").ok).toBe(false);
  });

  it("never re-enters its own state", () => {
    for (const state of ALL_STATES) {
      expect(canTransition(state, state).ok).toBe(false);
    }
  });

  it("leaves every terminal state nowhere to go", () => {
    for (const from of TERMINAL_STATES) {
      for (const to of ALL_STATES) {
        const allowed = canTransition(from, to);
        expect(allowed.ok).toBe(false);
        if (!allowed.ok) expect(allowed.reason).toMatch(/cannot change|sent once/);
      }
    }
  });

  it("will not let a declined proposal become booked", () => {
    // The pair the whole ranking exists to make impossible: declined and booked
    // share a rank, so neither can reach the other without being listed.
    expect(canTransition("declined", "booked").ok).toBe(false);
    expect(canTransition("booked", "declined").ok).toBe(false);
    expect(STATE_RANK.declined).toBe(STATE_RANK.booked);
  });

  it("agrees with isTerminal on every state", () => {
    for (const state of ALL_STATES) {
      expect(isTerminal(state)).toBe((TERMINAL_STATES as readonly string[]).includes(state));
    }
  });
});

describe("applying a transition", () => {
  it("returns a new proposal and leaves the original untouched", () => {
    const before = proposal();
    const result = applyTransition(before, "viewed", { at: AT });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.state).toBe("viewed");
    expect(result.proposal.history).toHaveLength(2);
    expect(result.proposal.history.at(-1)).toEqual({ state: "viewed", at: AT });
    expect(before.state).toBe("sent");
    expect(before.history).toHaveLength(1);
  });

  it("refuses a backwards move with a sentence, not a throw", () => {
    const result = applyTransition(proposal({ state: "replied" }), "viewed", { at: AT });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("only moves forward");
  });

  it("will not decline without a reason", () => {
    const result = applyTransition(proposal({ state: "viewed" }), "declined", { at: AT });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("needs a reason");
  });

  it("will not accept whitespace as a reason", () => {
    expect(applyTransition(proposal(), "declined", { at: AT, reason: "   " }).ok).toBe(false);
  });

  it("keeps the decline reason, because the tutor learns from it", () => {
    const result = applyTransition(proposal({ state: "viewed" }), "declined", {
      at: AT,
      reason: "We went with someone who could come to the house on Saturdays.",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.declineReason).toBe(
      "We went with someone who could come to the house on Saturdays.",
    );
  });

  it("attaches no decline reason to a proposal that was not declined", () => {
    const result = applyTransition(proposal({ state: "replied" }), "booked", {
      at: AT,
      reason: "ignored",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.proposal.declineReason).toBeNull();
  });
});

describe("a declined proposal cannot be re-sent to the same request", () => {
  const declined = proposal({ state: "declined", declineReason: "Too expensive." });

  it("refuses the same tutor a second proposal for that request", () => {
    const allowed = canSendProposal({ tutorId: "tut_1", requestId: "req_1", existing: [declined] });

    expect(allowed.ok).toBe(false);
    if (allowed.ok) return;
    expect(allowed.reason).toContain("already declined");
  });

  it("still lets that tutor propose for a different request", () => {
    expect(
      canSendProposal({ tutorId: "tut_1", requestId: "req_2", existing: [declined] }).ok,
    ).toBe(true);
  });

  it("still lets a different tutor propose for the same request", () => {
    expect(
      canSendProposal({ tutorId: "tut_2", requestId: "req_1", existing: [declined] }).ok,
    ).toBe(true);
  });

  it("refuses a second live proposal for the same request", () => {
    const live = proposal({ state: "viewed" });
    const allowed = canSendProposal({ tutorId: "tut_1", requestId: "req_1", existing: [live] });

    expect(allowed.ok).toBe(false);
    if (allowed.ok) return;
    expect(allowed.reason).toContain("already have a proposal");
  });

  it("refuses another proposal once booked", () => {
    expect(
      canSendProposal({
        tutorId: "tut_1",
        requestId: "req_1",
        existing: [proposal({ state: "booked" })],
      }).ok,
    ).toBe(false);
  });

  it("allows a re-send after withdrawing or expiring, because nobody said no", () => {
    for (const state of ["withdrawn", "expired"] as const) {
      expect(
        canSendProposal({
          tutorId: "tut_1",
          requestId: "req_1",
          existing: [proposal({ state })],
        }).ok,
      ).toBe(true);
    }
  });

  it("allows the first proposal", () => {
    expect(canSendProposal({ tutorId: "tut_1", requestId: "req_1", existing: [] }).ok).toBe(true);
  });
});

describe("a sendable draft", () => {
  const PITCH =
    "I have taught IB DP Mathematics HL for nine years and most of my students start where yours is now. I would begin with a short diagnostic.";
  const SLOTS = [new Date("2026-03-10T10:00:00Z"), new Date("2026-03-11T10:00:00Z")];

  it("accepts a real one", () => {
    expect(draftProblem({ pitch: PITCH, rate: "1500.00", slots: SLOTS })).toBeNull();
  });

  it("says what is wrong, in a sentence, never 'Invalid input'", () => {
    const cases: Array<[Parameters<typeof draftProblem>[0], RegExp]> = [
      [{ pitch: "Hi.", rate: "1500.00", slots: SLOTS }, /at least \d+ characters/],
      [{ pitch: PITCH, rate: null, slots: SLOTS }, /hourly rate/],
      [{ pitch: PITCH, rate: "  ", slots: SLOTS }, /hourly rate/],
      // Checked as money before it reaches a ::decimal cast in SQL.
      [{ pitch: PITCH, rate: "-500", slots: SLOTS }, /number|more than zero/],
      [{ pitch: PITCH, rate: "0", slots: SLOTS }, /more than zero/],
      [{ pitch: PITCH, rate: "abc", slots: SLOTS }, /as a number/],
      [{ pitch: PITCH, rate: "250000", slots: SLOTS }, /ceiling/],
      [{ pitch: PITCH, rate: "1500.00", slots: SLOTS.slice(0, 1) }, /at least 2 times/],
      [
        {
          pitch: PITCH,
          rate: "1500.00",
          slots: [...SLOTS, new Date("2026-03-12T10:00:00Z"), new Date("2026-03-13T10:00:00Z")],
        },
        /no more than 3 times/,
      ],
      [{ pitch: PITCH, rate: "1500.00", slots: [SLOTS[0], SLOTS[0]] }, /same time twice/],
      [{ pitch: PITCH, rate: "1500.00", slots: [SLOTS[0], new Date("nope")] }, /not a real date/],
    ];

    for (const [draft, expected] of cases) {
      const problem = draftProblem(draft);
      expect(problem).not.toBeNull();
      expect(problem).toMatch(expected);
      expect(problem).not.toBe("Invalid input");
    }
  });

  it("states its thresholds where they can be tuned", () => {
    expect(MIN_PITCH_CHARS).toBeGreaterThan(0);
    expect(SLOT_RANGE.min).toBeLessThanOrEqual(SLOT_RANGE.max);
  });
});
