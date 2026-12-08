"use server";

import { z } from "zod";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { sharedLimit } from "@/lib/rate-limit-shared";

import { ingestLead } from "./ingest";

/**
 * Put a demo the visitor just requested on the demand desk, owned and clocked.
 *
 * The booking modal posts to the Express backend, which writes the
 * `DemoRequest` but cannot reach `ingestLead` (see `./demo-intake.ts`). The
 * modal hands the new request's id here straight after, so the ask is routed
 * through the same intake as every other public form within the same click.
 *
 * A server action is a public POST endpoint, so nothing about the argument is
 * trusted: the request must belong to the signed-in student, and an id that
 * does not is answered exactly like one that does not exist. Never throws —
 * the family has already been told their request was sent.
 */

const inputSchema = z.object({
  requestId: z
    .string({ message: "A demo request id is required." })
    .trim()
    .min(1, { message: "A demo request id is required." })
    .max(64, { message: "That demo request id is too long." }),
  sourcePage: z
    .string({ message: "The source page must be text." })
    .trim()
    .max(300, { message: "The source page is too long." })
    .nullish(),
});

/** Generous: one per booking, and a family books a handful at most. */
const tooMany = sharedLimit("demo-lead", 20, 60 * 60_000);

export async function recordDemoRequestLead(input: {
  requestId: string;
  sourcePage?: string | null;
}): Promise<{ ok: boolean }> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false };

  try {
    const user = await getServerUser();
    if (!user?.id || (await tooMany(user.id))) return { ok: false };

    const request = await prisma.demoRequest.findFirst({
      where: { id: parsed.data.requestId, studentId: user.id },
      select: { id: true, subject: true },
    });
    if (!request) return { ok: false };

    const lead = await ingestLead({
      sourceType: "DemoRequest",
      sourceId: request.id,
      source: parsed.data.sourcePage || null,
      subject: request.subject,
    });
    return { ok: Boolean(lead.leadId) };
  } catch {
    return { ok: false };
  }
}
