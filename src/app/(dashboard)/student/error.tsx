"use client";

import Link from "next/link";

import { PageTitle, studentButton } from "@/components/student";

/**
 * Any student page that throws. The error's message is never shown: it can
 * carry query text or internals, and the student cannot act on it anyway.
 *
 * The words are §9's fetch-failed row, split across the h1 and the lede so
 * they are not said twice; `role="alert"` announces them when the page swaps.
 */
export default function StudentError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div role="alert" className="min-w-0">
        <PageTitle title="Couldn’t load this page" lede="Check your connection and try again." />
      </div>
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
