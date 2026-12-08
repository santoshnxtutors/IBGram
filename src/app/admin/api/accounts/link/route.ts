import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { openConversation, displayName } from "@/lib/chat/service";
import { sendTemplatedEmail } from "@/lib/email-templates/send";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs } from "../../../_lib/audit";
import { inTerritory } from "../../../_lib/record-scope";

export const dynamic = "force-dynamic";

const schema = z.object({
  studentId: z.string({ message: "Pick a student." }).trim().min(1, "Pick a student."),
  tutorId: z.string({ message: "Pick a tutor." }).trim().min(1, "Pick a tutor."),
  notify: z.boolean().optional().default(true),
});

/**
 * Permanently pairs a student with a tutor: opens the chat thread and marks it
 * `permanent`, the same state a paid booking produces. Both sides are emailed.
 */
export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("students.edit");
  if (isResponse(ctx)) return ctx;

  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid pairing." }, { status: 400 });
  const { studentId, tutorId, notify } = parsed.data;

  if (studentId === tutorId) return jsonNoStore({ error: "Pick two different people." }, { status: 400 });
  // Either side's place puts the pair in territory.
  if (!(await inTerritory(ctx, "account", studentId)) && !(await inTerritory(ctx, "account", tutorId))) {
    return jsonNoStore({ error: "Not found." }, { status: 404 });
  }

  const [student, tutor] = await Promise.all([
    prisma.user.findFirst({ where: { id: studentId, deletedAt: null }, select: { id: true, email: true, firstName: true, lastName: true, accountType: true } }),
    prisma.user.findFirst({ where: { id: tutorId, deletedAt: null }, select: { id: true, email: true, firstName: true, lastName: true, accountType: true } }),
  ]);

  if (student?.accountType !== "student") return jsonNoStore({ error: "That student account was not found." }, { status: 404 });
  if (tutor?.accountType !== "tutor") return jsonNoStore({ error: "That tutor account was not found." }, { status: 404 });

  // The pairing runs inside the audit transaction: the conversation and the
  // row that says who opened it commit together or not at all.
  const conversation = await mutateAs(ctx, {
    action: "account.link",
    entityType: "Conversation",
    entityId: (row: { id: string }) => row.id,
    metadata: { studentId: student.id, tutorId: tutor.id, notify },
    run: (tx) => openConversation(student.id, tutor.id, true, tx),
  });

  if (notify) {
    // `access.granted` is not transactional: a pairing notice is a nudge, so
    // the ceilings and the kill switch should hold it back like any other.
    await Promise.all([
      sendTemplatedEmail({
        eventType: "access.granted",
        templateKey: "chat.unlocked",
        to: student.email,
        variables: { recipientName: displayName(student), otherPartyName: displayName(tutor), viewerRole: "student", amount: "your booking" },
      }),
      sendTemplatedEmail({
        eventType: "access.granted",
        templateKey: "chat.unlocked",
        to: tutor.email,
        variables: { recipientName: displayName(tutor), otherPartyName: displayName(student), viewerRole: "tutor", amount: "their booking" },
      }),
    ]);
  }

  return jsonNoStore({ ok: true, conversationId: conversation.id });
}
