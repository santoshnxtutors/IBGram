import { beforeEach, describe, expect, it, vi } from "vitest";

import { DOORS_OPEN_MINUTES_BEFORE, GRACE_MINUTES_AFTER } from "@/lib/studio/tokens";

/**
 * The console's Watch button — the wiring that made the staff-observer path
 * reachable at all.
 *
 * `addStudioObserver` had no caller anywhere in the repo, so everything built
 * on top of it was dead: the `grant.invisible` `AccessLog` write in `join.ts`,
 * the lobby's rule that an observer never knocks, `canPublish: false` for an
 * invisible grant, and the wall's own observer count. The rules it leans on
 * are tested where they live — `observer.test.ts` for the write,
 * `tokens.test.ts` for who may enter. What is asserted here is the wiring, and
 * specifically the five things that are invisible from both:
 *
 *   1. the capability is re-read inside the action, because a server action is
 *      an HTTP request anybody who ever loaded the page can replay with
 *      whatever `roomId` they like;
 *   2. the observer row is written INSIDE `mutate`'s transaction, so a grant
 *      whose audit entry fails to write is a grant that never happened;
 *   3. `invisible` is not taken from the payload — a visible staff member in a
 *      lesson is a different act with a different effect on the people in it;
 *   4. the redirect goes to the CLASS the room belongs to, and a refusal goes
 *      back to the wall with a sentence rather than into a broken classroom;
 *   5. the cutover owner is refused BEFORE the transaction, not inside it.
 */

const h = vi.hoisted(() => ({
  requireCapability: vi.fn(),
  mutate: vi.fn(),
  addStudioObserver: vi.fn(),
  revalidatePath: vi.fn(),
}));

/** A sentinel transaction client: identity is all this test needs from it. */
const TX = { marker: "the-transaction" };

class Redirected extends Error {
  constructor(readonly url: string) {
    super(`NEXT_REDIRECT ${url}`);
  }
}

vi.mock("next/cache", () => ({ revalidatePath: h.revalidatePath }));

vi.mock("next/navigation", () => ({
  // Thrown, like the real one: the code after a redirect must not run, and a
  // mock that merely records the call would let this action fall through to
  // its second redirect with no session id.
  redirect: (url: string) => {
    throw new Redirected(url);
  },
}));

vi.mock("@/app/admin/_lib/access", () => ({ requireCapability: h.requireCapability }));
vi.mock("@/app/admin/_lib/audit", () => ({ mutate: h.mutate }));
vi.mock("@/lib/studio/provision", () => ({ addStudioObserver: h.addStudioObserver }));

const { watchStudioRoomAction } = await import("../watch-actions");

/** The action redirects on every path, so every call ends in a thrown URL. */
async function press(roomId: string): Promise<string> {
  const form = new FormData();
  form.set("roomId", roomId);
  try {
    await watchStudioRoomAction(form);
  } catch (error) {
    if (error instanceof Redirected) return error.url;
    throw error;
  }
  throw new Error("the action returned without redirecting anywhere");
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireCapability.mockResolvedValue({ userId: "staff-user", username: "ops", level: "ops" });
  h.addStudioObserver.mockResolvedValue({ ok: true, sessionId: "sess-1" });
  // The real `mutate` runs the body inside a transaction and writes the audit
  // row in the same one. Running the callback is what makes point 2 above
  // observable; a stub that returned a value would pass with no transaction.
  h.mutate.mockImplementation(async (input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run(TX),
  );
});

