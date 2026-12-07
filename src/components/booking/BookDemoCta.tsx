"use client";

import { useRouter } from "next/navigation";
import { BookOpen } from "lucide-react";
import { fetchCurrentUser } from "@/lib/auth/useCurrentUser";

const FIND_A_TUTOR = "/student/tutors/";

/**
 * Hero CTA. Booking needs a student account, so a guest is sent to sign up and
 * returned to Find a Tutor; a signed-in user goes straight there.
 *
 * Who is signed in is asked on click, not on mount: this button is on the home page and every
 * SEO page, and asking on mount was a /api/auth/me call per page view that also kept the
 * button disabled until it answered.
 */
export function BookDemoCta({ className, label = "Book a Demo" }: { className?: string; label?: string }) {
  const router = useRouter();

  const go = async () => {
    const user = await fetchCurrentUser();
    router.push(user ? FIND_A_TUTOR : `/signup/?role=student&returnTo=${encodeURIComponent(FIND_A_TUTOR)}`);
  };

  return (
    <button
      type="button"
      onClick={go}
      className={
        className ??
        "inline-flex h-14 items-center justify-center gap-2 rounded-xl border border-border bg-background/50 px-6 text-base font-bold text-foreground transition-all hover:border-primary/50 hover:bg-muted/30 md:text-lg"
      }
    >
      <BookOpen className="size-5" />
      {label}
    </button>
  );
}
