"use client";

/**
 * One click, no form.
 *
 * This is the whole point of the dashboard job board: a tutor who is already
 * signed up re-typing their name, email and experience into the public
 * per-role form is why 60 live roles collect nothing. The application is built
 * on the server from what they have already told us.
 *
 * When something IS missing, the button is replaced by the sentence naming it
 * and a link to fix it — `applicationGaps` decides that on the server before
 * the button is painted, so the tutor is never told "no" after the tap.
 */

import { useState, useTransition } from "react";
import Link from "next/link";

import { tutorButton } from "@/components/tutor";

import type { T2Result } from "../_lib/t2-rules";
import { applyToRoleAction } from "../_lib/t2-actions";

export function ApplyButton({
  jobId,
  title,
  gaps,
}: {
  jobId: string;
  title: string;
  /** Sentences naming what the profile is still missing. Empty means ready. */
  gaps: string[];
}) {
  const [result, setResult] = useState<T2Result | null>(null);
  const [pending, start] = useTransition();

  if (gaps.length > 0) {
    return (
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1" style={{ color: "var(--ac-ink-2)" }}>
        Add {gaps.join(" and ")} before applying.
        <Link href="/tutor/profile" className="font-semibold underline underline-offset-2" style={{ color: "var(--ac-navy-500)" }}>
          Open my profile
        </Link>
      </p>
    );
  }

  if (result?.ok) {
    return (
      <p role="status" style={{ color: "var(--ac-ok)" }}>
        {result.message}
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          const form = new FormData();
          form.set("jobId", jobId);
          start(async () => setResult(await applyToRoleAction(form)));
        }}
        {...tutorButton("primary")}
      >
        {pending ? "Applying…" : "Apply"}
        <span className="sr-only"> for {title}</span>
      </button>
      {result && !result.ok && (
        <span role="alert" style={{ color: "var(--ac-danger)" }}>
          {result.error}
        </span>
      )}
    </div>
  );
}
