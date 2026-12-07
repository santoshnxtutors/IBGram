import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The three answers a family can give a tutor's pitch.
 *
 * `TutorProposal` was write-only: the tutor inserted a row and could withdraw
 * it, and nothing else in the product ever touched one. These are the failures
 * that would have shipped looking fine:
 *
 *   1. **Every answer is a transition, judged by `applyTransition`.** Not a
 *      bare `UPDATE`. The ranks in `proposal-state.ts` are the only thing
 *      stopping a declined proposal becoming booked, and a second copy of that
 *      rule in this file is a second copy to get wrong.
 *   2. **A decline stores the LABEL, not the code.** The tutor reads this
 *      column. "wrong-subject-or-level" on their screen teaches nobody
 *      anything, and `applyTransition` refuses a blank one outright.
 *   3. **Accepting names ONE offered time.** A tutor offers two or three; a
 *      book that assumed the first would put a family in a lesson they did not
 *      pick.
 *   4. **`repliedAt` is stamped only after the message actually went.** It is
 *      printed to the tutor as "replied 2 hours ago", so stamping first would
 *      send them to read something that is not there.
 *   5. **The id in the argument cannot name another family's proposal.** The
 *      `where` goes through `request.studentId`, and a row belonging to
 *      somebody else reads as missing rather than as forbidden.
 */

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const db = {
  tutorProposal: { findFirst: vi.fn(), update: vi.fn() },
  studentRequest: { update: vi.fn() },
  demoRequest: { create: vi.fn() },
  studentProfile: { findUnique: vi.fn() },
  workItem: { findFirst: vi.fn(), create: vi.fn() },
  $transaction: vi.fn(),
};

const h = {
  getServerUser: vi.fn(),
  ingestLead: vi.fn(),
  openConversation: vi.fn(),
  postMessage: vi.fn(),
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));
vi.mock("@/lib/auth/server", () => ({ getServerUser: h.getServerUser }));
vi.mock("@/lib/leads/ingest", () => ({ ingestLead: h.ingestLead }));
vi.mock("@/lib/chat/service", () => ({
  MESSAGE_MAX: 4000,
  openConversation: h.openConversation,
  postMessage: h.postMessage,
}));

const notify = vi.hoisted(() => ({ notifyUsers: vi.fn(async () => ({ created: 1, duplicates: 0, error: null })) }));
vi.mock("@/lib/notify/user", () => notify);

const { answerTutorProposal } = await import("../actions");

const SOON = new Date(Date.now() + 3 * 24 * 60 * 60_000);
const ALSO_SOON = new Date(Date.now() + 4 * 24 * 60 * 60_000);
const PAST = new Date(Date.now() - 3 * 24 * 60 * 60_000);

type Row = Record<string, unknown>;

function row(over: Row = {}): Row {
  return {
    id: "p-1",
    requestId: "r-1",
    tutorId: "t-1",
    state: "viewed",
    declineReason: null,
    pitch: "I would start with the IA criteria, since that is where most of the marks are.",
    rate: { toString: () => "1200.00" },
    currency: "INR",
    slots: [SOON, ALSO_SOON],
    sentAt: PAST,
    viewedAt: PAST,
    repliedAt: null,
    closedAt: null,
    tutor: { displayName: "Priya Menon", userId: "u-t-1" },
    request: {
      id: "r-1",
      studentId: "u-s-1",
      status: "open",
      subjectName: "Maths AA HL",
      subjectSlug: "maths-aa-hl",
      curriculum: "IB",
      grade: "DP Year 1",
      mode: "online",
      urgency: "flexible",
      citySlug: "gurgaon",
      cityName: "Gurgaon",
      areaName: "DLF Phase 5",
      budgetBand: "₹800 to ₹1,200",
      createdAt: PAST,
      ...((over.request as Row | undefined) ?? {}),
    },
    ...over,
  };
}

/** The `data` of the one `tutorProposal.update` a test triggered. */
function updateData(): Record<string, unknown> {
  return db.tutorProposal.update.mock.calls[0]![0].data;
}

const given = (over: Row = {}) => db.tutorProposal.findFirst.mockResolvedValue(row(over));

