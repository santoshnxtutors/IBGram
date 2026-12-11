/**
 * Student dashboard — the objects (studentplan.md §6).
 *
 * `ClassRow` `HomeworkRow` `ProposalCard` `PackageCard` `InvoiceRow`
 * `ReviewPrompt` — the six recurring things in a student's world that are not
 * the next class. One file, because they share the same row grammar and a
 * reader comparing two of them should not have to open two files.
 *
 * ## The grammar
 *
 * Every one of these is a spine, a sentence, a qualifier and at most one
 * action. The spine carries state (§4.5), the sentence is what the object IS,
 * the qualifier is the one number that matters, and the action resolves it.
 * Nothing here is a card inside a card — §4.4 fault F3.
 *
 * Status is never colour alone: a `StatusDot` always ships with its word, so
 * the meaning survives for a colour-blind reader and in a screenshot.
 *
 * These are presentational and take no clock of their own — a caller that
 * needs "overdue" works it out and passes `overdue`, for the same reason
 * `NextClassCard` takes `now` as a prop.
 */
import Link from "next/link";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { studentButton } from "./chrome";
import { Money, Ref, Spine, StatusDot, TrackMeter, TutorChip, type DotTone, type SpineState } from "./marks";

/* ------------------------------------------------------------------ shared */

/**
 * The row shell. Hairline-separated inside a `Panel`, never individually
 * bordered — a list of ten bordered rows is a list of ten boxes.
 */
