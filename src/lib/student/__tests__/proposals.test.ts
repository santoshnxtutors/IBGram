import { describe, expect, it } from "vitest";

import {
  type ProposalState,
  type RequestState,
  type StudentAction,
  type StudentProposal,
  actionAllowed,
  declineReasonLabel,
  declineReasons,
  demandHandoff,
  effectiveState,
  isDeclineReason,
  proposalActions,
  proposalStateFromDemoRequest,
  requestStateFromDemoRequest,
} from "@/lib/student/proposals";

const NOW = Date.parse("2026-07-13T06:00:00Z");
const TOMORROW = new Date(NOW + 86_400_000);

function proposal(
  overrides: Partial<Omit<StudentProposal, "request">> & {
    request?: Partial<StudentProposal["request"]>;
  } = {},
): StudentProposal {
  const { request, ...rest } = overrides;
  return {
    id: "p1",
    requestId: "r1",
    tutorId: "t1",
    tutorName: "Priya",
    state: "sent",
    expiresAt: null,
    slots: [TOMORROW],
    ...rest,
    request: {
      id: "r1",
      state: "open",
      outcome: null,
      openToOthers: false,
      ...request,
    },
  };
}

/** The set of verbs that are legal right now. */
const legal = (p: StudentProposal, now: number | Date = NOW): StudentAction[] =>
  proposalActions(p, now)
    .filter((entry) => entry.allowed)
    .map((entry) => entry.action);

const why = (p: StudentProposal, action: StudentAction, now: number | Date = NOW) =>
  proposalActions(p, now).find((entry) => entry.action === action)?.reason ?? null;

describe("proposalActions — shape", () => {
  it("always returns all seven verbs, in a fixed order", () => {
    // A button that disappears teaches a student nothing, and a card that
    // re-flows as a proposal ages is one nobody can learn.
    const order = proposalActions(proposal(), NOW).map((entry) => entry.action);
    expect(order).toEqual([
      "reply",
      "decline",
      "book",
      "keep-looking",
      "open-to-others",
      "found-elsewhere",
      "withdraw",
    ]);
    expect(proposalActions(proposal({ state: "declined" }), NOW)).toHaveLength(7);
  });

  it("marks which row each verb changes", () => {
    const scopes = new Map(
      proposalActions(proposal(), NOW).map((entry) => [entry.action, entry.scope]),
    );
    expect(scopes.get("reply")).toBe("proposal");
    expect(scopes.get("decline")).toBe("proposal");
    expect(scopes.get("book")).toBe("proposal");
    expect(scopes.get("keep-looking")).toBe("request");
    expect(scopes.get("withdraw")).toBe("request");
  });

  it("gives a sentence for every refusal and none for an allowed verb", () => {
    for (const entry of proposalActions(proposal({ state: "declined" }), NOW)) {
      if (entry.allowed) expect(entry.reason, entry.action).toBeNull();
      else expect(entry.reason, entry.action).toBeTruthy();
    }
  });

  it("accepts a Date for now as readily as a number", () => {
    expect(legal(proposal(), new Date(NOW))).toEqual(legal(proposal(), NOW));
  });
});

describe("proposalActions — a live proposal", () => {
  it("offers everything but open-to-others, which is already the default answer", () => {
    expect(legal(proposal({ state: "sent" }))).toEqual([
      "reply",
      "decline",
      "book",
      "keep-looking",
      "open-to-others",
      "found-elsewhere",
      "withdraw",
    ]);
  });

  it("keeps reply open on an already-replied proposal", () => {
    // The shared machine refuses replied -> replied, and it is right to: that
    // is a state transition. A second message is not one, and refusing to let
    // a student answer a follow-up question would be absurd.
    expect(legal(proposal({ state: "replied" }))).toContain("reply");
    expect(legal(proposal({ state: "viewed" }))).toContain("reply");
  });

  it("stops offering open-to-others once it has been granted", () => {
    const opened = proposal({ request: { openToOthers: true } });
    expect(legal(opened)).not.toContain("open-to-others");
    expect(why(opened, "open-to-others")).toMatch(/already/i);
    // And it does not take anything else with it.
    expect(legal(opened)).toContain("reply");
    expect(legal(opened)).toContain("book");
  });
});

