import "server-only";

import { prisma } from "@/lib/db";
import { CheckoutError, packageQuote } from "@/lib/student/checkout";
import { PAY_NUDGE_SESSIONS } from "@/lib/student/home";
import { loadStudentPackageTerms, payableOnline } from "@/lib/student/payments";
import { liveProposals, loadProposalInbox } from "@/lib/student/proposal-inbox";
import type { TutorPitch } from "@/lib/student/proposals";

/**
 * What Home's "Needs you" can resolve without leaving Home (phase14 item 17):
 * the tutor pitches still waiting on an answer, and the package to renew when
 * it is running out. Each half degrades on its own to "nothing inline", and
 * the row then links to the page that owns it, as before.
 */
export type HomeRenewal = {
  pkg: {
    id: string;
    subject: string;
    sessionsTotal: number;
    sessionsUsed: number;
    ratePerSession: string;
    currency: string;
    status: string;
    startsAt: string;
  };
  quote: { total: string; currency: string; sessions: number };
};

export type HomeInline = {
  proposals: TutorPitch[];
  renewal: HomeRenewal | null;
  now: number;
  /** Finished class id -> its tutor's slug, which the review endpoint is keyed on. */
  rateSlugs?: Record<string, string>;
  /** The oldest issued invoice, for a direct link from the invoice row. */
  invoiceId?: string | null;
  /** Whether that invoice can be paid online (`payableOnline`), so the row says Pay now only then. */
  invoicePayable?: boolean;
};

/** The package a top-up should renew: the live one with the fewest sessions left, at or under the nudge. */
export function renewalTarget(
  packages: readonly {
    id: string;
    subject: string;
    sessionsTotal: number;
    sessionsUsed: number;
    ratePerSession: string;
    currency: string;
    status: string;
    startsAt: Date;
  }[],
): HomeRenewal | null {
  const candidates = packages
    .filter((row) => row.status === "active" || row.status === "exhausted")
    .map((row) => ({ row, left: Math.max(0, row.sessionsTotal - row.sessionsUsed) }))
    .filter(({ left }) => left <= PAY_NUDGE_SESSIONS)
    .sort((a, b) => a.left - b.left);

  for (const { row } of candidates) {
    try {
      const quote = packageQuote({ sessions: row.sessionsTotal, ratePerSession: row.ratePerSession, currency: row.currency });
      return {
        pkg: { ...row, startsAt: row.startsAt.toISOString() },
        quote: { total: quote.total, currency: quote.currency, sessions: quote.sessions },
      };
    } catch (error) {
      if (!(error instanceof CheckoutError)) throw error;
    }
  }
  return null;
}

export async function loadHomeInline(studentId: string): Promise<HomeInline> {
  const now = Date.now();
  const [inbox, terms, finished, invoice] = await Promise.all([
    loadProposalInbox(studentId, new Date(now)).catch(() => ({ state: "not-migrated" as const })),
    loadStudentPackageTerms(studentId).catch(() => null),
    // ponytail: newest 50 finished classes; a rate row older than that falls back to the schedule link.
    prisma.teachingSession
      .findMany({
        where: { studentId, status: "completed" },
        orderBy: { scheduledAt: "desc" },
        take: 50,
        select: { id: true, tutor: { select: { slug: true } } },
      })
      .catch(() => []),
    prisma.invoice
      .findFirst({
        where: { studentId, status: "issued" },
        orderBy: { issuedAt: "asc" },
        // The id, and what `payableOnline` judges.
        select: { id: true, status: true, kind: true, packageId: true, amount: true, tax: true, currency: true },
      })
      .catch(() => null),
  ]);
  const rateSlugs: Record<string, string> = {};
  for (const row of finished) if (row.tutor?.slug) rateSlugs[row.id] = row.tutor.slug;
  return {
    now,
    rateSlugs,
    invoiceId: invoice?.id ?? null,
    invoicePayable: invoice ? payableOnline(invoice) : false,
    proposals: inbox.state === "ready" ? liveProposals(inbox.proposals, now) : [],
    renewal: terms?.migrated ? renewalTarget(terms.packages) : null,
  };
}
