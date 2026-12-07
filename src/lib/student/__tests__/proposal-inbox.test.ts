import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The read that turned `TutorProposal` from a write-only table into a
 * conversation.
 *
 * Before this loader existed the only writes were the tutor's INSERT and their
 * withdrawal, so no row could ever reach `viewed`, `replied`, `booked` or
 * `declined` — the states the migration's CHECK constraint, the tutor's own
 * screen and the whole decline-reason column were built for. The failures worth
 * a test are the four that would look perfectly fine on screen:
 *
 *   1. **Opening the page stamps `viewedAt` exactly once, and the stamp is the
 *      state machine's decision.** A `WHERE state = 'sent'` would be a second
 *      copy of `proposal-state.ts`'s ranks, and the first careless edit to it
 *      drags a declined proposal back to viewed.
 *   2. **The rows the page renders carry what was just written.** Stamping
 *      `viewed` in the database and handing the surface the `sent` it read a
 *      millisecond earlier shows the family one state and the tutor another,
 *      for the life of the request.
 *   3. **`budget` is null even when `budgetBand` is set.** `demandHandoff`
 *      puts that field straight into `Lead.value`, which is a `Decimal`. A
 *      band — "₹800 to ₹1,200" — reaching it is a 500 on an ops table.
 *   4. **A missing table is `not-migrated`, never an empty list.** "No tutor
 *      has pitched for you" is the worst claim on this page to make wrongly.
 */

