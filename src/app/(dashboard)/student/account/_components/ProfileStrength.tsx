"use client";

/**
 * Profile strength, lifted out of `account/page.tsx` when that page became a
 * server component for Phase S6.
 *
 * Still a client component, and the reason is narrow: the only reader of a
 * student's profile is `/api/backend/student-profile/me/`, behind
 * `fetchMyStudentProfile`, which is a `"use client"` module. Reaching the same
 * rows from the server would mean a second mapping of `StudentProfile` that
 * could disagree with the API's — so the one piece of this page that needs a
 * fetch keeps it, and the rest of the page is server-rendered.
 *
 * The `.then()` shape is required: `react-hooks/set-state-in-effect` is
 * flow-insensitive and only accepts a promise continuation, with a `live`
 * guard so a fast unmount cannot set state on a gone component.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";

import { InlineError, Skeleton, TrackMeter } from "@/components/student";
import { profileChecklist, profileCompleteness } from "@/lib/student/home";
import { fetchMyStudentProfile, type StudentProfileView } from "@/lib/student/profile";

export function ProfileStrength() {
  const [profile, setProfile] = useState<StudentProfileView | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  // Bumped by Try again; the effect re-runs the read.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    fetchMyStudentProfile().then(
      (view) => {
        if (!live) return;
        setProfile(view);
        setState("ready");
      },
      () => {
        if (live) setState("failed");
      },
    );
    return () => {
      live = false;
    };
  }, [attempt]);

  if (state === "loading") {
    return <Skeleton lines={1} height={44} className="mt-5" label="Loading your profile" />;
  }

  if (state === "failed") {
    return (
      <InlineError
        className="mt-5"
        onRetry={() => {
          setState("loading");
          setAttempt((n) => n + 1);
        }}
      >
        Couldn’t load your profile strength. Check your connection and try again.
      </InlineError>
    );
  }

  const checklist = profileChecklist(profile);
  const completeness = profileCompleteness(checklist);
  const missing = checklist.filter((field) => !field.done);

  return (
    <div className="mt-5 border-t pt-5" style={{ borderColor: "var(--ac-line)" }}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
          Profile strength
        </p>
        <p className="ac-num font-bold" style={{ color: "var(--ac-navy-900)" }}>
          {completeness}%
        </p>
      </div>
      <TrackMeter className="mt-2.5" value={completeness} tone={completeness === 100 ? "ok" : "info"} />
      <p className="mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        {missing.length === 0
          ? "Everything is filled in. Tutors matched to you see the full picture."
          : "Tutors matched to you see this. Each gap takes a minute to fill."}
      </p>
      {/* A tick or an open ring and a word: never colour alone. Each gap links to its own field. */}
      <ul className="mt-2 grid gap-x-6 sm:grid-cols-2">
        {checklist.map((field) => (
          <li key={field.field} className="flex min-h-11 min-w-0 items-center gap-2.5">
            {field.done ? (
              <>
                <CheckCircle2 aria-hidden className="size-5 shrink-0" style={{ color: "var(--ac-ok)" }} />
                <span className="min-w-0" style={{ color: "var(--ac-ink-2)" }}>
                  {field.label}
                  <span className="sr-only"> — done</span>
                </span>
              </>
            ) : (
              <>
                <Circle aria-hidden className="size-5 shrink-0" style={{ color: "var(--ac-ink-3)" }} />
                <Link
                  href={`/student/profile#${field.field}`}
                  className="inline-flex min-h-11 min-w-0 items-center font-semibold underline underline-offset-4"
                  style={{ color: "var(--ac-navy-500)" }}
                >
                  Add {field.label.toLowerCase()}
                </Link>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
