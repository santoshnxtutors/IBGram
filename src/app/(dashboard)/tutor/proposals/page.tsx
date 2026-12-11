import type { Metadata } from "next";
import Link from "next/link";

import { EmptyInvite, NotMigrated, Section, Timestamp, formatRelative, tutorButton } from "@/components/tutor";
import { isTerminal, type ProposalState } from "@/lib/tutor/proposal-state";

import { NoTutorYet, WorkFrame } from "../_lib/t2-chrome";
import { proposalsSent, tutorContext, workCounts, type ProposalView } from "../_lib/t2-data";
import { WithdrawButton } from "./WithdrawButton";

export const metadata: Metadata = { title: "Proposals sent" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

const CHIP = "inline-flex min-h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold";

/**
 * Each state's chip. A reply waiting on the tutor is the one orange marker;
 * booked reads as money in, declined as a stop, the rest stay quiet.
 */
const TONE: Record<ProposalState, { background: string; color: string; dot?: string }> = {
  sent: { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" },
  viewed: { background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" },
  replied: { background: "var(--tu-attention-soft)", color: "var(--ac-ink)", dot: "var(--tu-attention)" },
  booked: { background: "var(--tu-money-soft)", color: "var(--tu-money)" },
  declined: { background: "var(--ac-danger-50)", color: "var(--ac-danger)" },
  withdrawn: { background: "var(--ac-surface-2)", color: "var(--ac-ink-3)" },
  expired: { background: "var(--ac-surface-2)", color: "var(--ac-ink-3)" },
};

/** A sunk well inside the card for the two blocks that carry the family's side. */
const WELL = "mt-3 rounded-[var(--ac-radius-sm)] px-3 py-2.5";

/**
 * One proposal.
 *
 * The decline reason gets its own block rather than a grey aside, because it
 * is the only feedback this whole flow produces: without it the screen says
 * "no" seven times and teaches nothing. It is quoted verbatim — summarising a
 * family's words would be inventing them.
 */
function ProposalRow({ view, now }: { view: ProposalView; now: Date }) {
  const state = view.proposal.state;
  const { dot, ...chip } = TONE[state];

  return (
    <li className="tu-panel min-w-0 px-4 py-4 md:px-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="text-[16px] font-semibold" style={{ color: "var(--ac-navy-900)" }}>
            {view.subjectName}
          </p>
          <p className="mt-0.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            {view.grade}
            {view.areaName ? ` · ${view.areaName}` : ""}
          </p>
        </div>
        <span className={CHIP} style={chip}>
          {dot && <span aria-hidden className="size-1.5 rounded-full" style={{ background: dot }} />}
          {view.stateLabel}
        </span>
      </div>

      <p className="mt-3 flex flex-wrap gap-x-2 gap-y-1 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
        <span>
          Sent <span className="tu-fig">{formatRelative(view.sentAt, now)}</span>
        </span>
        {view.viewedAt && (
          <span>
            · opened <span className="tu-fig">{formatRelative(view.viewedAt, now)}</span>
          </span>
        )}
        {view.repliedAt && (
          <span>
            · replied <span className="tu-fig">{formatRelative(view.repliedAt, now)}</span>
          </span>
        )}
        {/* A fixed-scale string from Decimal(12,2). Rendered, never re-parsed. */}
        {view.rate && (
          <span>
            ·{" "}
            <span className="tu-fig font-semibold" style={{ color: "var(--ac-ink)" }} data-money="">
              {view.currency} {view.rate}
            </span>
            /hr
          </span>
        )}
      </p>

      {view.slots.length > 0 && (
        <p className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
          <span>Times offered:</span>
          {view.slots.map((slot, index) => (
            <span key={index}>
              {index > 0 && "· "}
              <Timestamp value={slot} className="tu-fig" />
            </span>
          ))}
        </p>
      )}

      {state === "declined" && (
        <div className={WELL} style={{ background: "var(--ac-danger-50)" }}>
          <p className="ac-section">Why they said no</p>
          <p className="mt-1 max-w-[64ch]" style={{ color: "var(--ac-ink)" }}>
            “{view.proposal.declineReason}”
          </p>
        </div>
      )}

      {/* Null on every state but booked: booking is the family's acceptance,
          and until then they are masked everywhere a tutor looks. */}
      {view.contact && (
        <div className={WELL} style={{ background: "var(--tu-money-soft)" }}>
          <p className="ac-section">How to reach them</p>
          <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
              {view.contact.name}
            </span>
            <a
              href={`mailto:${view.contact.email}`}
              className="min-w-0 break-all font-medium underline underline-offset-2"
              style={{ color: "var(--ac-navy-700)" }}
            >
              {view.contact.email}
            </a>
            {view.contact.phone && (
              <a
                href={`tel:${view.contact.phone.replace(/[^\d+]/g, "")}`}
                className="tu-fig font-medium underline underline-offset-2"
                style={{ color: "var(--ac-navy-700)" }}
              >
                {view.contact.phone}
              </a>
            )}
          </p>
        </div>
      )}

      <p className="mt-3 max-w-[64ch]" style={{ color: "var(--ac-ink-2)" }}>
        {view.pitch}
      </p>

      {!isTerminal(state) && (
        <div className="mt-4 flex sm:justify-end">
          <WithdrawButton proposalId={view.proposal.id} />
        </div>
      )}
    </li>
  );
}

/**
 * Proposals sent (teacherplan.md §T2).
 *
 * Two lists, live above answered, because a tutor opening this screen is
 * checking what is still in play. Declines stay on it rather than being
 * archived: reading three declines in a row is how a pitch gets better.
 */
export default async function TutorProposalsPage() {
  const ctx = await tutorContext();
  if (!ctx) return <NoTutorYet current="proposals" />;

  const now = new Date();
  const [counts, sent] = await Promise.all([workCounts(ctx), proposalsSent(ctx)]);

  const frame = (children: React.ReactNode) => (
    <WorkFrame
      current="proposals"
      counts={counts}
      title="Proposals sent"
      lede="What happened to every pitch you have made. A decline always carries the family's reason — it is the only feedback this gives you."
      actions={
        <Link href="/tutor/requests" {...tutorButton("ghost")}>
          Find more requests
        </Link>
      }
    >
      {children}
    </WorkFrame>
  );

  if (sent.state === "not-migrated") {
    return frame(<NotMigrated what="Proposals" />);
  }

  const live = sent.proposals.filter((view) => !isTerminal(view.proposal.state));
  const answered = sent.proposals.filter((view) => isTerminal(view.proposal.state));

  if (sent.proposals.length === 0) {
    return frame(
      <EmptyInvite
        title="You have not pitched for anything yet"
        action={
          <Link href="/tutor/requests" {...tutorButton("primary")}>
            See open requests
          </Link>
        }
      >
        A proposal is a few sentences, your rate and two or three times you are free. Families answer the ones that
        say what the first lesson would actually be.
      </EmptyInvite>,
    );
  }

  return frame(
    <>
      {live.length > 0 && (
        <Section label={`Still in play · ${live.length}`}>
          <ul className="flex flex-col gap-3">
            {live.map((view) => (
              <ProposalRow key={view.proposal.id} view={view} now={now} />
            ))}
          </ul>
        </Section>
      )}

      {answered.length > 0 && (
        <Section label={`Answered · ${answered.length}`}>
          <ul className="flex flex-col gap-3">
            {answered.map((view) => (
              <ProposalRow key={view.proposal.id} view={view} now={now} />
            ))}
          </ul>
        </Section>
      )}
    </>,
  );
}
