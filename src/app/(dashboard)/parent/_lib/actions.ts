"use server";

import { z } from "zod";

import { getServerUser } from "@/lib/auth/server";
import { dispatchEvent } from "@/lib/notifications/event";
import { notifyUsers } from "@/lib/notify/user";
import { perKeyLimit } from "@/lib/rate-limit";

import { postParentMessage } from "./parent-threads";
import { PARENT_MESSAGE_MAX } from "./thread-rules";

const tooMany = perKeyLimit(30, 10 * 60_000);

const schema = z.object({
  side: z.enum(["parent", "tutor"], { message: "Say whether you are writing as the parent or the tutor." }),
  with: z
    .string({ message: "Choose who to write to." })
    .trim()
    .min(1, { message: "Choose who to write to." })
    .max(64, { message: "That person could not be found." }),
  child: z
    .string({ message: "Choose which child this is about." })
    .trim()
    .min(1, { message: "Choose which child this is about." })
    .max(64, { message: "That child could not be found." }),
  body: z
    .string({ message: "Write a message first." })
    .trim()
    .min(1, { message: "Write a message first." })
    .max(PARENT_MESSAGE_MAX, { message: `Keep a message under ${PARENT_MESSAGE_MAX} characters.` }),
});

export type ParentMessageResult = { ok: true } | { ok: false; error: string };

/**
 * A parent writing to their child's tutor, or the tutor answering. Who may
 * write to whom is decided in `postParentMessage`, from the family grant and
 * the class history, never from what the form claims.
 */
export async function sendParentMessageAction(form: FormData): Promise<ParentMessageResult> {
  const user = await getServerUser();
  if (!user) return { ok: false, error: "Sign in again to send this message." };

  const parsed = schema.safeParse({
    side: form.get("side"),
    with: form.get("with"),
    child: form.get("child"),
    body: form.get("body"),
  });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the message and try again." };
  if (tooMany(user.id)) return { ok: false, error: "That is a lot of messages in a few minutes. Wait a little, then send again." };

  const { side, with: otherId, child, body } = parsed.data;
  // Tutors answer through this same action (`side: "tutor"`), so the role gate
  // is on the side, not the action: a tutor account never writes as a parent.
  if (side === "parent" && user.accountType === "tutor") {
    return { ok: false, error: "Sign in with your parent account to write as a parent." };
  }
  const sent = await postParentMessage({ senderId: user.id, side, otherId, childId: child, body, now: new Date() });
  if (!sent.ok) return sent;

  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  await notifyUsers(
    {
      kind: "message.parent",
      title: side === "parent" ? `${name || "A parent"} sent you a message` : `${name || "Your child's tutor"} replied`,
      body: body.length > 140 ? `${body.slice(0, 139)}…` : body,
      href: side === "parent" ? "/tutor/messages/?tab=parents" : `/parent/?child=${encodeURIComponent(sent.childId)}`,
      priority: "normal",
      subjectType: "Message",
      subjectId: sent.messageId,
    },
    [otherId],
  );
  dispatchEvent({
    type: "message.parent",
    subjectType: "Message",
    subjectId: sent.messageId,
    payload: { userIds: [user.id, otherId] },
  }).catch(() => {});
  return { ok: true };
}
