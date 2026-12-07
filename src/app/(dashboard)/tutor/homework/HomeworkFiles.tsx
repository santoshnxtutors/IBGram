"use client";

import { useState } from "react";

import {
  HOMEWORK_FILE_ACCEPT,
  HOMEWORK_FILES_MAX,
  fileProblem,
  type HomeworkFile,
} from "@/lib/tutor/homework";

/**
 * Files on a piece of homework: the tutor's worksheet, or the student's work.
 *
 * Each file uploads the moment it is picked, through `files/route.ts` beside
 * this component, and the form that holds the picker saves the LIST — as JSON
 * in a hidden field named `name` — so the upload is never inside the 1 MB a
 * server action may carry. The surrounding form must not submit while
 * `onBusyChange` says an upload is running, or the file being uploaded is
 * silently left out.
 *
 * Shared by the tutor's note desk and the student's hand-in, which is why it
 * lives here rather than under either: one picker, one allow-list.
 */
export function HomeworkFiles({
  id,
  name,
  label,
  initial,
  target,
  onBusyChange,
}: {
  id: string;
  name: string;
  label: string;
  initial: HomeworkFile[];
  /** Whose folder the file goes into — the route checks the caller owns it. */
  target: { sessionId: string } | { homeworkId: string };
  onBusyChange: (busy: boolean) => void;
}) {
  const [files, setFiles] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(picked: File[]) {
    if (files.length + picked.length > HOMEWORK_FILES_MAX) {
      setError(`Attach at most ${HOMEWORK_FILES_MAX} files.`);
      return;
    }
    const refused = picked.map(fileProblem).find(Boolean);
    if (refused) {
      setError(refused);
      return;
    }

    setError(null);
    setBusy(true);
    onBusyChange(true);
    try {
      for (const file of picked) {
        const body = new FormData();
        body.set("file", file);
        for (const [key, value] of Object.entries(target)) body.set(key, value);
        const response = await fetch("/tutor/homework/files/", { method: "POST", body }).catch(() => null);
        const json = (await response?.json().catch(() => null)) as { file?: HomeworkFile; error?: string } | null;
        if (!response?.ok || !json?.file) {
          setError(json?.error ?? `"${file.name}" did not upload. Check your connection and try again.`);
          break;
        }
        const stored = json.file;
        setFiles((was) => [...was, stored]);
      }
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="ac-section">
        {label}
      </label>
      <input
        id={id}
        type="file"
        multiple
        accept={HOMEWORK_FILE_ACCEPT}
        disabled={busy || files.length >= HOMEWORK_FILES_MAX}
        onChange={(event) => {
          const picked = [...(event.currentTarget.files ?? [])];
          // Cleared so picking the same file again after removing it still fires.
          event.currentTarget.value = "";
          if (picked.length > 0) void upload(picked);
        }}
        className="min-h-11 min-w-0 text-[length:var(--ac-text-sm)]"
        style={{ color: "var(--ac-ink-2)" }}
      />
      <input type="hidden" name={name} value={JSON.stringify(files)} />

      {busy && (
        <p role="status" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          Uploading…
        </p>
      )}
      {error && (
        <p role="alert" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-danger)" }}>
          {error}
        </p>
      )}

      {files.length > 0 && (
        <ul className="flex flex-col gap-1">
          {files.map((file, index) => (
            <li key={file.url} className="flex min-w-0 flex-wrap items-center gap-x-3 text-[length:var(--ac-text-sm)]">
              <a
                href={file.url}
                target="_blank"
                rel="noopener noreferrer"
                className="min-w-0 truncate underline underline-offset-2"
                style={{ color: "var(--ac-navy-500)" }}
              >
                {file.name}
              </a>
              <button
                type="button"
                onClick={() => setFiles((was) => was.filter((_, at) => at !== index))}
                disabled={busy}
                className="min-h-11 font-semibold underline underline-offset-2"
                style={{ color: "var(--ac-ink-2)" }}
              >
                Remove<span className="sr-only"> {file.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