function RowShell({
  state,
  children,
  className,
}: {
  state: SpineState;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Spine state={state} className={cn("py-4 pr-1", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">{children}</div>
    </Spine>
  );
}

/** The left-hand block: a bold line, then one quiet line. */
function RowBody({ title, detail }: { title: ReactNode; detail?: ReactNode }) {
  return (
    <div className="min-w-0 flex-1">
      <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
        {title}
      </p>
      {detail && (
        <p className="mt-0.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          {detail}
        </p>
      )}
    </div>
  );
}

/**
 * The card shell, for the objects that genuinely need an edge of their own
 * because they are not in a list — a proposal, a package.
 */
function CardShell({
  state,
  children,
  className,
}: {
  state: SpineState;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("st-card", className)}>
      <Spine state={state} className="p-4 sm:p-5">
        {children}
      </Spine>
    </div>
  );
}

/* ---------------------------------------------------------------- ClassRow */

export type ClassRowStatus = "scheduled" | "unconfirmed" | "live" | "attended" | "missed" | "cancelled";

const CLASS_TONE: Record<ClassRowStatus, { spine: SpineState; dot: DotTone; word: string }> = {
  scheduled: { spine: "active", dot: "info", word: "Scheduled" },
  unconfirmed: { spine: "attention", dot: "warn", word: "Not confirmed" },
  live: { spine: "active", dot: "info", word: "On now" },
  attended: { spine: "done", dot: "ok", word: "Attended" },
  // Deliberately NOT "danger". A missed class is a fact to follow up, not a
  // failure to shout at a fourteen-year-old about from a list.
  missed: { spine: "attention", dot: "warn", word: "Missed" },
  cancelled: { spine: "danger", dot: "danger", word: "Cancelled" },
};

/**
 * One class in a list — upcoming or past, the same card row either way
 * (docs/designstudent.md §7): the time block on the left, the subject and the
 * tutor in the middle, the action on the right — under them on a phone.
 *
 * `when` is pre-formatted by the caller because only the caller knows the
 * viewer's timezone, and a row that formats its own date is a row that
 * hardcodes a zone.
 */
export function ClassRow({
  when,
  subject,
  tutorName,
  tutorPhotoUrl,
  status,
  detail,
  action,
  href,
}: {
  /** The time block: the day in words, then the time, large and tabular. */
  when: ReactNode;
  subject: string;
  tutorName: string;
  tutorPhotoUrl?: string | null;
  status: ClassRowStatus;
  /** Anything extra worth one line — what was covered, the mode, the room. */
  detail?: ReactNode;
  action?: ReactNode;
  /** Makes the whole row a link. Drop it when `action` is the only target. */
  href?: string;
}) {
  const tone = CLASS_TONE[status];

  const body = (
    <div className="flex min-w-0 flex-1 items-start gap-3 sm:gap-4">
      <div className="ac-num w-[5.5rem] shrink-0">{when}</div>
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-56">
          {/* Wraps, never truncates: "Mathematics: Analysis and Approaches HL" is the row. */}
          <p className="min-w-0 break-words font-semibold" style={{ color: "var(--ac-ink)" }}>
            {subject}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <TutorChip name={tutorName} photoUrl={tutorPhotoUrl} className="min-w-0" />
            {/* A word chip, so the status is never the colour alone. */}
            <span
              className="inline-flex h-7 items-center rounded-full px-3 text-[0.8125rem] font-semibold"
              style={{ background: "var(--ac-surface-2)" }}
            >
              <StatusDot tone={tone.dot} label={tone.word} />
            </span>
          </div>
          {detail && (
            <p className="ac-num mt-1.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              {detail}
            </p>
          )}
        </div>
        {action && <div className="min-w-0 max-w-full">{action}</div>}
      </div>
    </div>
  );

  return (
    <RowShell state={tone.spine}>
      {href ? (
        // The row is the target, and the action inside it keeps its own.
        <Link href={href} className="flex min-w-0 flex-1">
          {body}
        </Link>
      ) : (
        body
      )}
    </RowShell>
  );
}

/* ------------------------------------------------------------- HomeworkRow */

/**
 * Homework, with the one control that matters: *Mark done*.
 *
 * §S2: "overdue carries an orange spine". Orange as a FILL on the spine — the
 * word "Overdue" beside it is what a colour-blind reader gets, and the text
 * itself never uses `--ac-orange-500`.
 */
export function HomeworkRow({
  title,
  subject,
  due,
  overdue,
  done,
  attachments,
  action,
  children,
}: {
  title: ReactNode;
  subject?: string;
  /** Pre-formatted by the caller, for the timezone reason above. */
  due?: ReactNode;
  overdue?: boolean;
  done?: boolean;
  attachments?: number;
  action?: ReactNode;
  /** Under the line, inside the row's spine: its files, the hand-in drop zone. */
  children?: ReactNode;
}) {
  const state: SpineState = done ? "done" : overdue ? "attention" : "active";

  return (
    <RowShell state={state}>
      <div className="min-w-0 flex-1">
        <p
          className="min-w-0 whitespace-pre-line break-words font-semibold"
          style={{
            color: "var(--ac-ink)",
            // Struck through once done, so a long list reads at a glance.
            textDecoration: done ? "line-through" : undefined,
          }}
        >
          {title}
        </p>
        <div className="ac-num mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[length:var(--ac-text-sm)]">
          {subject && <span style={{ color: "var(--ac-ink-3)" }}>{subject}</span>}
          {due && (
            <span style={{ color: overdue && !done ? "var(--ac-warn)" : "var(--ac-ink-3)" }}>
              {done ? "Done" : overdue ? `Overdue · was due ${due}` : `Due ${due}`}
            </span>
          )}
          {attachments ? (
            <span style={{ color: "var(--ac-ink-3)" }}>
              {attachments} {attachments === 1 ? "attachment" : "attachments"}
            </span>
          ) : null}
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
      {children && <div className="min-w-0 basis-full">{children}</div>}
    </RowShell>
  );
}

/* -------------------------------------------------------------- InvoiceRow */

export type InvoiceStatus = "paid" | "due" | "overdue" | "refunded" | "cancelled" | "failed";

const INVOICE_TONE: Record<InvoiceStatus, { spine: SpineState; dot: DotTone; word: string }> = {
  paid: { spine: "done", dot: "ok", word: "Paid" },
  due: { spine: "active", dot: "info", word: "Due" },
  overdue: { spine: "attention", dot: "warn", word: "Overdue" },
  refunded: { spine: "idle", dot: "idle", word: "Refunded" },
  // A voided invoice: nothing is owed on it, and nothing was paid back.
  cancelled: { spine: "idle", dot: "idle", word: "Cancelled" },
  failed: { spine: "danger", dot: "danger", word: "Failed" },
};

/**
 * One invoice. The reference is mono (§4.2: "IBM Plex Mono only for invoice
 * numbers and order references") because that is the string a parent reads
 * aloud down a phone line to their bank.
 *
 * `amount` is a string or a number and is RENDERED, never re-parsed into a
 * float for display: money arrives as a fixed-scale decimal from the server
 * and `Money` is what knows that.
 */
export function InvoiceRow({
  reference,
  when,
  amount,
  currency = "INR",
  status,
  detail,
  action,
}: {
  reference: string;
  when: ReactNode;
  amount: number | string | null | undefined;
  currency?: string;
  status: InvoiceStatus;
  detail?: ReactNode;
  action?: ReactNode;
}) {
  const tone = INVOICE_TONE[status];

  return (
    <RowShell state={tone.spine}>
      <div className="min-w-0 flex-1">
        <Ref value={reference} />
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[length:var(--ac-text-sm)]">
          <span className="ac-num" style={{ color: "var(--ac-ink-3)" }}>
            {when}
          </span>
          <StatusDot tone={tone.dot} label={tone.word} />
        </div>
        {detail && (
          <p className="mt-1 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            {detail}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-4">
        <Money amount={amount} currency={currency} className="font-semibold" />
        {action}
      </div>
    </RowShell>
  );
}

/* ------------------------------------------------------------- PackageCard */

/**
 * A bought block of sessions, and the only honest way to show it: how many are
 * left, out of how many, with the track under the number.
 *
 * `used` over `remaining` is a deliberate choice of input — the server knows
 * what was consumed, and deriving "remaining" here keeps one subtraction in
 * one place instead of two systems disagreeing about whether a cancelled
 * class counted.
 */
export function PackageCard({
  subject,
  total,
  used,
  expires,
  price,
  currency = "INR",
  action,
  className,
}: {
  subject: string;
  total: number;
  used: number;
  /** Pre-formatted. Absent for a package that does not expire. */
  expires?: ReactNode;
  /** Per session, and labelled so: beside the subject a bare figure reads as the package's price. */
  price?: number | string | null;
  currency?: string;
  action?: ReactNode;
  className?: string;
}) {
  const safeTotal = Number.isFinite(total) && total > 0 ? total : 0;
  const safeUsed = Number.isFinite(used) ? Math.max(0, Math.min(safeTotal, used)) : 0;
  const left = safeTotal - safeUsed;

  // Running out is something the student has to act on before the next class,
  // so it is an attention state and not a neutral one.
  const low = safeTotal > 0 && left <= 2;
  const state: SpineState = left === 0 ? "danger" : low ? "attention" : "active";

  return (
    <CardShell state={state} className={className}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        {/* Wraps rather than truncates: two Maths packages differ only at the end of the name. */}
        <h3 className="min-w-0 flex-1 font-semibold" style={{ color: "var(--ac-ink)" }}>
          {subject}
        </h3>
        {price != null && (
          <p className="shrink-0">
            <Money amount={price} currency={currency} className="font-semibold" />
            <span className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              {" "}
              / session
            </span>
          </p>
        )}
      </div>

      <p className="st-display mt-3 text-[1.75rem] font-bold leading-none" style={{ color: "var(--ac-navy-900)" }}>
        {left}
        <span className="text-[length:var(--ac-text-sm)] font-medium" style={{ color: "var(--ac-ink-3)" }}>
          {" "}
          of {safeTotal} left
        </span>
      </p>
      {/* Azure while there are sessions to use (§4.4: azure is progress, green is done). */}
      <TrackMeter
        className="mt-2"
        value={left}
        max={safeTotal || 1}
        tone={left === 0 ? "danger" : low ? "warn" : "info"}
      />

      {expires && (
        <p className="ac-num mt-2.5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          Valid until {expires}
        </p>
      )}
      {action && <div className="mt-3.5">{action}</div>}
    </CardShell>
  );
}

/* ------------------------------------------------------------ ProposalCard */

/**
 * A tutor proposed for this student, with the full set of replies.
 *
 * §3 names the parent portal's proposal flow as "the strongest thing in
 * NXtutors' parent portal, and we have no equivalent". The replies belong to
 * S3; what S0 fixes is the shape — a named tutor, their offer, the message,
 * and a row of actions where *decline* is as reachable as *accept*. A proposal
 * a student cannot decline is a proposal they ignore, and an ignored proposal
 * is a lead nobody can act on.
 */
export function ProposalCard({
  tutorName,
  tutorPhotoUrl,
  subject,
  rate,
  currency = "INR",
  message,
  when,
  actions,
  className,
}: {
  tutorName: string;
  tutorPhotoUrl?: string | null;
  subject?: string;
  /** Per hour. */
  rate?: number | string | null;
  currency?: string;
  message?: ReactNode;
  /** Pre-formatted "2 days ago". */
  when?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <CardShell state="attention" className={className}>
      {/* No eyebrow: §4.2 keeps capitals for the hero alone, and the section heading says what this is. */}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <TutorChip name={tutorName} subject={subject} photoUrl={tutorPhotoUrl} />
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          {/* A chip, like the offered times the caller sets beside the pitch (§7). */}
          {rate != null && (
            <span
              className="ac-num inline-flex min-h-7 items-center gap-1 whitespace-nowrap rounded-full px-3 text-[length:var(--ac-text-sm)] font-semibold"
              style={{ background: "var(--ac-surface-2)", color: "var(--ac-navy-700)" }}
            >
              <Money amount={rate} currency={currency} />
              <span>/ hour</span>
            </span>
          )}
          {when && (
            <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              {when}
            </p>
          )}
        </div>
      </div>

      {/* A div, not a p: callers pass block content here (a "Read more" disclosure). */}
      {message && (
        <div className="mt-3 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
          {message}
        </div>
      )}
      {actions && <div className="mt-3.5 flex flex-wrap items-center gap-2">{actions}</div>}
    </CardShell>
  );
}

/* ------------------------------------------------------------ ReviewPrompt */

/**
 * "Rate your class with Priya Menon (yesterday)".
 *
 * Deliberately a prompt and not a form. The review itself is a public SEO
 * asset (`TutorReview`, and the review pages are live) and belongs on its own
 * surface with its own validation; putting a star picker on the dashboard
 * invites a one-tap rating with no words, which is worth nothing to the next
 * parent reading it.
 *
 * It renders nothing once rated, rather than showing the student their own
 * stars back. The work column it sits in is for things that need doing.
 */
export function ReviewPrompt({
  tutorName,
  subject,
  when,
  href,
  action = "Rate this class",
  className,
}: {
  tutorName: string;
  subject?: string;
  /** Pre-formatted "yesterday". */
  when?: ReactNode;
  href: string;
  action?: string;
  className?: string;
}) {
  return (
    <RowShell state="attention" className={className}>
      <RowBody
        title={
          <>
            Rate your class with {tutorName}
            {when ? (
              <span className="font-normal" style={{ color: "var(--ac-ink-3)" }}>
                {" "}
                ({when})
              </span>
            ) : null}
          </>
        }
        detail={subject ? `${subject} · takes less than a minute` : "Takes less than a minute"}
      />
      <Link href={href} {...studentButton("ghost", "shrink-0")}>
        {action}
      </Link>
    </RowShell>
  );
}
