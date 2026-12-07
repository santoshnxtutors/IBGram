"use client";

/**
 * The one button that spends a family link.
 *
 * A client island only because the outcome is a sentence the parent has to
 * read: `useActionState` keeps the refusal on screen beside the button that
 * produced it, where a redirect would lose "this link was sent to a different
 * email address" — the single most useful thing we can say to somebody holding
 * a forwarded link.
 *
 * Styled with `buttonVariants` and the semantic tokens, not with a colour of
 * its own: this page sits in the marketing shell, which has a dark theme, and a
 * hard-coded grey would be invisible in it.
 */

import Link from "next/link";
import { useActionState } from "react";

import { buttonVariants } from "@/components/ui/button";

import { acceptParentInvite, type AcceptResult } from "./actions";

/** 44px, overriding the default 32px: this is the one action on the page and a
 *  parent is most likely tapping it on a phone. `buttonVariants` merges rather
 *  than concatenates, so the override wins. */
const TAP = "h-11 px-5 text-base";

export function AcceptForm({ token }: { token: string }) {
  const [result, submit, pending] = useActionState<AcceptResult | null, FormData>(
    (previous, formData) => acceptParentInvite(previous, formData),
    null,
  );

  if (result?.ok) {
    return (
      <div className="mt-6">
        {/* role="status" so the outcome reaches a screen reader, which a
            paragraph that merely appears does not. */}
        <p role="status" className="text-base text-muted-foreground">
          {result.message}
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <Link href="/student/account" className={buttonVariants({ className: TAP })}>
            Open the account
          </Link>
        </div>
      </div>
    );
  }

  return (
    <form action={submit} className="mt-6">
      <input type="hidden" name="token" value={token} />
      {result && !result.ok && (
        <p role="alert" className="mb-4 rounded-lg border border-border bg-muted px-4 py-3 text-base text-foreground">
          {result.message}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={pending} className={buttonVariants({ className: TAP })}>
          {pending ? "Linking you…" : "Accept and link my account"}
        </button>
        <Link href="/contact-us" className={buttonVariants({ variant: "outline", className: TAP })}>
          I was not expecting this
        </Link>
      </div>
    </form>
  );
}