describe("proposalActions — the terminal states", () => {
  it("cannot book a declined proposal", () => {
    // The whole point of the state machine, and the task's own example.
    const declined = proposal({ state: "declined" });
    expect(legal(declined)).not.toContain("book");
    expect(why(declined, "book")).toBe("You declined this proposal.");
  });

  it("cannot reply to a withdrawn proposal", () => {
    const withdrawn = proposal({ state: "withdrawn" });
    expect(legal(withdrawn)).not.toContain("reply");
    expect(why(withdrawn, "reply")).toContain("Priya");
  });

  it("closes all three proposal verbs for every terminal state", () => {
    for (const state of ["booked", "declined", "withdrawn", "expired"] as ProposalState[]) {
      const dead = legal(proposal({ state }));
      expect(dead, state).not.toContain("reply");
      expect(dead, state).not.toContain("decline");
      expect(dead, state).not.toContain("book");
    }
  });

  it("still lets a student keep looking after a proposal dies", () => {
    // A student whose only proposal just expired is exactly the student who
    // needs "keep looking" and "open to others". Gating the request verbs on
    // the proposal's state would strand them.
    for (const state of ["declined", "withdrawn", "expired"] as ProposalState[]) {
      const dead = legal(proposal({ state }));
      expect(dead, state).toContain("keep-looking");
      expect(dead, state).toContain("open-to-others");
      expect(dead, state).toContain("found-elsewhere");
      expect(dead, state).toContain("withdraw");
    }
  });
});

describe("effectiveState and expiry", () => {
  it("expires at the deadline, not a millisecond after it", () => {
    const at = new Date(NOW);
    const p = proposal({ expiresAt: at });
    expect(effectiveState(p, NOW - 1)).toBe("sent");
    // `>=`: a deadline that has arrived has arrived. The other way round leaves
    // a window in which two surfaces sampling the clock disagree.
    expect(effectiveState(p, NOW)).toBe("expired");
    expect(effectiveState(p, NOW + 1)).toBe("expired");
  });

  it("treats a row that still says sent as expired, with no sweep needed", () => {
    const stale = proposal({ state: "sent", expiresAt: new Date(NOW - 1000) });
    expect(effectiveState(stale, NOW)).toBe("expired");
    expect(legal(stale)).not.toContain("book");
    expect(why(stale, "book")).toBe("This proposal has expired.");
  });

  it("does not resurrect or relabel an already-terminal proposal", () => {
    // "Declined" is what the family said. An expiry must not overwrite it, or
    // the decline reason — the only useful thing in the flow — goes with it.
    const declined = proposal({ state: "declined", expiresAt: new Date(NOW - 1) });
    expect(effectiveState(declined, NOW)).toBe("declined");
    const booked = proposal({ state: "booked", expiresAt: new Date(NOW - 1) });
    expect(effectiveState(booked, NOW)).toBe("booked");
  });

  it("never expires a proposal with no deadline", () => {
    expect(effectiveState(proposal({ expiresAt: null }), NOW + 10 ** 12)).toBe("sent");
  });

  it("ignores an unparseable deadline rather than expiring on it", () => {
    // Junk is missing data about the deadline, not evidence it has passed.
    expect(effectiveState(proposal({ expiresAt: "not a date" }), NOW)).toBe("sent");
  });

  it("accepts an ISO string deadline", () => {
    expect(effectiveState(proposal({ expiresAt: "2026-07-13T05:00:00Z" }), NOW)).toBe("expired");
  });
});

