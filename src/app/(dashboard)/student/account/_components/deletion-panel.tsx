"use client";

/**
 * Scheduling and cancelling "Delete my account" (phase14's 30-day window).
 *
 * `DeletionBanner` sits at the top of every student page while a deletion is
 * pending; `DeletionForm` is the request itself on the Account page. Dates
 * arrive pre-formatted from the server so SSR and hydration agree.
 */

import Link from "next/link";
import { useActionState, useState, useTransition } from "react";

import { InlineError, Panel, Toast, studentButton } from "@/components/student";

import { cancelStudentDeletion, scheduleStudentDeletion, type DeletionResult } from "../deletion-actions";

const FIELD =
  "min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 outline-none focus:border-[var(--ac-azure-500)]";
const fieldStyle = {
  borderColor: "var(--st-line-input)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
} as const;

const REASONS = [
  "I have finished my exams",
  "I found a tutor elsewhere",
  "It costs too much",
  "I did not find the right tutor",
  "I have a second account",
  "Something else",
];

function CancelButton({ tone = "primary" }: { tone?: "primary" | "ghost" }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<DeletionResult | null>(null);
  return (
    <>
      <button
        type="button"
        disabled={pending}
        onClick={() => start(async () => setResult(await cancelStudentDeletion().catch(() => ({ ok: false as const, error: "We could not reach our server. Please try again." }))))}
        {...studentButton(tone)}
      >
        {pending ? "Cancelling…" : "Cancel deletion"}
      </button>
      {result && !result.ok && <InlineError className="mt-2">{result.error}</InlineError>}
      {result?.ok && <Toast message={result.message} tone="ok" />}
    </>
  );
}

/** Every student page, while a deletion is pending. */
export function DeletionBanner({ onLabel, daysLeft }: { onLabel: string; daysLeft: number }) {
  return (
    <div role="status" className="mb-5">
      <Panel className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-3">
        <p className="min-w-0 max-w-[62ch]" style={{ color: "var(--ac-ink)" }}>
          <strong>Your account will be deleted on {onLabel}</strong>{" "}
          <span style={{ color: "var(--ac-ink-2)" }}>
            ({daysLeft} {daysLeft === 1 ? "day" : "days"} from now). Until then everything stays, and you can change
            your mind.
          </span>
        </p>
        <div className="shrink-0">
          <CancelButton />
        </div>
      </Panel>
    </div>
  );
}

/** Rules the form off from the plan above it; it sits inside the Danger zone card, so no card of its own. */
const BLOCK = "min-w-0 border-t pt-5";
const blockStyle = { borderColor: "var(--ac-line)" } as const;

/** The Account page's delete control: the request, or the pending state. */
export function DeletionForm({
  migrated,
  scheduledLabel,
}: {
  /** False before phase14 is applied; then the form says so instead of failing. */
  migrated: boolean;
  /** Pre-formatted erase date when one is pending, else null. */
  scheduledLabel: string | null;
}) {
  const [result, submit, pending] = useActionState<DeletionResult | null, FormData>(
    (previous, formData) => scheduleStudentDeletion(previous, formData),
    null,
  );

  if (!migrated) {
    return (
      <div className={BLOCK} style={blockStyle}>
        <p className="max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
          You can&apos;t delete your account from this page yet.{" "}
          <Link
            href="/student/messages"
            className="font-semibold underline underline-offset-2"
            style={{ color: "var(--ac-navy-500)" }}
          >
            Message the IBGram team
          </Link>{" "}
          and they&apos;ll do it for you, and confirm it in writing.
        </p>
      </div>
    );
  }

  if (scheduledLabel) {
    return (
      <div className={BLOCK} style={blockStyle}>
        <p className="font-semibold" style={{ color: "var(--ac-danger)" }}>
          Deletion scheduled for {scheduledLabel}
        </p>
        <p className="mt-1 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
          On that date your account is erased as the list above describes. Cancel before then and nothing changes.
        </p>
        <div className="mt-3">
          <CancelButton tone="ghost" />
        </div>
      </div>
    );
  }

  return (
    <div className={BLOCK} style={blockStyle}>
      <details className="min-w-0">
        <summary
          className="flex min-h-11 cursor-pointer items-center font-semibold underline underline-offset-[3px]"
          style={{ color: "var(--ac-danger)" }}
        >
          Delete my account
        </summary>
        <form action={submit} className="mt-3 flex min-w-0 flex-col gap-3">
          <p className="max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
            Your account is erased 30 days after you confirm. Your other devices are signed out now; this one stays
            signed in so you can cancel. Sign in any time before the date and press Cancel to keep everything.
          </p>
          <label htmlFor="delete-reason" className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            Why are you leaving?
          </label>
          <select id="delete-reason" name="reason" required defaultValue="" className={FIELD} style={fieldStyle}>
            <option value="" disabled>
              Choose a reason…
            </option>
            {REASONS.map((reason) => (
              <option key={reason} value={reason}>
                {reason}
              </option>
            ))}
          </select>
          <label htmlFor="delete-confirm" className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            Type DELETE to confirm
          </label>
          <input
            id="delete-confirm"
            name="confirm"
            required
            autoComplete="off"
            placeholder="DELETE"
            className={FIELD}
            style={fieldStyle}
          />
          <div>
            <button type="submit" disabled={pending} {...studentButton("primary")}>
              {pending ? "Scheduling…" : "Schedule deletion"}
            </button>
          </div>
        </form>
      </details>
      {result && !result.ok && <InlineError className="mt-3">{result.error}</InlineError>}
      {result?.ok && <Toast message={result.message} tone="ok" />}
    </div>
  );
}
