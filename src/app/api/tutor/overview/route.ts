import { prisma } from "@/lib/db";
import { getServerUser } from "@/lib/auth/server";
import { jsonNoStore } from "@/lib/cache/revalidation";

export const dynamic = "force-dynamic";

/**
 * Everything the tutor dashboard shows that is not already reachable from the
 * bookings/chat APIs: public-profile state, review totals (and the review
 * collection link), and paid earnings. All of it real rows — no placeholders.
 */
export async function GET() {
  const user = await getServerUser();
  if (!user || user.accountType !== "tutor") return jsonNoStore({ error: "Not allowed." }, { status: 403 });

  const tutor = await prisma.tutor.findFirst({
    where: { userId: user.id, deletedAt: null },
    select: {
      id: true,
      slug: true,
      displayName: true,
      status: true,
      approved: true,
      verified: true,
      rating: true,
      reviewCount: true,
      currency: true,
      hourlyRate: true,
      avatarUrl: true,
      headline: true,
    },
  });
  if (!tutor) return jsonNoStore({ tutor: null });

  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);

  const [reviews, agg, paidAll, paidMonth, payoutRows, recentPayments] = await Promise.all([
    prisma.tutorReview.findMany({
      where: { tutorId: tutor.id },
      orderBy: [{ createdAt: "desc" }],
      take: 100,
      select: {
        id: true,
        authorName: true,
        authorRole: true,
        location: true,
        rating: true,
        quote: true,
        status: true,
        featured: true,
        createdAt: true,
      },
    }),
    prisma.tutorReview.aggregate({
      where: { tutorId: tutor.id, status: "published" },
      _avg: { rating: true },
      _count: { _all: true },
    }),
    prisma.payment.aggregate({ where: { tutorId: tutor.id, status: "paid" }, _sum: { amount: true } }),
    prisma.payment.aggregate({
      where: { tutorId: tutor.id, status: "paid", paidAt: { gte: monthStart } },
      _sum: { amount: true },
    }),
    /**
     * This tutor's approved and paid statements.
     *
     * Drafts are excluded on purpose: a draft is a figure still being checked,
     * and showing it to the tutor as owed is a promise nobody has made. It
     * also degrades rather than throwing — an environment without the Phase 5
     * tables must still render the rest of the dashboard.
     */
    prisma.payout
      .findMany({
        where: { tutorId: tutor.id, status: { in: ["approved", "paid"] } },
        orderBy: [{ periodEnd: "desc" }],
        take: 24,
        select: {
          id: true,
          periodStart: true,
          periodEnd: true,
          grossAmount: true,
          commission: true,
          netAmount: true,
          currency: true,
          sessionCount: true,
          status: true,
          reference: true,
          paidAt: true,
        },
      })
      .catch(() => []),
    prisma.payment.findMany({
      where: { tutorId: tutor.id, status: "paid" },
      orderBy: [{ paidAt: "desc" }],
      take: 10,
      select: { id: true, orderId: true, amount: true, currency: true, customerName: true, paidAt: true, note: true },
    }),
  ]);

  const publishedCount = agg._count._all;

  return jsonNoStore({
    tutor: {
      id: tutor.id,
      slug: tutor.slug,
      displayName: tutor.displayName,
      headline: tutor.headline,
      avatarUrl: tutor.avatarUrl,
      verified: tutor.verified,
      approved: tutor.approved,
      /** Paused = the tutor hid their own profile; it leaves every public page. */
      hidden: tutor.status === "paused",
      /** "live" once an admin approved it and it is not hidden. */
      publicState: !tutor.approved ? "pending" : tutor.status === "active" ? "live" : tutor.status === "paused" ? "hidden" : "offline",
      currency: tutor.currency,
      hourlyRate: tutor.hourlyRate === null ? null : Number(tutor.hourlyRate),
    },
    reviews: {
      // Published rows are the source of truth; Tutor.rating only fills in for
      // admin-seeded tutors that have no review rows yet.
      // ponytail: an admin publishing a review does not write back Tutor.rating,
      // so public cards can lag the dashboard until the tutor is re-saved.
      rating: publishedCount > 0 ? Number((agg._avg.rating ?? 0).toFixed(1)) : tutor.rating,
      count: publishedCount > 0 ? publishedCount : tutor.reviewCount,
      published: publishedCount,
      pending: reviews.filter((r) => r.status === "review" || r.status === "draft").length,
      items: reviews.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    },
    /**
     * The tutor's own payout statements.
     *
     * Phase 5 asks for payouts to be "tutor-visible", and a statement somebody
     * is paid from but cannot read is one they will dispute by email instead.
     * Gross, commission and net are all sent, not just the net: a figure with
     * no working shown invites exactly the question the statement exists to
     * answer.
     *
     * Scoped to this tutor's own id, which came from their session — no
     * parameter chooses whose money is read. Drafts are excluded: an unapproved
     * figure is still being checked, and showing it as owed is a promise
     * nobody has made yet.
     *
     * Amounts are sent as fixed-scale STRINGS, never numbers. Prisma returns a
     * Decimal and `Number()` on it reintroduces exactly the float error the
     * money code exists to avoid.
     */
    payouts: payoutRows.map((row) => ({
      id: row.id,
      periodStart: row.periodStart.toISOString(),
      periodEnd: row.periodEnd.toISOString(),
      grossAmount: row.grossAmount.toFixed(2),
      commission: row.commission.toFixed(2),
      netAmount: row.netAmount.toFixed(2),
      currency: row.currency,
      sessionCount: row.sessionCount,
      status: row.status,
      reference: row.reference,
      paidAt: row.paidAt?.toISOString() ?? null,
    })),
    earnings: {
      currency: recentPayments[0]?.currency ?? tutor.currency,
      /**
       * Strings, not `Number()`.
       *
       * These are `@db.Decimal(12,2)` sums. `Number()` turns an exact decimal
       * into a float, and a float is how 2999.97 becomes 2999.9699999999998
       * in a payload a tutor reads as their earnings. Nothing in the tutor
       * tree renders these today, which is exactly why it was safe to leave
       * wrong and exactly why it would have been believed the moment
       * something did.
       */
      total: (paidAll._sum.amount ?? 0).toString(),
      thisMonth: (paidMonth._sum.amount ?? 0).toString(),
      payments: recentPayments.map((p) => ({
        id: p.id,
        orderId: p.orderId,
        amount: Number(p.amount),
        currency: p.currency,
        customerName: p.customerName,
        note: p.note,
        paidAt: p.paidAt?.toISOString() ?? null,
      })),
    },
  });
}
