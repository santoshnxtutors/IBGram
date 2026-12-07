"use client";

import { useState, useTransition } from "react";

import { HomeworkFiles } from "@/app/(dashboard)/tutor/homework/HomeworkFiles";
import { StatusDot, studentButton } from "@/components/student";
import { formatClassTime } from "@/lib/student/timezone";
import type { HomeworkFile, MyHomework } from "@/lib/tutor/homework";

import { handInHomeworkAction } from "./homework-actions";

/**
 * Under one tracked homework: the tutor's files, what was handed in, the
 * tutor's mark on it — and the form to hand work in.
 *
 * Always a sibling of the board stills under the same homework, never their
 * parent: Excalidraw's menu items are buttons with no `type`, so inside this
 * form every one of them would hand the work in.
 */

const quiet = { color: "var(--ac-ink-3)" };

function FileLinks({ files }: { files: HomeworkFile[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {files.map((file) => (
        <li key={file.url} className="min-w-0 truncate">
          <a
            href={file.url}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2"
            style={{ color: "var(--ac-navy-500)" }}
          >
            {file.name}
          </a>
        </li>
      ))}
    </ul>
  );
}

export function HandIn({
  homework,
  zone,
  now,
  onDone,
}: {
  homework: MyHomework;
  zone: string;
  now: number;
  onDone: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const handedIn = homework.submission;

  function submit(form: FormData) {
    setError(null);
    start(async () => {
      form.set("homeworkId", homework.id);
      const result = await handInHomeworkAction(form);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      onDone(result.message);
    });
  }

  const when = handedIn ? formatClassTime(handedIn.submittedAt, zone, now).label : null;

  return (
    <div className="mb-3.5 flex min-w-0 flex-col gap-2 text-[length:var(--ac-text-sm)]">
      {homework.files.length > 0 && (
        <div className="min-w-0">
          <p style={quiet}>From your tutor:</p>
          <FileLinks files={homework.files} />
        </div>
      )}

      {handedIn &&
        (handedIn.reviewedAt ? (
          <div className="flex min-w-0 flex-col gap-1">
            <StatusDot tone="ok" label={handedIn.mark ? `Marked: ${handedIn.mark}` : "Marked"} />
            {handedIn.feedback && (
              <p className="whitespace-pre-line" style={{ color: "var(--ac-ink-2)" }}>
                {handedIn.feedback}
              </p>
            )}
            <p style={quiet}>You handed it in {when}.</p>
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-1">
            <StatusDot tone="info" label="Waiting for your tutor's mark" />
            <p style={quiet}>
              You handed it in {when}.
              {/* A review of an earlier version stays readable, and is labelled as such. */}
              {(handedIn.mark || handedIn.feedback) &&
                ` Earlier version: ${[handedIn.mark, handedIn.feedback].filter(Boolean).join(" — ")}`}
            </p>
          </div>
        ))}

      {open ? (
        <form action={submit} className="flex min-w-0 flex-col gap-2.5">
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={`answer-${homework.id}`} className="ac-section">
              Your answer — optional if you attach your work
            </label>
            <textarea
              id={`answer-${homework.id}`}
              name="body"
              maxLength={4000}
              rows={3}
              defaultValue={handedIn?.body ?? ""}
              className="w-full rounded-[var(--ac-radius-sm)] border px-2.5 py-2 max-md:text-[16px]"
              style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
            />
          </div>
          <HomeworkFiles
            id={`work-${homework.id}`}
            name="files"
            label="Your work — photos of the pages, or a file"
            initial={handedIn?.files ?? []}
            target={{ homeworkId: homework.id }}
            onBusyChange={setUploading}
          />
          {error && (
            <p role="alert" style={{ color: "var(--ac-danger)" }}>
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <button type="submit" disabled={pending || uploading} {...studentButton("primary")}>
              {pending ? "Handing in…" : uploading ? "Waiting for the upload…" : handedIn ? "Hand in this version" : "Hand it in"}
            </button>
            <button type="button" onClick={() => setOpen(false)} {...studentButton("quiet")}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div>
          <button type="button" onClick={() => setOpen(true)} {...studentButton(handedIn ? "quiet" : "ghost")}>
            {handedIn ? "Hand in a new version" : "Hand it in"}
          </button>
        </div>
      )}
    </div>
  );
}
