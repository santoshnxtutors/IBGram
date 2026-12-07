import { beforeEach, describe, expect, it, vi } from "vitest";

import { DOORS_OPEN_MINUTES_BEFORE, GRACE_MINUTES_AFTER } from "@/lib/studio/tokens";

import { JOIN_SHAPE } from "../join-shape";

/**
 * The wall's "Join visibly" — the half of Phase 11's "a one-click join or
 * invisible observe" that `watch-action.test.ts` does not cover.
 *
 * The room already knows what a visible staff seat may do: `decideJoin` grants
 * it `canPublish` and never `canModerate`, and `privacy.test.ts` asserts both.
 * What is asserted here is the door into that seat, and five things about it
 * that no test of the room can see:
 *
 *   1. it is gated on `studio.moderate`, not `classroom.watch` — a visible
 *      seat puts an adult's voice into a child's lesson, which is reaching into
 *      it, not watching it — and the gate is answered before anything else;
 *   2. it needs a reason, checked against the same number the panel shows;
 *   3. the seat and the audit entry are written in one transaction, under a
 *      verb of their own;
 *   4. an operator who was watching invisibly comes out into the open, and
 *      nobody is ever moved the other way;
 *   5. the cutover owner is refused BEFORE the transaction, not inside it.
 */

const h = vi.hoisted(() => ({
  can: vi.fn(),
  getStaffContext: vi.fn(),
  mutate: vi.fn(),
  addStudioObserver: vi.fn(),
  revalidatePath: vi.fn(),
  promote: vi.fn(),
}));

/** The transaction `mutate` opens. Its identity is what point 3 checks. */
const TX = { studioParticipant: { updateMany: h.promote } };

vi.mock("next/cache", () => ({ revalidatePath: h.revalidatePath }));
vi.mock("@/lib/db", () => ({ prisma: {} }));

vi.mock("@/app/admin/_lib/access", () => ({
  can: h.can,
  getStaffContext: h.getStaffContext,
  isUnmigratedSchemaError: () => false,
}));

vi.mock("@/app/admin/_lib/audit", () => ({
  mutate: h.mutate,
  AuditRequiredError: class extends Error {},
}));

vi.mock("@/lib/studio/provision", () => ({ addStudioObserver: h.addStudioObserver }));

// Moderation's own imports. A join reaches neither the SFU nor the board.
vi.mock("@/lib/studio/provider", () => ({
  getProvider: vi.fn(),
  readProviderConfig: () => null,
}));

const { joinStudioRoomAction } = await import("../moderation-actions");

const REASON = "Tutor is 12 minutes late; telling the student we are on it.";

const join = (input: Partial<{ roomId: string; reason: string }> = {}) =>
  joinStudioRoomAction({ roomId: "room-1", reason: REASON, ...input });

/** Nothing reached the room: no seat, no audit entry, no promotion. */
function expectNothingWritten() {
  expect(h.mutate).not.toHaveBeenCalled();
  expect(h.addStudioObserver).not.toHaveBeenCalled();
  expect(h.promote).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getStaffContext.mockResolvedValue({ userId: "staff-1", username: "ops", level: "owner" });
  h.can.mockResolvedValue(true);
  h.addStudioObserver.mockResolvedValue({ ok: true, sessionId: "sess-1" });
  h.promote.mockResolvedValue({ count: 0 });
  // Runs the body, like the real one. A stub returning a value would let the
  // seat be written outside the transaction and still pass.
  h.mutate.mockImplementation(async (input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(TX),
  );
});

describe("a granted join", () => {
  it("sends the operator to the class, not to the room", async () => {
    // `/studio` is keyed by session id and the wall by room id. The session id
    // comes off the row `addStudioObserver` verified, never from the browser.
    expect(await join()).toEqual({ ok: true, href: "/studio/sess-1/" });
  });

  it("takes a visible seat, in the transaction the audit entry is written in", async () => {
    await join();

    expect(h.addStudioObserver).toHaveBeenCalledWith("room-1", "staff-1", { invisible: false }, TX);

    const audit = h.mutate.mock.calls[0][0] as {
      action: string;
      entityType: string;
      entityId: string;
      reason: string;
    };
    // Its own verb, not `studio.observe`: "watched" and "stepped in" are
    // different facts about a family's lesson, and the trail must say which.
    expect(audit.action).toBe("studio.join");
    expect(audit.entityType).toBe("StudioRoom");
    expect(audit.entityId).toBe("room-1");
    expect(audit.reason).toBe(REASON);
  });

  it("brings an invisible watcher out into the open", async () => {
    /**
     * Point 4. `addStudioObserver` skips an existing row so a second press
     * cannot reset an attendance record, which means it cannot change one
     * either. Without the promotion, somebody who had pressed "Watch
     * invisibly" first would be sent back in hidden and unable to speak by a
     * button that says "visibly".
     *
     * Asserted exactly, because the direction is the rule: the room has
     * already seen a visible seat, so nothing here may ever hide one again.
     */
    await join();
    expect(h.promote).toHaveBeenCalledTimes(1);
    expect(h.promote).toHaveBeenCalledWith({
      where: { roomId: "room-1", userId: "staff-1", invisible: true },
      data: { invisible: false },
    });
  });

  it("revalidates the wall, whose observer count drops when a watcher steps in", async () => {
    await join();
    expect(h.revalidatePath).toHaveBeenCalledWith("/admin/studio");
  });
});