describe("a granted watch", () => {
  it("sends the operator to the class, not to the room", async () => {
    // `/studio` is keyed by session id; the wall is keyed by room id. The
    // session id comes back from the row `addStudioObserver` verified, so the
    // two cannot be mismatched by anything the browser sent.
    expect(await press("room-1")).toBe("/studio/sess-1/");
  });

  it("joins invisibly, and not because the form asked it to", async () => {
    await press("room-1");
    expect(h.addStudioObserver).toHaveBeenCalledWith(
      "room-1",
      "staff-user",
      { invisible: true },
      TX,
    );
  });

  it("writes the row and the audit entry in one transaction", async () => {
    /**
     * Point 2. `join.ts` logs an observer when they ARRIVE; somebody who is
     * granted a seat and never opens the page would otherwise leave no trace
     * of having decided to watch a particular family's lesson. Invisible to
     * the room, never invisible to the audit — including when it comes to
     * nothing.
     */
    await press("room-1");

    const audit = h.mutate.mock.calls[0][0] as { action: string; entityType: string; entityId: string };
    expect(audit.action).toBe("studio.observe");
    expect(audit.entityType).toBe("StudioRoom");
    expect(audit.entityId).toBe("room-1");
    // The write went through the transaction `mutate` opened, not around it.
    expect(h.addStudioObserver.mock.calls[0][3]).toBe(TX);
  });

  it("revalidates the wall, so the observer count beside that row is right", async () => {
    await press("room-1");
    expect(h.revalidatePath).toHaveBeenCalledWith("/admin/studio");
  });
});

describe("a refused watch", () => {
  it("goes back to the wall with the reason, never into a classroom", async () => {
    h.addStudioObserver.mockResolvedValue({ ok: false, reason: "closed" });

    const url = await press("room-1");
    expect(url.startsWith("/admin/studio/?watch=")).toBe(true);
    expect(url).not.toContain("/studio/sess");
    /**
     * The sentence an operator can act on: what the window actually is. Built
     * from the constants the room applies, so the day the window moves the
     * sentence moves with it instead of describing a rule that no longer
     * exists.
     */
    expect(decodeURIComponent(url)).toContain(`${DOORS_OPEN_MINUTES_BEFORE} minutes before`);
    expect(decodeURIComponent(url)).toContain(`${GRACE_MINUTES_AFTER} minutes after`);
  });

  it("will not hide somebody the room has already seen, and says so on the wall", async () => {
    /**
     * They pressed "Join visibly…" earlier, and `addStudioObserver` will not
     * call their visible seat an invisible watch. Taking the success path
     * anyway would send them into the class seen and able to speak, from a
     * button that says "invisibly".
     */
    h.addStudioObserver.mockResolvedValue({ ok: false, reason: "already-visible" });

    const url = await press("room-1");
    expect(url.startsWith("/admin/studio/?watch=")).toBe(true);
    expect(decodeURIComponent(url)).toContain("cannot watch it invisibly");
  });

  it("does not revalidate, because nothing on the wall changed", async () => {
    h.addStudioObserver.mockResolvedValue({ ok: false, reason: "no-room" });
    await press("room-1");
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("the gate", () => {
  it("is re-read inside the action, and nothing is written when it refuses", async () => {
    /**
     * Point 1. `requireCapability` answers a 404 rather than a 403 — a 403
     * confirms the endpoint exists — so it throws here, and the assertion that
     * matters is what did NOT happen: no transaction, no participant row.
     */
    h.requireCapability.mockRejectedValue(new Error("NEXT_NOT_FOUND"));

    const form = new FormData();
    form.set("roomId", "room-1");
    await expect(watchStudioRoomAction(form)).rejects.toThrow("NEXT_NOT_FOUND");

    expect(h.requireCapability).toHaveBeenCalledWith("classroom.watch");
    expect(h.mutate).not.toHaveBeenCalled();
    expect(h.addStudioObserver).not.toHaveBeenCalled();
  });
});

describe("the cutover owner", () => {
  it("is told why, before a transaction is ever opened", async () => {
    /**
     * Point 5. The `env:` owner has no `User` row, so the seat's foreign key
     * fails for a real person pressing a real button. `addStudioObserver`
     * catches that and says "no-user" — but inside `mutate`'s transaction
     * Postgres has already aborted by then, the audit insert after it fails
     * too, and the operator would see a thrown error. The sentence names
     * their own staff record, because "the classroom could not be opened"
     * would send them looking at LiveKit for it.
     */
    h.requireCapability.mockResolvedValue({ userId: "env:owner", username: "owner", level: "owner" });

    expect(decodeURIComponent(await press("room-1"))).toContain("not linked to a user account");
    expect(h.mutate).not.toHaveBeenCalled();
    expect(h.addStudioObserver).not.toHaveBeenCalled();
  });
});
