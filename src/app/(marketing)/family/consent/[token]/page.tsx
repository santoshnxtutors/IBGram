import type { Metadata } from "next";

import { buttonVariants } from "@/components/ui/button";
import { guardianLinkFor } from "@/lib/student/guardian-consent";
import { MINOR_CONSENT_STATEMENT } from "@/lib/student/privacy";

import { confirmGuardianConsentAction } from "./actions";

/**
 * Where a guardian's demo-consent link lands. Public and token-gated: the
 * guardian needs no account. It reads and asks; `confirmGuardianConsentAction`
 * is the only write. Names nobody — a forwarded link must not tell a stranger
 * which child it is about.
 */
export const metadata: Metadata = {
  title: "Confirm a parent or guardian agreement",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const TAP = "mt-6 h-11 px-5 text-base";

const DEAD_END = {
  confirmed: {
    title: "Thank you — this is confirmed",
    body: "Your agreement is on record. Nothing else is needed for the free demo. A paid booking still needs a parent to agree from a linked IB Gram account.",
  },
  expired: {
    title: "This link has expired",
    body: "Confirmation links last seven days. The student can ask again when they next book.",
  },
  withdrawn: {
    title: "This request was withdrawn",
    body: "There is nothing to confirm. If you think that is wrong, message us.",
  },
  unknown: {
    title: "This link is not one of ours",
    body: "It may have been copied across incompletely — the whole link matters, including the long code at the end.",
  },
} as const;

export default async function GuardianConsentPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const code = (token ?? "").trim().slice(0, 100);
  const state = await guardianLinkFor(code, new Date());

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-14 sm:py-20">
      <p className="text-sm font-semibold uppercase tracking-wide text-primary">Parent or guardian</p>
      {state === "pending" ? (
        <>
          <h1 className="mt-2 text-3xl font-bold text-foreground sm:text-4xl">Please confirm your agreement</h1>
          <p className="mt-4 text-lg text-muted-foreground">
            A student under 18 asked for a free demo class and named you as their parent or guardian. If that is right,
            read the agreement below and confirm it.
          </p>
          <blockquote className="mt-5 rounded-lg border border-border bg-muted px-4 py-3 text-base text-foreground">
            {MINOR_CONSENT_STATEMENT}
          </blockquote>
          <form action={confirmGuardianConsentAction}>
            <input type="hidden" name="token" value={code} />
            <button type="submit" className={buttonVariants({ className: TAP })}>
              I agree — confirm
            </button>
          </form>
          <p className="mt-6 text-base text-muted-foreground">
            Not you, or you do not agree? Close this page and nothing is recorded in your name.
          </p>
        </>
      ) : (
        <>
          <h1 className="mt-2 text-3xl font-bold text-foreground sm:text-4xl">{DEAD_END[state].title}</h1>
          <p className="mt-4 text-lg text-muted-foreground">{DEAD_END[state].body}</p>
        </>
      )}
    </div>
  );
}
