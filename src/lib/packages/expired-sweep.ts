import "server-only";

import { prisma } from "@/lib/db";
import { dispatchEvent } from "@/lib/notifications/event";

export async function sweepExpiredPackages(now: Date): Promise<{ dispatched: number }> {
  const expired = await prisma.tuitionPackage.findMany({
    where: { status: "active", expiresAt: { lt: now } },
    select: {
      id: true,
      studentId: true,
      student: { select: { id: true } },
      tutor: { select: { userId: true } },
    },
    take: 100,
  });

  if (expired.length === 0) return { dispatched: 0 };

  await prisma.tuitionPackage.updateMany({
    where: { id: { in: expired.map((p) => p.id) }, status: "active" },
    data: { status: "expired" },
  });

  let dispatched = 0;
  for (const pkg of expired) {
    const userIds = [pkg.studentId, pkg.tutor?.userId].filter(Boolean) as string[];
    if (userIds.length === 0) continue;
    await dispatchEvent({
      type: "package.expired",
      subjectType: "TuitionPackage",
      subjectId: pkg.id,
      payload: { userIds },
    });
    dispatched++;
  }

  return { dispatched };
}