describe("a refused join", () => {
  it("names the window, from the same constants the room applies", async () => {
    /**
     * Built from `DOORS_OPEN_MINUTES_BEFORE` and `GRACE_MINUTES_AFTER` rather
     * than typed out, so the day the window moves the sentence moves with it
     * instead of describing a rule that no longer exists.
     */
    h.addStudioObserver.mockResolvedValue({ ok: false, reason: "closed" });

    const result = await join();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain(`${DOORS_OPEN_MINUTES_BEFORE} minutes before`);
    expect(result.message).toContain(`${GRACE_MINUTES_AFTER} minutes after`);
  });

  it("promotes nobody and leaves the wall alone when the door is shut", async () => {
    h.addStudioObserver.mockResolvedValue({ ok: false, reason: "no-room" });

    expect(await join()).toEqual({
      ok: false,
      message: "That classroom no longer exists, so there is nothing to join.",
    });
    expect(h.promote).not.toHaveBeenCalled();
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("the gate", () => {
  it("is studio.moderate, re-read inside the action", async () => {
    /**
     * Point 1. Somebody who holds only `classroom.watch` can see this wall and
     * replay this action with any room id they like, so holding the page is
     * not holding the right.
     */
    h.can.mockResolvedValue(false);

    const result = await join();
    expect(result.ok).toBe(false);
    expect(h.can).toHaveBeenCalledWith("studio.moderate");
    expectNothingWritten();
  });

  it("is answered before the reason, so a refusal says nothing about the form", async () => {
    // Somebody without the capability gets the same sentence whatever they
    // sent. Answering "too short" first would tell them they are one sentence
    // away from a working endpoint.
    h.can.mockResolvedValue(false);

    const result = await join({ reason: "" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("permission");
  });

  it("refuses an expired session without writing anything", async () => {
    h.getStaffContext.mockResolvedValue(null);
    expect(await join()).toEqual({ ok: false, message: "Your session has expired. Sign in again." });
    expectNothingWritten();
  });
});

describe("the reason", () => {
  it("is required, at exactly the length the panel shows", async () => {
    /**
     * Point 2. The panel greys its button out below `JOIN_SHAPE.minReasonLength`,
     * and the same number refuses a direct call, because a form check is a
     * suggestion that a replayed request declines.
     */
    const short = await join({ reason: "x".repeat(JOIN_SHAPE.minReasonLength - 1) });
    expect(short.ok).toBe(false);
    if (short.ok) return;
    expect(short.message).toContain(`${JOIN_SHAPE.minReasonLength} characters`);
    expectNothingWritten();

    // And no higher: the panel lights its button at this length, and a server
    // that wanted more would refuse a button it had just told them to press.
    expect((await join({ reason: "x".repeat(JOIN_SHAPE.minReasonLength) })).ok).toBe(true);
  });

  it("is recorded trimmed, so the trail holds what was said and not the padding", async () => {
    await join({ reason: `   ${REASON}   ` });
    expect((h.mutate.mock.calls[0][0] as { reason: string }).reason).toBe(REASON);
  });
});

describe("the cutover owner", () => {
  it("is told why, before a transaction is ever opened", async () => {
    /**
     * Point 5. The `env:` owner has no `User` row, so the seat's foreign key
     * fails. `addStudioObserver` catches that and says "no-user" — but inside
     * `mutate`'s transaction Postgres has already aborted by then, the audit
     * insert after it fails too, and the operator would see a thrown error
     * instead of a sentence about their own staff record.
     */
    h.getStaffContext.mockResolvedValue({ userId: "env:owner", username: "owner", level: "owner" });

    const result = await join();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("not linked to a user account");
    expectNothingWritten();
  });
});
