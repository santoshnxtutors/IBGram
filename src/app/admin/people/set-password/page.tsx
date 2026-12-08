import type { Metadata } from "next";

import { SetPasswordForm } from "./SetPasswordForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Set your password | IB Gram Admin",
  // The token is in this page's URL; no link off it may carry it in a Referer.
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * Where an emailed console sign-in link lands. Public: the single-use token in
 * the link is the gate, and the action checks it. Nothing is read or shown on
 * render, so a guessed or stale URL learns nothing.
 */
export default async function SetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;

  return (
    <main className="grid min-h-screen place-items-center bg-[var(--ac-canvas)] px-4 py-10 text-[var(--ac-ink)]">
      <div className="w-full max-w-md">
        <SetPasswordForm token={typeof token === "string" ? token : ""} />
      </div>
    </main>
  );
}
