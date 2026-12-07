import "server-only";

import { CheckoutError, packageQuote } from "@/lib/student/checkout";
import { PAY_NUDGE_SESSIONS } from "@/lib/student/home";
import { loadStudentPackageTerms } from "@/lib/student/payments";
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

export type HomeInline = { proposals: TutorPitch[]; renewal: HomeRenewal | null; now: number };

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
  const [inbox, terms] = await Promise.all([
    loadProposalInbox(studentId, new Date(now)).catch(() => ({ state: "not-migrated" as const })),
    loadStudentPackageTerms(studentId).catch(() => null),
  ]);
  return {
    now,
    proposals: inbox.state === "ready" ? liveProposals(inbox.proposals, now) : [],
    renewal: terms?.migrated ? renewalTarget(terms.packages) : null,
  };
}
