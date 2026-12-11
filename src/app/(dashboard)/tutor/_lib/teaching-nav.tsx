"use client";

import { GroupNav } from "@/components/tutor/group-nav";

/**
 * The Classes group's pages (Timetable, Attendance, Lesson notes, Homework,
 * Availability, My library), as one strip under the page title. The list
 * itself lives in `components/tutor/nav.ts`, beside the rail that shows it.
 */
export function TeachingNav() {
  return <GroupNav group="classes" label="Teaching" />;
}
