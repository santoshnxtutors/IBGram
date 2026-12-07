"use client";

import { InlineError, PageTitle, studentButton } from "@/components/student";

/**
 * Any student page that throws. The error's message is never shown: it can
 * carry query text or internals, and the student cannot act on it anyway.
 */
export default function StudentError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="flex flex-col gap-5">
      <PageTitle title="Something went wrong" />
      <InlineError>This page could not load. Nothing you did caused it.</InlineError>
      <div>
        <button type="button" onClick={reset} {...studentButton("primary")}>
          Try again
        </button>
      </div>
    </div>
  );
}
