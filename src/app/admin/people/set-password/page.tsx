import type { Metadata } from "next";

import { SetPasswordForm } from "./SetPasswordForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Set your password | IB Gram Admin",
  // Older links carry the token in the query; no link off this page may carry it in a Referer.
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * Where an emailed console sign-in link lands. Public: the single-use token in
 * the link is the gate, and the action checks it. Nothing is read or shown on
 * render, so a guessed or stale URL learns nothing.
 */
export default function SetPasswordPage() {
  return (
    <main className="grid min-h-screen place-items-center bg-[var(--ac-canvas)] px-4 py-10 text-[var(--ac-ink)]">
      <div className="w-full max-w-md">
        <SetPasswordForm />
      </div>
    </main>
  );
}
