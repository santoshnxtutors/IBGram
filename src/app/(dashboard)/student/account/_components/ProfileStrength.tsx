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

import { InlineError, Skeleton, TrackMeter } from "@/components/student";
import { profileChecklist, profileCompleteness } from "@/lib/student/home";
import { fetchMyStudentProfile, type StudentProfileView } from "@/lib/student/profile";

export function ProfileStrength() {
  const [profile, setProfile] = useState<StudentProfileView | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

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
  }, []);

  if (state === "loading") {
    return <Skeleton lines={1} height={44} className="mt-4" label="Loading your profile" />;
  }

  if (state === "failed") {
    return (
      <InlineError className="mt-4">
        Your profile could not be loaded. Your sign-in and password settings below still work.
      </InlineError>
    );
  }

  const checklist = profileChecklist(profile);
  const completeness = profileCompleteness(checklist);
  const missing = checklist.filter((field) => !field.done);

  return (
    <div className="mt-4 border-t pt-4" style={{ borderColor: "var(--ac-line)" }}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
        <p className="ac-section">PROFILE STRENGTH</p>
        <p className="ac-num tabular-nums font-semibold">{completeness}%</p>
      </div>
      <TrackMeter
        className="mt-2"
        value={completeness}
        tone={completeness === 100 ? "ok" : completeness >= 60 ? "info" : "warn"}
      />
      <p className="mt-2.5" style={{ color: "var(--ac-ink-2)" }}>
        {missing.length === 0
          ? "Everything is filled in. Tutors matched to you see the full picture."
          : `Still to add: ${missing.map((field) => field.label.toLowerCase()).join(", ")}.`}
      </p>
    </div>
  );
}