describe("proposalActions — the offered slots", () => {
  it("refuses to book when every offered time has passed", () => {
    // The proposal sat for a week; the Tuesday it offered is gone. A live Book
    // button here sends the student to a class nobody will attend.
    const stale = proposal({ slots: [new Date(NOW - 1000), new Date(NOW - 86_400_000)] });
    expect(legal(stale)).not.toContain("book");
    expect(why(stale, "book")).toMatch(/none of the times priya offered/i);
    // Reply survives, because asking for new times is the way out.
    expect(legal(stale)).toContain("reply");
  });

  it("books when one of several slots is still ahead", () => {
    const mixed = proposal({ slots: [new Date(NOW - 1000), TOMORROW] });
    expect(legal(mixed)).toContain("book");
  });

  it("does not count a slot starting exactly now", () => {
    // Strictly future: a class starting this instant cannot be joined.
    expect(legal(proposal({ slots: [new Date(NOW)] }))).not.toContain("book");
    expect(legal(proposal({ slots: [new Date(NOW + 1)] }))).toContain("book");
  });

  it("refuses to book a proposal that offered no times at all", () => {
    expect(legal(proposal({ slots: [] }))).not.toContain("book");
  });

  it("ignores an unparseable slot instead of throwing", () => {
    expect(legal(proposal({ slots: ["not a date"] }))).not.toContain("book");
    expect(legal(proposal({ slots: ["not a date", TOMORROW.toISOString()] }))).toContain("book");
  });
});

describe("proposalActions — the request's own state", () => {
  it("blocks a second booking once the student has matched", () => {
    const matched = proposal({ request: { state: "matched", outcome: "booked" } });
    expect(legal(matched)).not.toContain("book");
    expect(why(matched, "book")).toMatch(/already booked a tutor/i);
    // And the request cannot be reopened or abandoned behind a live booking.
    expect(legal(matched)).not.toContain("keep-looking");
    expect(legal(matched)).not.toContain("open-to-others");
    expect(legal(matched)).not.toContain("found-elsewhere");
    expect(legal(matched)).not.toContain("withdraw");
    expect(why(matched, "withdraw")).toMatch(/cancel the class instead/i);
  });

  it("still lets a matched student reply to and decline other proposals", () => {
    // Booking Priya does not end the conversation with Amit, and declining him
    // is how the decline reason "chose another IBGram tutor" ever gets counted.
    const matched = proposal({ request: { state: "matched", outcome: "booked" } });
    expect(legal(matched)).toContain("reply");
    expect(legal(matched)).toContain("decline");
  });

  it("closes everything on a closed request and names the outcome", () => {
    const elsewhere = proposal({ request: { state: "closed", outcome: "found-elsewhere" } });
    expect(legal(elsewhere)).toEqual(["reply", "decline"]);
    expect(why(elsewhere, "book")).toBe("You told us you found someone elsewhere.");
    const withdrawn = proposal({ request: { state: "closed", outcome: "withdrawn" } });
    expect(why(withdrawn, "book")).toBe("This request is closed.");
  });

  it("reports the proposal's own death ahead of the request's", () => {
    // Both are true; "you declined this" is the one the student just did.
    const both = proposal({
      state: "declined",
      request: { state: "closed", outcome: "withdrawn" },
    });
    expect(why(both, "book")).toBe("You declined this proposal.");
  });
});

describe("actionAllowed", () => {
  it("agrees with proposalActions rather than re-deciding", () => {
    const p = proposal({ state: "declined" });
    for (const entry of proposalActions(p, NOW)) {
      expect(actionAllowed(p, entry.action, NOW)).toEqual(entry);
    }
  });

  it("refuses an action name that does not exist", () => {
    // A route handler reads this off a request body, which is not well typed.
    const bogus = actionAllowed(proposal(), "delete-everything" as StudentAction, NOW);
    expect(bogus.allowed).toBe(false);
    expect(bogus.reason).toBe("Unknown action.");
  });
});

