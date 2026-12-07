"use client";

import { useState, useTransition } from "react";
import { Download } from "lucide-react";

import { InlineError, studentButton } from "@/components/student";

import { downloadMyStudentData } from "../security-actions";

/**
 * One click to a JSON copy of the sections listed above. The file is built
 * in the browser from what the action returned, so there is no download route
 * to get the scoping wrong on.
 */
export function DownloadMyData() {
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const download = () => {
    setError(null);
    setNote(null);
    start(async () => {
      const answer = await downloadMyStudentData();
      if (!answer.ok) {
        setError(answer.error);
        return;
      }
      const url = URL.createObjectURL(new Blob([answer.message], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `ibgram-my-data-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setNote("Downloaded. The file is JSON, one block per section listed above.");
    });
  };

  return (
    <>
      <button type="button" disabled={pending} onClick={download} {...studentButton("primary")}>
        <Download aria-hidden className="size-4" /> {pending ? "Building your file…" : "Download my data"}
      </button>
      {error && <InlineError className="w-full">{error}</InlineError>}
      {note && !error && (
        <p role="status" className="w-full text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ok)" }}>
          {note}
        </p>
      )}
    </>
  );
}
