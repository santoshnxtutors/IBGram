import "server-only";

import { prisma } from "@/lib/db";

import { cleanRemark, isEmpty, type Remark } from "./remarks";

export type RemarkRow = Remark & { questionId: string; updatedAt: Date };

/** A student's remarks in one course, the latest first. They are an extra: a course still opens when they cannot be read. */
export async function remarksOf(userId: string, productId: string): Promise<RemarkRow[]> {
  try {
    const rows = await prisma.resRemark.findMany({
      where: { userId, question: { productId } },
      orderBy: { updatedAt: "desc" },
      select: { questionId: true, feel: true, whys: true, note: true, updatedAt: true },
    });
    return rows.map((r) => ({ questionId: r.questionId, updatedAt: r.updatedAt, ...(cleanRemark(r) ?? { feel: null, whys: [], note: null }) }));
  } catch {
    return [];
  }
}

/** Write one remark; an empty one is taken away. The caller has checked that the question is the student's to open. */
export async function saveRemark(userId: string, questionId: string, remark: Remark): Promise<void> {
  if (isEmpty(remark)) {
    await prisma.resRemark.deleteMany({ where: { userId, questionId } });
    return;
  }
  await prisma.resRemark.upsert({ where: { userId_questionId: { userId, questionId } }, create: { userId, questionId, ...remark }, update: remark });
}