beforeEach(() => {
  vi.clearAllMocks();
  h.getServerUser.mockResolvedValue({
    id: "u-s-1",
    email: "aarav@example.com",
    firstName: "Aarav",
    lastName: "Sharma",
  });
  h.ingestLead.mockResolvedValue({ leadId: "l-1" });
  h.openConversation.mockResolvedValue({ id: "c-1" });
  h.postMessage.mockResolvedValue({ id: "m-1" });
  db.studentProfile.findUnique.mockResolvedValue({ phone: "+91 98100 00000" });
  db.workItem.findFirst.mockResolvedValue(null);
  db.workItem.create.mockResolvedValue({ id: "w-1" });
  db.tutorProposal.update.mockResolvedValue({ id: "p-1" });
  db.studentRequest.update.mockResolvedValue({ id: "r-1" });
  db.demoRequest.create.mockResolvedValue({ id: "d-1" });
  // The array form: every operation was already built by the time the
  // transaction is called, so the individual mocks carry the assertions.
  db.$transaction.mockImplementation(async (ops: unknown) => ops);
});

describe("answerTutorProposal — the gate", () => {
  it("refuses a signed-out caller before it reads anything", async () => {
    h.getServerUser.mockResolvedValue(null);

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "decline" });

    expect(reply.ok).toBe(false);
    expect(db.tutorProposal.findFirst).not.toHaveBeenCalled();
  });

  it("scopes the read through the request the student owns", async () => {
    // Point 5. A `"use server"` export is a public POST endpoint: the id is a
    // claim from a browser, and this `where` is what stops it naming anybody's
    // proposal but this family's.
    db.tutorProposal.findFirst.mockResolvedValue(null);

    const reply = await answerTutorProposal({ proposalId: "p-someone-else", answer: "decline", reasonCode: "too-expensive" });

    expect(db.tutorProposal.findFirst.mock.calls[0]![0].where).toEqual({
      id: "p-someone-else",
      request: { studentId: "u-s-1" },
    });
    expect(reply).toEqual({ ok: false, message: "We could not find that proposal." });
    expect(db.tutorProposal.update).not.toHaveBeenCalled();
  });

  it("treats a state it does not recognise as a missing row", async () => {
    // Defaulting it to "sent" would let a family re-answer a closed proposal.
    given({ state: "pondering" });

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "decline", reasonCode: "too-expensive" });

    expect(reply.ok).toBe(false);
    expect(db.tutorProposal.update).not.toHaveBeenCalled();
  });

  it("refuses every answer once the proposal is booked", async () => {
    // Point 1, from the other side: the four endings share the top rank, so
    // nothing follows any of them — and the family is told which ending it was
    // rather than being handed a generic refusal.
    given({ state: "booked" });

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "decline", reasonCode: "too-expensive" });

    expect(reply).toEqual({ ok: false, message: "This proposal is booked." });
    expect(db.tutorProposal.update).not.toHaveBeenCalled();
  });

  it("refuses a verb this page does not carry out", async () => {
    // "withdraw" is a request-scoped verb with no write on this path. Refusing
    // it in words beats writing half of it.
    const reply = await answerTutorProposal({
      proposalId: "p-1",
      answer: "withdraw" as never,
    });

    expect(reply.ok).toBe(false);
    expect(db.tutorProposal.findFirst).not.toHaveBeenCalled();
  });
});

