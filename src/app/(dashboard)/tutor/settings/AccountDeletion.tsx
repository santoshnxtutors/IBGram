"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { EmptyInvite, InlineError, Panel, tutorButton, tutorField } from "@/components/tutor";

import { cancelTutorDeletionAction, scheduleTutorDeletionAction } from "../_lib/deletion-actions";

const REASONS = [
  "I no longer tutor",
  "I found students elsewhere",
  "Privacy concerns",
  "Too many calls or messages",
  "Something did not work for me",
  "Other",
];

function useCancelDeletion() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const cancel = () =>
    start(async () => {
      setError(null);
      const result = await cancelTutorDeletionAction();
      if (!result.ok) setError(result.error);
      else router.refresh();
    });
  return { cancel, pending, error };
}

/** On every tutor page while a deletion is pending. The sentence comes from the server. */
export function DeletionBanner({ sentence }: { sentence: string }) {
  const { cancel, pending, error } = useCancelDeletion();
  return (
    <div
      role="status"
      className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[var(--ac-radius)] border px-4 py-3"
      style={{ borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}
    >
      <span className="min-w-0 flex-1">
        <strong className="font-semibold">Deletion scheduled.</strong> {sentence}
        {error && <span className="mt-1 block">{error}</span>}
      </span>
      <button type="button" onClick={cancel} disabled={pending} {...tutorButton("primary")}>
        {pending ? "Cancelling…" : "Cancel deletion"}
      </button>
    </div>
  );
}

/** The settings card: schedule the deletion, or cancel one already scheduled. */
export function DeletionPanel({ migrated, sentence }: { migrated: boolean; sentence: string | null }) {
  const router = useRouter();
  const { cancel, pending: cancelling, error: cancelError } = useCancelDeletion();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  if (!migrated) {
    return (
      <EmptyInvite title="Account deletion is not switched on yet">
        Deleting an account now comes with a 30-day window to change your mind, and the database change behind it has
        not run on this environment yet. Nothing is lost; this appears as soon as it does.
      </EmptyInvite>
    );
  }

  if (sentence) {
    return (
      <Panel className="flex flex-col gap-4 px-4 py-5 md:px-6">
        <p style={{ color: "var(--ac-ink-2)" }}>{sentence}</p>
        {cancelError && <InlineError>{cancelError}</InlineError>}
        <div>
          <button type="button" onClick={cancel} disabled={cancelling} {...tutorButton("primary")}>
            {cancelling ? "Cancelling…" : "Cancel deletion"}
          </button>
        </div>
      </Panel>
    );
  }

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    start(async () => {
      setError(null);
      const result = await scheduleTutorDeletionAction(data);
      if (!result.ok) return setError(result.error);
      setMessage(result.message);
      setOpen(false);
      router.refresh();
    });
  };

  return (
    <Panel className="flex flex-col gap-4 px-4 py-5 md:px-6">
      <p className="max-w-[68ch]" style={{ color: "var(--ac-ink-2)" }}>
        Deleting your account removes your tutor profile, its public page and your records 30 days after you ask. Until
        then everything keeps working and you can cancel from any page. Other devices are signed out straight away.
      </p>
      {message && (
        <p role="status" className="font-semibold" style={{ color: "var(--tu-money)" }}>
          {message}
        </p>
      )}

      {!open ? (
        <div>
          <button type="button" onClick={() => setOpen(true)} {...tutorButton("danger")}>
            Delete my account
          </button>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4 border-t pt-4" style={{ borderColor: "var(--ac-line)" }}>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="ac-section">Why are you leaving?</span>
            <select name="reason" required defaultValue="" {...tutorField("md:max-w-md")}>
              <option value="" disabled>
                Choose a reason…
              </option>
              {REASONS.map((reason) => (
                <option key={reason} value={reason}>
                  {reason}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="ac-section">Anything we could have done better? (optional)</span>
            <textarea name="feedback" maxLength={1000} rows={3} {...tutorField("h-auto py-2.5")} />
          </label>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="ac-section">Type DELETE to confirm</span>
            <input name="confirm" autoComplete="off" required {...tutorField("md:max-w-xs")} />
          </label>
          {error && <InlineError>{error}</InlineError>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => setOpen(false)} disabled={pending} {...tutorButton("ghost", "w-full sm:w-auto")}>
              Keep my account
            </button>
            <button type="submit" disabled={pending} {...tutorButton("danger", "w-full sm:w-auto")}>
              {pending ? "Scheduling…" : "Schedule deletion in 30 days"}
            </button>
          </div>
        </form>
      )}
    </Panel>
  );
}
