"use client";

/**
 * The student's side of the parent-or-guardian agreement: ask, never grant.
 *
 * A client island only because the answer is a sentence to keep on screen —
 * "we have asked your parent" or "invite one first".
 */

import { useActionState } from "react";

import { InlineError, Toast, studentButton } from "@/components/student";
import { askParentForConsent, type AskParentResult } from "@/lib/student/consent-actions";

export function AskParentForConsent() {
  const [result, submit, pending] = useActionState<AskParentResult | null, FormData>(
    (previous, formData) => askParentForConsent(previous, formData),
    null,
  );

  return (
    <>
      <form action={submit} className="mt-3.5">
        <button type="submit" disabled={pending} {...studentButton("primary", "w-full sm:w-auto sm:px-7")}>
          {pending ? "Asking…" : "Ask my parent to agree"}
        </button>
      </form>
      {result && !result.ok && <InlineError className="mt-3">{result.message}</InlineError>}
      {result?.ok && <Toast message={result.message} tone="ok" />}
    </>
  );
}