describe("declineReasons", () => {
  it("is a fixed list with unique codes and no free-text escape hatch", () => {
    const reasons = declineReasons();
    expect(reasons.length).toBeGreaterThan(0);
    expect(new Set(reasons.map((r) => r.code)).size).toBe(reasons.length);
    for (const reason of reasons) {
      expect(reason.label.trim(), reason.code).not.toBe("");
      expect(reason.hint.trim(), reason.code).not.toBe("");
    }
  });

  it("puts the bucket last, where a list of real reasons belongs", () => {
    const reasons = declineReasons();
    expect(reasons[reasons.length - 1].code).toBe("something-else");
  });

  it("hands back a fresh array each call, so no caller can edit the shared one", () => {
    const first = declineReasons();
    const second = declineReasons();
    expect(first).not.toBe(second);
    expect(first).toEqual(second);
    // The readonly type stops a `push` at compile time. This is the same check
    // for the untyped JavaScript that reaches here from a route handler: a
    // handler that mutated the list would otherwise edit every later render.
    (first as unknown as Array<{ code: string }>).push({ code: "invented" });
    expect(declineReasons().some((r) => (r.code as string) === "invented")).toBe(false);
  });
});

describe("isDeclineReason", () => {
  it("accepts every published code", () => {
    for (const reason of declineReasons()) expect(isDeclineReason(reason.code), reason.code).toBe(true);
  });

  it("refuses anything else, including the shapes a request body arrives in", () => {
    for (const bad of [
      "",
      " too-expensive ",
      "TOO-EXPENSIVE",
      "whatever",
      null,
      undefined,
      42,
      {},
      ["too-expensive"],
      // Inherited keys are the Set-vs-object trap this guard exists to avoid.
      "toString",
      "__proto__",
      "constructor",
    ]) {
      expect(isDeclineReason(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("declineReasonLabel", () => {
  it("resolves a code to the sentence the tutor will read", () => {
    expect(declineReasonLabel("too-expensive")).toBe("The rate is more than we can pay");
  });

  it("returns null for an unknown code rather than leaking the slug", () => {
    // `"wrong-subject-or-level"` on a tutor's screen is a bug they will report.
    expect(declineReasonLabel("nope")).toBeNull();
    expect(declineReasonLabel(undefined)).toBeNull();
  });
});

describe("demandHandoff", () => {
  const request = {
    id: "r1",
    state: "open" as RequestState,
    outcome: null,
    openToOthers: false,
    subject: " Physics ",
    curriculum: "IB",
    city: "gurgaon",
    language: "English",
    budget: " 1500.50 ",
    currency: "INR",
  };

  it("carries the reason code to the ops board, where it can be counted", () => {
    const handoff = demandHandoff({
      kind: "proposal-decline",
      sourceId: "p1",
      request,
      reasonCode: "times-did-not-suit",
      tutorName: "Priya",
    });
    expect(handoff).not.toBeNull();
    // `WorkItem.outcome` is the groupable column: "times did not suit" on a
    // third of declines is a supply problem somebody can act on.
    expect(handoff?.workItem.outcome).toBe("times-did-not-suit");
    expect(handoff?.workItem.title).toBe("Declined Priya: the times offered did not work");
    expect(handoff?.workItem.type).toBe("followup");
  });

  it("keys the lead on the source row, so a double tap is one lead", () => {
    // `Lead` is uniquely keyed on (sourceType, sourceId). Two leads for one
    // decline means two owners both ringing the same family.
    const twice = [1, 2].map(() =>
      demandHandoff({ kind: "proposal-decline", sourceId: "p1", request, reasonCode: "too-expensive" }),
    );
    expect(twice[0]?.lead.sourceType).toBe("proposal-decline");
    expect(twice[0]?.lead.sourceId).toBe("p1");
    expect(twice[0]?.lead).toEqual(twice[1]?.lead);
  });

  it("trims the routing facets it denormalises onto the lead", () => {
    const handoff = demandHandoff({
      kind: "tutor-change-request",
      sourceId: "r1",
      request,
      reasonCode: "wrong-subject-or-level",
    });
    expect(handoff?.lead.subject).toBe("Physics");
    expect(handoff?.lead.curriculum).toBe("IB");
    expect(handoff?.lead.city).toBe("gurgaon");
    expect(handoff?.lead.language).toBe("English");
    expect(handoff?.lead.stage).toBe("new");
    expect(handoff?.lead.sourceType).toBe("tutor-change-request");
    expect(handoff?.workItem.title).toBe("Wants a different tutor: not the right subject or level");
  });

  it("passes the budget through as a decimal string, never a number", () => {
    const handoff = demandHandoff({
      kind: "proposal-decline",
      sourceId: "p1",
      request,
      reasonCode: "too-expensive",
    });
    // `Lead.value` is Decimal?. A float loses the end of it on the way in.
    expect(handoff?.lead.value).toBe("1500.50");
    expect(typeof handoff?.lead.value).toBe("string");
  });

  it("nulls an absent facet rather than writing an empty string", () => {
    const bare = demandHandoff({
      kind: "proposal-decline",
      sourceId: "p1",
      request: { id: "r1", state: "open", outcome: null, openToOthers: false, subject: "   " },
      reasonCode: "no-longer-needed",
    });
    expect(bare?.lead.subject).toBeNull();
    expect(bare?.lead.curriculum).toBeNull();
    expect(bare?.lead.value).toBeNull();
    // The schema default, so a lead with no stated currency still reconciles.
    expect(bare?.lead.currency).toBe("INR");
    expect(bare?.workItem.notes).toBeNull();
  });

  it("raises the priority of a decline that needs a re-match", () => {
    const rematch = demandHandoff({
      kind: "proposal-decline",
      sourceId: "p1",
      request,
      reasonCode: "too-expensive",
    });
    const staying = demandHandoff({
      kind: "proposal-decline",
      sourceId: "p2",
      request,
      reasonCode: "chose-another-tutor",
    });
    expect(rematch?.workItem.priority).toBeLessThan(staying?.workItem.priority ?? 0);
  });

  it("refuses to file a lead with no known reason", () => {
    // A lead with no reason is the thing this function exists to prevent.
    expect(
      demandHandoff({
        kind: "proposal-decline",
        sourceId: "p1",
        request,
        reasonCode: "made up" as never,
      }),
    ).toBeNull();
  });

  it("names the proposal without a tutor name rather than printing undefined", () => {
    const handoff = demandHandoff({
      kind: "proposal-decline",
      sourceId: "p1",
      request,
      reasonCode: "wanted-online",
      tutorName: "   ",
    });
    expect(handoff?.workItem.title).toBe("Proposal declined: we wanted classes online");
  });
});

describe("mapping DemoRequest onto the two state vocabularies", () => {
  it("maps the statuses that exist", () => {
    expect(proposalStateFromDemoRequest("contacted")).toBe("replied");
    expect(proposalStateFromDemoRequest("scheduled")).toBe("booked");
    expect(proposalStateFromDemoRequest("completed")).toBe("booked");
    expect(proposalStateFromDemoRequest("cancelled")).toBe("withdrawn");
    expect(requestStateFromDemoRequest("scheduled")).toBe("matched");
    expect(requestStateFromDemoRequest("completed")).toBe("matched");
    expect(requestStateFromDemoRequest("cancelled")).toBe("closed");
    expect(requestStateFromDemoRequest("new")).toBe("open");
  });

  it("does not claim the family read it when nothing records a view", () => {
    // `new` is `sent`, not `viewed`. There is no view column, and inventing
    // one on screen is the fabrication this phase cannot afford.
    expect(proposalStateFromDemoRequest("new")).toBe("sent");
  });

  it("is tolerant of case and padding, which the admin forms produce", () => {
    expect(proposalStateFromDemoRequest(" Scheduled ")).toBe("booked");
    expect(requestStateFromDemoRequest("CANCELLED")).toBe("closed");
  });

  it("falls back to the least-committed state for an unknown status", () => {
    // One odd status must not 500 a page listing twenty proposals.
    expect(proposalStateFromDemoRequest("snoozed")).toBe("sent");
    expect(proposalStateFromDemoRequest("")).toBe("sent");
    expect(requestStateFromDemoRequest("snoozed")).toBe("open");
  });
});
