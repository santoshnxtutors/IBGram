"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Field, InlineError, tutorButton, tutorField } from "@/components/tutor";

import { reviewHomeworkAction } from "../_lib/t3-actions";

/**
 * A mark, feedback, or both, on one piece of handed-in work.
 *
 * `version` is the hand-in the tutor is looking at. The action marks only
 * that one, so a student who hands in a corrected version mid-review gets it
 * read rather than stamped.
 */
export function ReviewForm({
  submissionId,
  version,
  mark,
  feedback,
}: {
  submissionId: string;
  version: string;
  mark: string | null;
  feedback: string | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  function submit(form: FormData) {
    setError(null);
    setSaved(null);
    start(async () => {
      form.set("submissionId", submissionId);
      form.set("submittedAt", version);
      const result = await reviewHomeworkAction(form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSaved(result.message);
      router.refresh();
    });
  }

  return (
    <form action={submit} className="mt-4 flex flex-col gap-3 border-t pt-4" style={{ borderColor: "var(--ac-line)" }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[160px_minmax(0,1fr)]">
        <Field id={`mark-${submissionId}`} label="Mark">
          <input
            id={`mark-${submissionId}`}
            name="mark"
            maxLength={40}
            defaultValue={mark ?? ""}
            placeholder="6/7, B+ or Good"
            {...tutorField()}
          />
        </Field>
        <Field id={`feedback-${submissionId}`} label="Feedback — your student reads this">
          <textarea
            id={`feedback-${submissionId}`}
            name="feedback"
            maxLength={4000}
            rows={2}
            defaultValue={feedback ?? ""}
            placeholder="Method is right. Redo question 4 — check the sign on the vertical component."
            {...tutorField("h-auto py-2")}
          />
        </Field>
      </div>

      {error && <InlineError>{error}</InlineError>}
      {saved && (
        <p role="status" className="text-[14px] font-semibold" style={{ color: "var(--tu-money)" }}>
          {saved}
        </p>
      )}

      <div>
        <button type="submit" disabled={pending} {...tutorButton("primary")}>
          {pending ? "Saving…" : mark || feedback ? "Update the review" : "Send the review"}
        </button>
      </div>
    </form>
  );
}
