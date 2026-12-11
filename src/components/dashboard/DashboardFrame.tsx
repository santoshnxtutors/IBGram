"use client";

/**
 * Picks the shell for a `(dashboard)` route.
 *
 * The `(dashboard)` layout is a server component and cannot read the path, so
 * the choice happens here, on the client, from `usePathname`.
 *
 * ## Why this lives in `components/dashboard/` and not in either shell
 *
 * It used to sit inside `components/tutor/shell.tsx`, which was fine while
 * there was one real shell. Choosing between the tutor shell and the student
 * shell from inside the tutor shell makes `tutor → student → tutor` — and a
 * circular import between two `"use client"` modules resolves to `undefined`
 * for whichever side is still initialising, which renders as "Element type is
 * invalid" on whichever route happens to load first. It is a real failure that
 * appears to be about React.
 *
 * So the chooser knows about both shells and neither shell knows about the
 * chooser.
 *
 * NOTE: `"use client"`. It must never value-import a module that imports
 * `server-only` — `import type` only. A value import here takes down every
 * page in the route group with a 500.
 */

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";

import { StudentShell } from "@/components/student/shell";
import { TutorShell } from "@/components/tutor/shell";

/** Trailing slashes are on in this app, so every pathname arrives with one. */
function trim(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

export function DashboardFrame({
  name,
  parentView = false,
  children,
}: {
  name: string;
  /** The student rail's "Parent view" link: only for someone with a linked child. */
  parentView?: boolean;
  children: ReactNode;
}) {
  const path = trim(usePathname());

  /**
   * The classroom gets NO dashboard chrome.
   *
   * It is under `(dashboard)` but its path is `/studio/…`, and it must not get
   * either shell. Two reasons:
   *
   *   1. **A student and a tutor open the same route.** One classroom, both
   *      roles — the role comes from the participant row, not from the URL. A
   *      tutor navigation rail would be wrong for half the people in the room,
   *      and a student one wrong for the other half.
   *   2. **Width is the scarce resource in there.** A navigation rail takes it from
   *      the video, the board and the past paper, and a nav link is the one
   *      thing nobody wants mid-lesson. Leaving the room is what the Leave
   *      button is for, and it writes attendance on the way out — which a
   *      sidebar link would skip.
   *
   * The auth gate still applies: this returns bare children from INSIDE the
   * `(dashboard)` layout, which has already redirected anybody signed out.
   */
  if (path === "/studio" || path.startsWith("/studio/")) return <>{children}</>;

  if (path === "/tutor" || path.startsWith("/tutor/")) {
    return <TutorShell name={name}>{children}</TutorShell>;
  }

  /**
   * `student/` and `parent/` (phase14's read-only family portal, which shares
   * the student rail) are the other folders in the group, so this is their
   * branch rather than a fallback. A new folder needs a branch of its own above this
   * one or it quietly gets the student rail — `__tests__/dashboard-frame.test.tsx`
   * fails until it has one.
   */
  return (
    <StudentShell name={name} parentView={parentView}>
      {children}
    </StudentShell>
  );
}
