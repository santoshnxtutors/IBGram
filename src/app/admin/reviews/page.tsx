import { AdminShell } from "../_components/AdminShell";
import { AdminEmptyState, AdminPageHeader } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { loadReviewQueue } from "../_lib/reviews";
import { FRAUD_SIGNAL_LABELS, isStaffEntered } from "@/lib/reviews/moderation";
import { MetricRail, Panel } from "../_ui/page-shell";
import { Timestamp } from "../_ui/marks";
import { ReviewDecision, type ReviewCard } from "./ReviewControls";

/**
 * The reviews moderation queue.
 *
 * Phase 8 asks for "queue, approve/reject with reason, reply as the business,
 * review-request campaigns, fraud pattern detection". The rules are in
 * `src/lib/reviews/moderation.ts` (pure, tested); the loading is in
 * `../_lib/reviews.ts`; this file only arranges them.
 *
 * ## Why this is a new route and not the old page
 *
 * `/admin/teacher-reviews` already exists and stays exactly as it is: a flat
 * CRUD table over every review, which is the right tool for editing a typo in
 * a published quote. This is a different job — a decision queue, worst first,
 * with evidence. Replacing the old page would have taken away a working tool
 * to add a new one.
 *
 * Neither href is a prefix of the other, so the nav invariant holds and only
 * one rail item highlights at a time.
 */

export const dynamic = "force-dynamic";

export const metadata = { title: "Reviews — IBGram admin" };

export default async function AdminReviewsPage() {
  // `reviews.moderate`, matching /admin/teacher-reviews and the API routes:
  // these decide what appears on a real tutor's public profile, and
  // `content.edit` is held by operators who are not meant to make that call.
  await requireCapability("reviews.moderate");

  const queue = await loadReviewQueue();

  const cards: ReviewCard[] = queue.rows.map((row) => ({
    id: row.id,
    tutorName: row.tutorName,
    tutorSlug: row.tutorSlug,
    authorName: row.authorName,
    authorEmail: row.authorEmail,
    rating: row.rating,
    quote: row.quote,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    staffEntered: isStaffEntered(row),
    sessionId: row.sessionId ?? null,
    replyBody: row.replyBody ?? null,
    rejectionReason: row.rejectionReason ?? null,
    riskScore: row.fraud.riskScore,
    headline: row.fraud.headline,
    signals: row.fraud.signals.map((signal) => ({
      code: signal.code,
      // The label is a lookup, not a field on the signal — the rules module
      // keeps the code and its human name apart so copy can change without
      // touching detection.
      label: FRAUD_SIGNAL_LABELS[signal.code],
      severity: signal.severity,
      // `evidence` is a list of specifics ("3 reviews in 6 hours"). Joined for
      // display, kept as a list in the rules so a caller can render it its own
      // way — and so an operator sees the facts, not a verdict.
      detail: [signal.summary, ...signal.evidence].filter(Boolean).join(" · "),
    })),
  }));

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Quality"
        title="Reviews"
        description="Everything waiting on a decision, oldest first. Fraud signals are prompts for a person — nothing here is rejected automatically."
      />

      {queue.unavailable ? (
        <AdminEmptyState
          title="The reviews migration has not run"
          detail="database/migrations/phase8/003-reviews-moderation.sql adds the rejection reason, the business reply and the author and session links. Apply it, then run prisma generate."
        />
      ) : (
        <>
          <MetricRail
            metrics={[
              { label: "Awaiting a decision", value: queue.totalPending },
              { label: "Carrying a fraud signal", value: queue.totalFlagged },
              {
                label: queue.capped ? `Shown here (of ${queue.totalPending})` : "Shown here",
                value: queue.rows.length,
              },
            ]}
          />

          {/* The cap is said out loud, in words. A truncated queue that reads
              as complete is how an operator believes they have cleared it
              while rows stay hidden — the same failure the sessions ledger
              had. */}
          {queue.capped && (
            <p style={{ margin: "8px 0 0", fontSize: "var(--ac-text-xs)", color: "var(--ac-warn)" }}>
              Showing the oldest {queue.rows.length} of {queue.totalPending}. Clear these and reload
              for the rest — this list is capped, not complete.
            </p>
          )}

          {cards.length === 0 ? (
            <AdminEmptyState
              title="Nothing is waiting"
              detail="Every review has been decided. New submissions arrive from the public review link and land here as 'review'."
            />
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              {cards.map((card) => (
                <Panel key={card.id}>
                  <h2
                    style={{
                      margin: "0 0 8px",
                      fontSize: "var(--ac-text-sm)",
                      fontWeight: 600,
                      color: "var(--ac-ink)",
                    }}
                  >
                    {card.tutorName} — {card.rating}/5
                  </h2>
                  <div
                    style={{
                      display: "grid",
                      gap: "12px",
                      // Single column below 900px so the decision controls are
                      // never squeezed next to the quote on a phone.
                      gridTemplateColumns: "minmax(0, 1fr)",
                    }}
                  >
                    <div>
                      <p style={{ margin: 0, fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}>
                        &ldquo;{card.quote}&rdquo;
                      </p>
                      <p
                        style={{
                          margin: "6px 0 0",
                          fontSize: "var(--ac-text-xs)",
                          color: "var(--ac-ink-3)",
                        }}
                      >
                        {card.authorName}
                        {card.staffEntered ? " · typed in by staff" : " · submitted by an account"}
                        {card.sessionId ? " · linked to a class" : " · no class linked"} ·{" "}
                        <Timestamp value={card.createdAt} />
                      </p>
                      {card.rejectionReason && (
                        <p
                          style={{
                            margin: "6px 0 0",
                            fontSize: "var(--ac-text-xs)",
                            color: "var(--ac-warn)",
                          }}
                        >
                          Previously rejected: {card.rejectionReason}
                        </p>
                      )}
                    </div>

                    <ReviewDecision review={card} />
                  </div>
                </Panel>
              ))}
            </div>
          )}
        </>
      )}
    </AdminShell>
  );
}
