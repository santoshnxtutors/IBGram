"use client";

import { useState, useTransition } from "react";
import { Share2 } from "lucide-react";

import { EmptyInvite, InlineError, Panel, Section, TrackMeter, tutorButton } from "@/components/tutor";

// `import type` only. `../../_lib/t5-data` is a `server-only` module and a
// VALUE import of it from a client component poisons the whole route group —
// every page in it returns a 500. The type is erased at compile time.
import type { SubjectProgress } from "../../_lib/t5-data";
import { shareProgressWithParent } from "../../_lib/t5-actions";
import { trackRatio } from "../../_lib/t5-view";

/**
 * Progress per subject, and the one control that shares it with the parent.
 *
 * Sharing flips `LessonNote.sharedWithParent` on the notes in that subject. It
 * moves the SHARED half only — the private note stays private, because it is a
 * different column and not a flag on one body of text.
 */
export function ProgressSharing({
  studentId,
  progress,
  writable,
}: {
  studentId: string;
  progress: SubjectProgress[];
  writable: boolean;
}) {
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const toggle = (subject: string, share: boolean) => {
    setResult(null);
    setBusy(subject);
    start(async () => {
      const form = new FormData();
      form.set("studentId", studentId);
      form.set("subject", subject);
      form.set("share", share ? "on" : "off");
      const answer = await shareProgressWithParent(form);
      setResult(answer.ok ? { ok: true, text: answer.message } : { ok: false, text: answer.error });
      setBusy(null);
    });
  };

  return (
    <Section label="Progress">
      {progress.length === 0 ? (
        <EmptyInvite title="Nothing to show yet">
          Progress is built from your lesson notes and your registers. Write a note on the next class and this fills
          itself in.
        </EmptyInvite>
      ) : (
        <Panel>
          <ul>
            {progress.map((row, index) => {
              const ratio = trackRatio(row.attendance);
              const allShared = row.shareable > 0 && row.shared === row.shareable;
              return (
                <li
                  key={row.subject}
                  className={`px-4 py-4 md:px-5 ${index > 0 ? "border-t" : ""}`}
                  style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <span className="min-w-0 truncate font-semibold" style={{ color: "var(--ac-navy-900)" }}>
                      {row.subject}
                    </span>
                    <span className="tu-fig text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                      {row.classes} {row.classes === 1 ? "class" : "classes"}
                      {row.mark ? ` · your mark ${row.mark.value}/5` : ""}
                    </span>
                  </div>

                  <div className="mt-2 flex items-center gap-3">
                    <span className="min-w-0 flex-1">
                      <TrackMeter value={ratio ?? 0} tone={(ratio ?? 1) < 0.8 ? "warn" : "ok"} />
                    </span>
                    <span className="tu-fig shrink-0 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                      {row.attendance.of ? `${Math.round((ratio ?? 0) * 100)}% attendance` : "not marked"}
                    </span>
                  </div>

                  <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                    <button
                      type="button"
                      disabled={!writable || pending || row.shareable === 0}
                      onClick={() => toggle(row.subject, !allShared)}
                      {...tutorButton(allShared ? "ghost" : "primary", "w-full sm:w-auto")}
                    >
                      <Share2 aria-hidden className="size-4" />
                      {busy === row.subject && pending
                        ? "Saving…"
                        : allShared
                          ? "Stop sharing with the parent"
                          : "Share with the parent"}
                    </button>
                    <span className="min-w-0 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                      {row.shareable === 0
                        ? "No lesson notes in this subject yet."
                        : !writable
                          ? "This student has finished with you, so the record is read-only."
                          : `${row.shared} of ${row.shareable} notes shared. Your private notes are never included.`}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </Panel>
      )}

      {result && !result.ok && <InlineError className="mt-3">{result.text}</InlineError>}
      {result?.ok && (
        <p
          role="status"
          className="mt-3 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[14px]"
          style={{ background: "var(--tu-money-soft)", color: "var(--tu-money)" }}
        >
          {result.text}
        </p>
      )}
    </Section>
  );
}
