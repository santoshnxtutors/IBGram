import "server-only";

import { prisma } from "@/lib/db";

import { isBlank, type Writing } from "./writing";

export type WritingRow = { topic: string; section: string; place: string; part: string; ask: string | null; text: string; said: string | null; updatedAt: Date };

/** Everything a student wrote in one course's rooms, the latest first; null when it cannot be read, so an empty box is never shown over saved words. */
export async function writingOf(userId: string, productId: string): Promise<WritingRow[] | null> {
  try {
    return await prisma.resWriting.findMany({
      where: { userId, productId },
      orderBy: { updatedAt: "desc" },
      select: { topic: true, section: true, place: true, part: true, ask: true, text: true, said: true, updatedAt: true },
    });
  } catch {
    return null;
  }
}

type At = { userId: string; productId: string; topic: string; section: string; place: string };

/** Keep one piece of writing; an empty one is taken away. The caller has checked that the place is the student's to open. */
export async function saveWriting(at: At, about: { part: string; ask: string | null }, w: Writing): Promise<void> {
  if (isBlank(w)) {
    await prisma.resWriting.deleteMany({ where: at });
    return;
  }
  const data = { ...about, text: w.text, said: w.said };
  await prisma.resWriting.upsert({ where: { userId_productId_topic_section_place: at }, create: { ...at, ...data }, update: data });
}
