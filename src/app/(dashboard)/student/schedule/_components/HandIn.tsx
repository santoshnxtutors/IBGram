"use client";

import { useState, useTransition } from "react";

import { HomeworkFiles } from "@/app/(dashboard)/tutor/homework/HomeworkFiles";
import { StatusDot, studentButton } from "@/components/student";
import { formatClassTime } from "@/lib/student/timezone";
import type { HomeworkFile, MyHomework } from "@/lib/tutor/homework";

import { handInHomeworkAction } from "./homework-actions";
import { dayInline } from "./when";

/**
 * Under one tracked homework: the tutor's files, what was handed in, the
 * tutor's mark on it — and the form to hand work in.
 *
 * Always a sibling of the board stills under the same homework, never their
 * parent: Excalidraw's menu items are buttons with no `type`, so inside this
 * form every one of them would hand the work in.
 */

const quiet = { color: "var(--ac-ink-3)" };

/**
 * The drop zone (docs/designstudent.md §7): the picker's own file input, drawn
 * as a large dashed box. A browser takes a file dropped anywhere on a file
 * input by itself, so this needs no drag script, and a tap still opens the
 * picker on a phone. Styled from here because the picker is shared with the
 * tutor's note desk.
 */
const DROP_ZONE = [
  "[&_input[type=file]]:block [&_input[type=file]]:min-h-24 [&_input[type=file]]:w-full",
  "[&_input[type=file]]:cursor-pointer [&_input[type=file]]:rounded-[var(--ac-radius-sm)] [&_input[type=file]]:p-4",
  "[&_input[type=file]]:border-2 [&_input[type=file]]:border-dashed [&_input[type=file]]:border-[var(--st-line-input)]",
  "[&_input[type=file]]:bg-[var(--ac-surface)] [&_input[type=file]:hover]:border-[var(--ac-navy-500)]",
  "[&_input[type=file]:disabled]:cursor-not-allowed [&_input[type=file]:disabled]:opacity-55",
  "[&_input[type=file]]:file:mr-3 [&_input[type=file]]:file:min-h-11 [&_input[type=file]]:file:rounded-[var(--ac-radius-sm)]",
  "[&_input[type=file]]:file:border [&_input[type=file]]:file:border-[var(--ac-line-strong)] [&_input[type=file]]:file:px-4",
  "[&_input[type=file]]:file:bg-[var(--ac-surface-2)] [&_input[type=file]]:file:font-semibold [&_input[type=file]]:file:text-[var(--ac-ink)]",
].join(" ");

function FileLinks({ files }: { files: HomeworkFile[] }) {
  return (
    <ul className="flex flex-col">
      {files.map((file) => (
        <li key={file.url} className="min-w-0">
          <a
            href={file.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 max-w-full items-center break-all font-semibold underline decoration-[1.5px] underline-offset-4"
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

  const submitted = handedIn ? formatClassTime(handedIn.submittedAt, zone, now) : null;
  const when = submitted ? `${dayInline(submitted.day)}, ${submitted.time} ${submitted.zoneLabel}` : null;

  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {homework.files.length > 0 && (
        <div className="min-w-0">
          <p className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
            Files from your tutor
          </p>
          <FileLinks files={homework.files} />
        </div>
      )}

      {handedIn &&
        (handedIn.reviewedAt ? (
          <div className="flex min-w-0 flex-col gap-1">
            <StatusDot tone="ok" label={handedIn.mark ? `Marked: ${handedIn.mark}` : "Marked"} />
            {handedIn.feedback && (
              <p className="max-w-[68ch] whitespace-pre-line" style={{ color: "var(--ac-ink-2)" }}>
                {handedIn.feedback}
              </p>
            )}
            <p className="text-[length:var(--ac-text-sm)]" style={quiet}>
              You handed it in {when}.
            </p>
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-1">
            <StatusDot tone="info" label="Waiting for your tutor's mark" />
            <p className="text-[length:var(--ac-text-sm)]" style={quiet}>
              You handed it in {when}.
              {/* A review of an earlier version stays readable, and is labelled as such. */}
              {(handedIn.mark || handedIn.feedback) &&
                ` Earlier version: ${[handedIn.mark, handedIn.feedback].filter(Boolean).join(" — ")}`}
            </p>
          </div>
        ))}

      {open ? (
        <form
          action={submit}
          className="flex min-w-0 flex-col gap-3 rounded-[var(--ac-radius-sm)] p-3.5"
          style={{ background: "var(--ac-surface-2)" }}
        >
          <div className="flex min-w-0 flex-col gap-1.5">
            <label
              htmlFor={`answer-${homework.id}`}
              className="text-[length:var(--ac-text-sm)] font-semibold"
              style={{ color: "var(--ac-ink-2)" }}
            >
              Your answer — optional if you attach your work
            </label>
            <textarea
              id={`answer-${homework.id}`}
              name="body"
              maxLength={4000}
              rows={4}
              defaultValue={handedIn?.body ?? ""}
              className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2.5 leading-relaxed max-md:text-[16px]"
              style={{ borderColor: "var(--st-line-input)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
            />
          </div>
          <div className={`min-w-0 ${DROP_ZONE}`}>
            <HomeworkFiles
              id={`work-${homework.id}`}
              name="files"
              label="Your work — drop photos of the pages or a file in the box, or choose them"
              initial={handedIn?.files ?? []}
              target={{ homeworkId: homework.id }}
              onBusyChange={setUploading}
            />
          </div>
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
