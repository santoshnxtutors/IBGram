import type { Metadata } from "next";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { prisma } from "@/lib/db";
import { getServerUser } from "@/lib/auth/server";
import { inviteState, type InviteState } from "@/lib/student/family";
import { isMissingSchema } from "@/lib/student/payments";

import { AcceptForm } from "./AcceptForm";

/**
 * Where a parent's family link lands (studentplan.md §S6).
 *
 * §S6 asks for "a passwordless family link for a parent who will not create an
 * account". This is the page at the end of it.
 *
 * ## It reads, it does not spend
 *
 * The token is single-use, and every mail client fetches a URL in an email
 * before a human clicks it. So this page only looks the invite up and reports
 * its state; `acceptParentInvite` in `actions.ts` is a POST, and it is the only
 * thing that writes.
 *
 * ## It names nobody
 *
 * Not the child, not the household, not the address the link went to. A link in
 * an email gets forwarded, and the holder is only PRESUMED to be the invited
 * parent until they sign in with the address it was sent to — which is exactly
 * the check `acceptInvite` makes. Until then, naming the child would hand a
 * stranger the one fact worth protecting. The email that carried this link went
 * to the chosen address and could say more; this page cannot.
 *
 * ## Signing in is required, and that is not a contradiction
 *
 * "Passwordless" is about the link being the credential rather than a password
 * the parent has to invent. The membership still has to attach to an account,
 * and the address on that account is the second factor behind the token — so an
 * unsigned visitor is sent to `/login?returnTo=` and comes straight back here.
 */
export const metadata: Metadata = {
  title: "Accept a family link",
  // Never indexed, never followed: the URL contains a credential.
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/** What the page says before anything is spent. `pending` is the only state
 *  with a button; the rest are dead ends with the next step in the sentence. */
const DEAD_END: Record<Exclude<InviteState, "pending">, { title: string; body: string }> = {
  accepted: {
    title: "This link has already been used",
    body: "Sign in with the email address it was sent to and the account is already there. If that is not you, ignore this page.",
  },
  revoked: {
    title: "This link was withdrawn",
    body: "The student took it back, so it no longer works. Ask them to send you a new one.",
  },
  expired: {
    title: "This link has expired",
    body: "Family links last seven days. Ask the student to send you a new one — it takes them a moment.",
  },
  unreadable: {
    title: "We cannot read this link",
    body: "Something is wrong with our copy of it, so we will not use it. Please ask for a new one and tell us it happened.",
  },
};

/** 44px and a readable size, overriding the button's 32px default. One action
 *  per screen here, usually tapped on a phone from an email. */
const TAP = "mt-6 h-11 px-5 text-base";

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-14 sm:py-20">
      <p className="text-sm font-semibold uppercase tracking-wide text-primary">Family access</p>
      <h1 className="mt-2 text-3xl font-bold text-foreground sm:text-4xl">{title}</h1>
      {children}
    </div>
  );
}

export default async function AcceptFamilyInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // Already URL-decoded by the router. Not decoded a second time: a token is
  // base64url, so there is nothing to decode, and `decodeURIComponent` on a
  // stray `%` in a mistyped URL throws a 500 where this page should simply say
  // the link is not one of ours.
  const code = (token ?? "").trim();

  let row: { expiresAt: Date; acceptedAt: Date | null; revokedAt: Date | null } | null = null;
  let tableMissing = false;
  try {
    row = code
      ? await prisma.parentInvite.findUnique({
          where: { token: code },
          select: { expiresAt: true, acceptedAt: true, revokedAt: true },
        })
      : null;
  } catch (error) {
    // A missing table degrades to "we cannot check this right now", which is
    // true. Anything else — the database merely being down — keeps throwing,
    // because telling a parent their link is invalid when we never looked is
    // the one answer that sends them to support with the wrong problem.
    if (!isMissingSchema(error)) throw error;
    tableMissing = true;
  }

  if (tableMissing) {
    return (
      <Shell title="We cannot check this link right now">
        <p className="mt-4 text-lg text-muted-foreground">
          Family links are not switched on for this site yet. Nothing is wrong with your link — please message us and
          we will sort it out.
        </p>
        <Link
          href="/contact-us"
          className={buttonVariants({ className: TAP })}
        >
          Message us
        </Link>
      </Shell>
    );
  }

  if (!row) {
    return (
      <Shell title="This link is not one of ours">
        <p className="mt-4 text-lg text-muted-foreground">
          It may have been withdrawn, or copied across incompletely — the whole link matters, including the long code
          at the end. Ask whoever sent it to send you a new one.
        </p>
      </Shell>
    );
  }

  /**
   * One instant, read once and passed in, like the account page. `inviteState`
   * takes `now` rather than reading a clock so a link one millisecond past its
   * deadline reads the same here as it will in the action.
   */
  const state = inviteState(row, new Date());

  if (state !== "pending") {
    const dead = DEAD_END[state];
    return (
      <Shell title={dead.title}>
        <p className="mt-4 text-lg text-muted-foreground">{dead.body}</p>
        <Link
          href="/login"
          className={buttonVariants({ variant: "outline", className: TAP })}
        >
          Sign in
        </Link>
      </Shell>
    );
  }

  const user = await getServerUser();

  if (!user) {
    return (
      <Shell title="A student has given you access to their account">
        <p className="mt-4 text-lg text-muted-foreground">
          Sign in with the email address this link was sent to, and you will come straight back here to accept it.
        </p>
        <Link
          // The trailing slash matters: `trailingSlash: true` means the bare
          // path 308s, and bouncing a signed-in parent through a redirect after
          // login is a chance for the returnTo to be dropped.
          href={`/login?returnTo=${encodeURIComponent(`/family/accept/${encodeURIComponent(code)}/`)}`}
          className={buttonVariants({ className: TAP })}
        >
          Sign in to accept
        </Link>
        <p className="mt-6 text-base text-muted-foreground">
          No account yet? Sign in with this address and choose &ldquo;create an account&rdquo; — use the same address
          the link was sent to, or it will not match.
        </p>
      </Shell>
    );
  }

  return (
    <Shell title="A student has given you access to their account">
      <p className="mt-4 text-lg text-muted-foreground">
        Once you accept, you will see their timetable and classes, whether they turned up, and their invoices,
        packages and payments.
      </p>
      <p className="mt-3 text-base text-muted-foreground">
        You will not see their messages with tutors unless they have chosen to share those. They can change what is
        shared, or remove you, at any time.
      </p>
      <p className="mt-3 text-base text-muted-foreground">
        You are signed in as <strong className="font-semibold text-foreground">{user.email}</strong>. The link only
        works for the address it was sent to.
      </p>
      <AcceptForm token={code} />
    </Shell>
  );
}