const db = {
  tutorProposal: { findMany: vi.fn(), updateMany: vi.fn() },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const { loadProposalInbox, liveProposals, shapePitch } = await import("../proposal-inbox");

const NOW = new Date("2026-11-30T10:00:00Z");
const SOON = new Date("2026-12-02T11:00:00Z");
const PAST = new Date("2026-11-01T11:00:00Z");

type Row = Record<string, unknown>;

/** A row as `PITCH_SELECT` returns it. A test adds only the fields it is about. */
function row(over: Row = {}): Row {
  return {
    id: "p-1",
    requestId: "r-1",
    tutorId: "t-1",
    state: "sent",
    declineReason: null,
    pitch: "I would start with the IA criteria, since that is where most of the marks are.",
    rate: null,
    currency: "INR",
    slots: [SOON],
    sentAt: PAST,
    viewedAt: null,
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

/** The ids one `updateMany` was narrowed to, or null when none ran. */
function stampedIds(): string[] | null {
  const call = db.tutorProposal.updateMany.mock.calls[0];
  if (!call) return null;
  return (call[0] as { where: { id: { in: string[] } } }).where.id.in;
}

beforeEach(() => {
  vi.clearAllMocks();
  db.tutorProposal.updateMany.mockResolvedValue({ count: 1 });
});

describe("loadProposalInbox — the view stamp", () => {
  it("stamps a sent proposal as viewed, and returns it already viewed", async () => {
    db.tutorProposal.findMany.mockResolvedValue([row()]);

    const inbox = await loadProposalInbox("u-s-1", NOW);

    expect(stampedIds()).toEqual(["p-1"]);
    expect(db.tutorProposal.updateMany.mock.calls[0]![0].data).toEqual({
      state: "viewed",
      viewedAt: NOW,
    });

    // Point 2: what the page renders is what the tutor will be shown. If this
    // ever reads "sent" again, the family's screen and the tutor's have
    // disagreed about the same row from the first render.
    expect(inbox.state).toBe("ready");
    if (inbox.state !== "ready") return;
    expect(inbox.proposals[0]!.state).toBe("viewed");
    expect(inbox.proposals[0]!.viewedAt).toBe(NOW);
  });

  it("does not re-stamp a proposal that has already been opened", async () => {
    // The second page load. `viewed` cannot move to `viewed` — equal rank —
    // so the original "first opened" time survives, which is the only thing
    // the tutor's "opened 2 days ago" line can honestly mean.
    db.tutorProposal.findMany.mockResolvedValue([row({ state: "viewed", viewedAt: PAST })]);

    const inbox = await loadProposalInbox("u-s-1", NOW);

    expect(db.tutorProposal.updateMany).not.toHaveBeenCalled();
    if (inbox.state !== "ready") throw new Error("expected a ready inbox");
    expect(inbox.proposals[0]!.viewedAt).toBe(PAST);
  });

  it("never stamps an answered proposal, whatever it was answered with", async () => {
    // All four endings share the top rank, so none of them can be dragged back
    // to viewed. A declined proposal that re-entered the live states would also
    // let the tutor who was told "no" pitch for this family again.
    db.tutorProposal.findMany.mockResolvedValue([
      row({ id: "p-booked", state: "booked" }),
      row({ id: "p-declined", state: "declined", declineReason: "The rate is more than we can pay" }),
      row({ id: "p-withdrawn", state: "withdrawn" }),
      row({ id: "p-expired", state: "expired" }),
    ]);

    await loadProposalInbox("u-s-1", NOW);

    expect(db.tutorProposal.updateMany).not.toHaveBeenCalled();
  });

  it("stamps only the unseen ones when a student is holding several", async () => {
    db.tutorProposal.findMany.mockResolvedValue([
      row({ id: "p-new" }),
      row({ id: "p-seen", state: "viewed", viewedAt: PAST }),
      row({ id: "p-answered", state: "replied", repliedAt: PAST }),
    ]);

    await loadProposalInbox("u-s-1", NOW);

    expect(stampedIds()).toEqual(["p-new"]);
  });

  it("still renders the page when the stamp itself cannot be written", async () => {
    // The read already proved the table is there, so a failure here is on the
    // write side. The only thing lost is the "opened" line on the tutor's
    // screen; blanking a page a parent is mid-decision on is not a trade.
    db.tutorProposal.findMany.mockResolvedValue([row()]);
    db.tutorProposal.updateMany.mockRejectedValue(Object.assign(new Error("no column"), { code: "42703" }));

    const inbox = await loadProposalInbox("u-s-1", NOW);

    expect(inbox.state).toBe("ready");
  });
});

describe("loadProposalInbox — what reaches the surface", () => {
  it("reads only through the request the signed-in student owns", async () => {
    // `TutorProposal` has no student column. The request is the only route to
    // one, which is what stops an id in a URL naming another family's proposal.
    db.tutorProposal.findMany.mockResolvedValue([]);

    await loadProposalInbox("u-s-1", NOW);

    expect(db.tutorProposal.findMany.mock.calls[0]![0].where).toEqual({
      request: { studentId: "u-s-1" },
    });
  });

  it("drops a row whose state is not one of the seven", async () => {
    // Only reachable by hand-editing past the CHECK constraint. Dropped rather
    // than defaulted to "sent": a defaulted row would offer a family a Book
    // button on a proposal nobody can honour.
    db.tutorProposal.findMany.mockResolvedValue([row({ id: "p-ok" }), row({ id: "p-odd", state: "pondering" })]);

    const inbox = await loadProposalInbox("u-s-1", NOW);

    if (inbox.state !== "ready") throw new Error("expected a ready inbox");
    expect(inbox.proposals.map((pitch) => pitch.id)).toEqual(["p-ok"]);
  });

  it("returns not-migrated rather than an empty list when the table is absent", async () => {
    // By code — 42P01 is "relation does not exist" as it arrives from Postgres.
    db.tutorProposal.findMany.mockRejectedValue(
      Object.assign(new Error("relation \"TutorProposal\" does not exist"), { code: "42P01" }),
    );

    await expect(loadProposalInbox("u-s-1", NOW)).resolves.toEqual({ state: "not-migrated" });
  });

  it("lets a database that is merely down keep throwing", async () => {
    // The distinction the whole degraded-honestly discipline rests on: a
    // missing table is a fact about this environment, a dead connection is a
    // fault, and rendering "no proposals" for the second one is a lie.
    db.tutorProposal.findMany.mockRejectedValue(Object.assign(new Error("ECONNREFUSED"), { code: "P1001" }));

    await expect(loadProposalInbox("u-s-1", NOW)).rejects.toThrow("ECONNREFUSED");
  });
});

describe("shapePitch", () => {
  it("converts the rate once, as a string", () => {
    // Decimal(12,2). This figure ends up on an invoice, and a rate that passes
    // through a float arrives already wrong.
    const pitch = shapePitch(row({ rate: { toString: () => "1200.00" } }) as never);

    expect(pitch.rate).toBe("1200.00");
  });

  it("carries no budget, even though the request has a band", () => {
    // Point 3. `demandHandoff` sends this field to `Lead.value`, a Decimal.
    const pitch = shapePitch(row() as never);

    expect(pitch.request.budget).toBeNull();
    expect(pitch.request.subject).toBe("Maths AA HL");
    expect(pitch.request.city).toBe("Gurgaon");
    // No language column on `StudentRequest`. Null, not "English".
    expect(pitch.request.language).toBeNull();
  });

  it("calls an open request open to others, because the feed already is", () => {
    // `requestFeed` shows every open request to every matching verified tutor,
    // so the verb has nothing left to grant and the surface says so rather
    // than offering a button that would write nothing.
    expect(shapePitch(row() as never).request.openToOthers).toBe(true);
    expect(shapePitch(row({ request: { status: "matched" } }) as never).request.openToOthers).toBe(false);
  });

  it("reports a matched request as booked, and guesses no other outcome", () => {
    const matched = shapePitch(row({ request: { status: "matched" } }) as never);
    expect(matched.request.state).toBe("matched");
    expect(matched.request.outcome).toBe("booked");

    // `found-elsewhere` and `withdrawn` are closures nothing writes on this
    // path, so a closed request carries no invented reason for being closed.
    const closed = shapePitch(row({ request: { status: "closed" } }) as never);
    expect(closed.request.state).toBe("closed");
    expect(closed.request.outcome).toBeNull();
  });

  it("fails shut on a status it does not recognise", () => {
    // Open would offer a Book button on a request that no longer exists, and
    // the booking would be refused after the tap rather than before it.
    expect(shapePitch(row({ request: { status: "pending-review" } }) as never).request.state).toBe("closed");
  });
});

describe("liveProposals", () => {
  it("counts the ones still waiting on the student and nothing else", () => {
    const pitches = [
      shapePitch(row({ id: "a", state: "sent" }) as never),
      shapePitch(row({ id: "b", state: "viewed" }) as never),
      shapePitch(row({ id: "c", state: "replied" }) as never),
      shapePitch(row({ id: "d", state: "booked" }) as never),
      shapePitch(row({ id: "e", state: "declined" }) as never),
    ];

    expect(liveProposals(pitches, NOW.getTime()).map((pitch) => pitch.id)).toEqual(["a", "b", "c"]);
  });
});
