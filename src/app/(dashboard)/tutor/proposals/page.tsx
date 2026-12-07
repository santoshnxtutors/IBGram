import type { Metadata } from "next";
import Link from "next/link";

import {
  EmptyInvite,
  NotMigrated,
  Panel,
  Section,
  Spine,
  StatusDot,
  Timestamp,
  formatRelative,
  tutorButton,
  type SpineState,
  type DotTone,
} from "@/components/tutor";
import { isTerminal, type ProposalState } from "@/lib/tutor/proposal-state";

import { NoTutorYet, WorkFrame } from "../_lib/t2-chrome";
import { proposalsSent, tutorContext, workCounts, type ProposalView } from "../_lib/t2-data";
import { WithdrawButton } from "./WithdrawButton";

export const metadata: Metadata = { title: "Proposals sent" };
export const dynamic = "force-dynamic";

const TONE: Record<ProposalState, { dot: DotTone; spine: SpineState }> = {
  sent: { dot: "info", spine: "active" },
  viewed: { dot: "info", spine: "active" },
  replied: { dot: "warn", spine: "attention" },
  booked: { dot: "ok", spine: "done" },
  declined: { dot: "danger", spine: "danger" },
  withdrawn: { dot: "idle", spine: "idle" },
  expired: { dot: "idle", spine: "idle" },
};

/**
 * One proposal.
 *
 * The decline reason gets its own boxed block rather than a grey aside,
 * because it is the only feedback this whole flow produces: without it the
 * screen says "no" seven times and teaches nothing. It is quoted verbatim —
 * summarising a family's words would be inventing them.
 */
function ProposalRow({ view, now }: { view: ProposalView; now: Date }) {
  const state = view.proposal.state;
  const tone = TONE[state];

  return (
    <li className="border-b px-4 py-4 last:border-b-0" style={{ borderColor: "var(--ac-line)" }}>
      <Spine state={tone.spine}>
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
            {view.subjectName}
            <span className="font-normal" style={{ color: "var(--ac-ink-3)" }}>
              {" "}
              · {view.grade}
              {view.areaName ? ` · ${view.areaName}` : ""}
            </span>
          </p>
          <span className="shrink-0">
            <StatusDot tone={tone.dot} label={view.stateLabel} />
          </span>
        </div>

        <p className="mt-1 flex flex-wrap gap-x-2 gap-y-1" style={{ color: "var(--ac-ink-2)" }}>
          <span>Sent {formatRelative(view.sentAt, now)}</span>
          {view.viewedAt && <span>· opened {formatRelative(view.viewedAt, now)}</span>}
          {view.repliedAt && <span>· replied {formatRelative(view.repliedAt, now)}</span>}
          {/* A fixed-scale string from Decimal(12,2). Rendered, never re-parsed. */}
          {view.rate && (
            <span>
              · {view.currency} {view.rate}/hr
            </span>
          )}
        </p>

        {view.slots.length > 0 && (
          <p className="mt-0.5 flex flex-wrap gap-x-2 gap-y-1" style={{ color: "var(--ac-ink-3)" }}>
            {view.slots.map((slot, index) => (
              <span key={index}>
                {index > 0 && "· "}
                <Timestamp value={slot} />
              </span>
            ))}
          </p>
        )}

        {state === "declined" && (
          <div
            className="mt-2.5 rounded-[var(--ac-radius-sm)] border px-3 py-2.5"
            style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface-2)" }}
          >
            <p className="ac-section">Why they said no</p>
            <p className="mt-1 max-w-[62ch]" style={{ color: "var(--ac-ink)" }}>
              “{view.proposal.declineReason}”
            </p>
          </div>
        )}

        {/* Null on every state but booked: booking is the family's acceptance,
            and until then they are masked everywhere a tutor looks. */}
        {view.contact && (
          <div
            className="mt-2.5 rounded-[var(--ac-radius-sm)] border px-3 py-2.5"
            style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface-2)" }}
          >
            <p className="ac-section">How to reach them</p>
            <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1" style={{ color: "var(--ac-ink)" }}>
              <span className="font-semibold">{view.contact.name}</span>
              <a href={`mailto:${view.contact.email}`} className="underline underline-offset-2">
                {view.contact.email}
              </a>
              {view.contact.phone && (
                <a href={`tel:${view.contact.phone.replace(/[^\d+]/g, "")}`} className="underline underline-offset-2">
                  {view.contact.phone}
                </a>
              )}
            </p>
          </div>
        )}

        <p className="mt-1.5 max-w-[62ch]" style={{ color: "var(--ac-ink-3)" }}>
          {view.pitch}
        </p>

        {!isTerminal(state) && (
          <div className="mt-2.5">
            <WithdrawButton proposalId={view.proposal.id} />
          </div>
        )}
      </Spine>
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
          <Panel>
            <ul>
              {live.map((view) => (
                <ProposalRow key={view.proposal.id} view={view} now={now} />
              ))}
            </ul>
          </Panel>
        </Section>
      )}

      {answered.length > 0 && (
        <Section label={`Answered · ${answered.length}`}>
          <Panel>
            <ul>
              {answered.map((view) => (
                <ProposalRow key={view.proposal.id} view={view} now={now} />
              ))}
            </ul>
          </Panel>
        </Section>
      )}
    </>,
  );
}