describe("answerTutorProposal — decline", () => {
  it("stores the reason as the sentence the tutor reads", async () => {
    // Point 2.
    given();

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "decline", reasonCode: "times-did-not-suit" });

    expect(reply.ok).toBe(true);
    expect(updateData()).toEqual({
      state: "declined",
      declineReason: "The times offered did not work",
      closedAt: expect.any(Date),
    });
  });

  it("leaves the request open so somebody else can pitch", async () => {
    // Declining one tutor is not giving up on the subject, and
    // `canSendProposal` already stops THIS tutor pitching again.
    given();

    await answerTutorProposal({ proposalId: "p-1", answer: "decline", reasonCode: "too-expensive" });

    expect(db.studentRequest.update).not.toHaveBeenCalled();
  });

  it("files one lead with no expected value, and one work item carrying the code", async () => {
    // `Lead.value` is a Decimal and `StudentRequest` holds a budget BAND, so
    // the lead carries no figure rather than a wrong one. The code goes to the
    // work item's `outcome` so the ops board can group declines by reason.
    given();

    await answerTutorProposal({ proposalId: "p-1", answer: "decline", reasonCode: "times-did-not-suit" });

    const lead = h.ingestLead.mock.calls[0]![0];
    expect(lead.sourceType).toBe("proposal-decline");
    expect(lead.sourceId).toBe("p-1");
    expect(lead.subject).toBe("Maths AA HL");
    expect(lead.city).toBe("Gurgaon");
    expect(lead.value).toBeNull();

    const work = db.workItem.create.mock.calls[0]![0].data;
    expect(work.outcome).toBe("times-did-not-suit");
    expect(work.subjectType).toBe("TutorProposal");
    expect(work.subjectId).toBe("p-1");
    expect(work.leadId).toBe("l-1");
  });

  it("refuses a reason that is not on the list, and writes nothing", async () => {
    // Free text is a reason nobody can count, and an unknown code filed as a
    // blank one is the same thing with extra steps.
    given();

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "decline", reasonCode: "they-were-rude" });

    expect(reply).toEqual({ ok: false, message: "Please choose a reason from the list." });
    expect(db.tutorProposal.findFirst).not.toHaveBeenCalled();
    expect(db.tutorProposal.update).not.toHaveBeenCalled();
  });
});

