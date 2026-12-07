import { getServerUser } from "@/lib/auth/server";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { prisma } from "@/lib/db";
import { isMissingColumnError, isMissingTableError } from "@/lib/db-errors";

export const dynamic = "force-dynamic";

/** The signed-in tutor's unread in-app notifications, for the shell's Messages badge. */
export async function GET() {
  const user = await getServerUser();
  if (!user || user.accountType !== "tutor") return jsonNoStore({ error: "Not allowed." }, { status: 403 });

  try {
    const unread = await prisma.notification.count({ where: { userId: user.id, readAt: null } });
    return jsonNoStore({ unread });
  } catch (caught) {
    if (isMissingTableError(caught) || isMissingColumnError(caught)) return jsonNoStore({ unread: 0 });
    throw caught;
  }
}
