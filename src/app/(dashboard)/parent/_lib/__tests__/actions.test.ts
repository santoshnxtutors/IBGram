/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The compose box on /parent and the tutor's Parents tab: signed in, checked
 * in words, limited, and the other side told in-app where to answer.
 */

const h = vi.hoisted(() => ({
  user: { id: "par-1", firstName: "Neha", lastName: "Mehta" } as { id: string; firstName: string | null; lastName: string | null } | null,
  post: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: async () => h.user }));
vi.mock("@/lib/notify/user", () => ({ notifyUsers: h.notify }));
vi.mock("../parent-threads", () => ({ postParentMessage: h.post }));

const { sendParentMessageAction } = await import("../actions");

function form(over: Record<string, string> = {}): FormData {
  const f = new FormData();
  for (const [key, value] of Object.entries({ side: "parent", with: "tut-u", child: "stu-1", body: "Is Thursday still on?", ...over })) {
    f.set(key, value);
  }
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.user = { id: "par-1", firstName: "Neha", lastName: "Mehta" };
  h.post.mockResolvedValue({ ok: true, messageId: "msg-1", childId: "stu-1" });
});

describe("sendParentMessageAction", () => {
  it("sends as the signed-in user and tells the tutor where to answer", async () => {
    expect(await sendParentMessageAction(form())).toEqual({ ok: true });
    expect(h.post).toHaveBeenCalledWith(
      expect.objectContaining({ senderId: "par-1", side: "parent", otherId: "tut-u", childId: "stu-1", body: "Is Thursday still on?" }),
    );
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "message.parent",
        title: "Neha Mehta sent you a message",
        href: "/tutor/messages/?tab=parents",
        subjectType: "Message",
        subjectId: "msg-1",
      }),
      ["tut-u"],
    );
  });

  it("points a parent at their child's page when the tutor replies", async () => {
    h.user = { id: "tut-u", firstName: "Priya", lastName: null };
    await sendParentMessageAction(form({ side: "tutor", with: "par-1" }));
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Priya replied", href: "/parent/?child=stu-1" }),
      ["par-1"],
    );
  });

  it("says what is wrong in words, and sends nothing", async () => {
    expect(await sendParentMessageAction(form({ body: "   " }))).toEqual({ ok: false, error: "Write a message first." });
    expect(await sendParentMessageAction(form({ body: "x".repeat(4001) }))).toEqual({
      ok: false,
      error: "Keep a message under 4000 characters.",
    });
    expect(await sendParentMessageAction(form({ side: "staff" }))).toEqual({
      ok: false,
      error: "Say whether you are writing as the parent or the tutor.",
    });
    h.user = null;
    expect(await sendParentMessageAction(form())).toEqual({ ok: false, error: "Sign in again to send this message." });
    expect(h.post).not.toHaveBeenCalled();
  });

  it("passes a refusal through and notifies nobody", async () => {
    h.post.mockResolvedValue({ ok: false, error: "You cannot message this person about this child." });
    expect(await sendParentMessageAction(form())).toEqual({ ok: false, error: "You cannot message this person about this child." });
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("slows down a burst from one account", async () => {
    h.user = { id: "burst-user", firstName: null, lastName: null };
    const answers = [];
    for (let i = 0; i < 31; i++) answers.push(await sendParentMessageAction(form()));
    expect(answers.slice(0, 30).every((answer) => answer.ok)).toBe(true);
    expect(answers[30]).toEqual({ ok: false, error: "That is a lot of messages in a few minutes. Wait a little, then send again." });
  });
});
