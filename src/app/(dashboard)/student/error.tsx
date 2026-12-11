"use client";

import Link from "next/link";

import { InlineError, PageTitle, studentButton } from "@/components/student";

/**
 * Any student page that throws. The error's message is never shown: it can
 * carry query text or internals, and the student cannot act on it anyway.
 */
export default function StudentError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <PageTitle title="This page didn’t load" />
      <InlineError>
        Something went wrong on our side while loading it. Nothing you did caused it, and nothing you have saved is
        lost.
      </InlineError>
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={reset} {...studentButton("primary")}>
          Try again
        </button>
        <Link href="/student/" {...studentButton("ghost")}>
          Go to Home
        </Link>
      </div>
      <p className="max-w-[62ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        Still not loading after a minute?{" "}
        <Link
          href="/student/messages/"
          className="font-semibold underline underline-offset-2"
          style={{ color: "var(--ac-navy-500)" }}
        >
          Message the IBGram team
        </Link>{" "}
        and tell them which page it was.
      </p>
    </div>
  );
}