describe("answerTutorProposal — book", () => {
  it("books the time the family actually picked", async () => {
    // Point 3. Two slots were offered and the second one was chosen.
    given();

    const reply = await answerTutorProposal({
      proposalId: "p-1",
      answer: "book",
      slot: ALSO_SOON.toISOString(),
    });

    expect(reply.ok).toBe(true);
    expect(updateData()).toEqual({ state: "booked", closedAt: expect.any(Date) });
    expect(db.demoRequest.create.mock.calls[0]![0].data.preferredAt).toEqual(ALSO_SOON);
  });

  it("matches the request and hands the family to the tutor in one transaction", async () => {
    // A booked proposal whose request is still open invites a second tutor to
    // pitch for a family that has already chosen; a matched request with no
    // `DemoRequest` leaves the tutor booked with no way to reach anybody.
    given();

    await answerTutorProposal({ proposalId: "p-1", answer: "book", slot: SOON.toISOString() });

    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.studentRequest.update.mock.calls[0]![0]).toEqual({
      where: { id: "r-1" },
      data: { status: "matched", closedAt: expect.any(Date), closeReason: "booked" },
    });

    const demo = db.demoRequest.create.mock.calls[0]![0].data;
    // A `Tutor` id on this table and a `User` id on `DemoBooking`. Mixing them
    // up shows a tutor somebody else's family.
    expect(demo.tutorId).toBe("t-1");
    expect(demo.studentId).toBe("u-s-1");
    expect(demo.subject).toBe("Maths AA HL");
    expect(demo.status).toBe("new");
  });

  it("writes the note from the unmasked request, not from the masked row", async () => {
    // `unmaskRequest` is the only door between the masked feed and a family's
    // details, and this acceptance is what opens it. The note the tutor reads
    // is built from its output, so if the door is ever bypassed this fails.
    given();

    await answerTutorProposal({ proposalId: "p-1", answer: "book", slot: SOON.toISOString() });

    const note = db.demoRequest.create.mock.calls[0]![0].data.notes as string;
    expect(note).toContain("Aarav Sharma accepted your proposal.");
    expect(note).toContain("Maths AA HL");
    // The rate exactly as quoted, so the first lesson does not start with an
    // argument about the price.
    expect(note).toContain("INR 1200.00 per hour");
    // The phone is the thing the mask was hiding: `requestFeed` joins `User`,
    // which has no phone column, so a tutor browsing open requests cannot see
    // one at all. This acceptance is the only route it has to them.
    expect(note).toContain("Reach them on +91 98100 00000");
  });

  it("sends no phone when the family never gave one", async () => {
    // A student with no `StudentProfile` row is a real account — the signup
    // writes one, an admin-created account may not. A missing phone is not a
    // reason to refuse a booking, and "Reach them on undefined" is not a note.
    given();
    db.studentProfile.findUnique.mockResolvedValue(null);

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "book", slot: SOON.toISOString() });

    expect(reply.ok).toBe(true);
    expect(db.demoRequest.create.mock.calls[0]![0].data.notes).not.toContain("Reach them on");
  });

  it("refuses a time that is not one the tutor offered", async () => {
    given();

    const reply = await answerTutorProposal({
      proposalId: "p-1",
      answer: "book",
      slot: new Date(Date.now() + 9 * 24 * 60 * 60_000).toISOString(),
    });

    expect(reply.ok).toBe(false);
    expect(reply.message).toContain("Pick one of the times");
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("refuses when every offered time has passed, and says to reply instead", async () => {
    // Nothing sweeps these rows, so a stale proposal is the normal case. The
    // answer is a new time, which is a reply, not a booking.
    given({ slots: [PAST] });

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "book", slot: PAST.toISOString() });

    expect(reply.ok).toBe(false);
    expect(reply.message).toContain("Reply to ask for new ones");
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("refuses rather than coerces a request whose mode is not a real mode", async () => {
    // Only reachable past the CHECK constraint. Coercing it to "online" would
    // tell a tutor the family wants something they never asked for.
    given({ request: { mode: "telepathy" } });

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "book", slot: SOON.toISOString() });

    expect(reply.ok).toBe(false);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe("answerTutorProposal — reply", () => {
  it("sends the message and then stamps replied", async () => {
    // Point 4.
    given();

    const reply = await answerTutorProposal({
      proposalId: "p-1",
      answer: "reply",
      message: "Could you do Thursday evening instead?",
    });

    expect(reply.ok).toBe(true);
    expect(h.openConversation).toHaveBeenCalledWith("u-s-1", "u-t-1");
    expect(h.postMessage).toHaveBeenCalledWith("u-s-1", "c-1", "Could you do Thursday evening instead?");
    expect(updateData()).toEqual({ state: "replied", repliedAt: expect.any(Date) });
  });

  it("does not stamp replied when the message could not be sent", async () => {
    // The whole point of the ordering: a stamped `repliedAt` with no message
    // behind it sends a tutor to an empty thread.
    given();
    h.postMessage.mockResolvedValue({ error: "This conversation is closed." });

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "reply", message: "Thursday?" });

    expect(reply).toEqual({ ok: false, message: "This conversation is closed." });
    expect(db.tutorProposal.update).not.toHaveBeenCalled();
  });

  it("refuses an empty reply before opening anything", async () => {
    given();

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "reply", message: "   " });

    expect(reply.ok).toBe(false);
    expect(h.openConversation).not.toHaveBeenCalled();
  });

  it("says so plainly when the tutor has no login to message", async () => {
    // `Conversation` is between two `User`s and `TutorProposal.tutorId` is a
    // `Tutor` id. A tutor row with no login cannot be messaged, so the family
    // is told instead of the reply vanishing.
    given({ tutor: { displayName: "Priya Menon", userId: null } });

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "reply", message: "Thursday?" });

    expect(reply.ok).toBe(false);
    expect(reply.message).toContain("does not have a dashboard login");
    expect(h.postMessage).not.toHaveBeenCalled();
    expect(db.tutorProposal.update).not.toHaveBeenCalled();
  });

  it("still delivers a second reply, without moving the state backwards", async () => {
    // A family answering a follow-up question is the normal case, and
    // `replied -> replied` is not a transition. The message goes; the stamp
    // stays on the first reply, which is the one the tutor was waiting for.
    given({ state: "replied", repliedAt: PAST });

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "reply", message: "One more thing" });

    expect(reply.ok).toBe(true);
    expect(h.postMessage).toHaveBeenCalled();
    expect(db.tutorProposal.update).not.toHaveBeenCalled();
  });
});

describe("answerTutorProposal — the tutor hears the answer", () => {
  it("notifies the pitching tutor's account, and a notify failure does not fail the answer", async () => {
    given();
    notify.notifyUsers.mockResolvedValueOnce({ created: 0, duplicates: 0, error: "down" });

    const reply = await answerTutorProposal({ proposalId: "p-1", answer: "decline", reasonCode: "too-expensive" });

    expect(reply.ok).toBe(true);
    expect(notify.notifyUsers).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "proposal.declined", subjectType: "TutorProposal", subjectId: "p-1" }),
      ["u-t-1"],
    );
  });

  it("tells nobody when the answer was refused", async () => {
    given({ state: "booked" });
    await answerTutorProposal({ proposalId: "p-1", answer: "decline", reasonCode: "too-expensive" });
    expect(notify.notifyUsers).not.toHaveBeenCalled();
  });
});
