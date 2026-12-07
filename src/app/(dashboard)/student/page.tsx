import { redirect } from "next/navigation";

import { getServerUser } from "@/lib/auth/server";
import { loadHomeInline } from "@/lib/student/home-inline";
import { loadStudentHome } from "@/lib/student/home-loader";

import { StudentHomeClient } from "./_components/home-client";

/**
 * Student Home (studentplan.md §4.3, §4.4, §4.5, Phase S1).
 *
 * A server component that reads the database with the viewer's own id, and one
 * client child for the parts that genuinely need state — a ticking clock, the
 * notification panel, and the four endpoints that still have no server reader.
 *
 * ## Why the id is resolved here and not passed in
 *
 * `loadStudentHome` is called with `user.id` from the session cookie and never
 * with anything a client sent. Every query inside it filters on that id, which
 * is the difference between a dashboard and a leak: Home shows one family's
 * notifications, timetable, attendance and packages, and there is no
 * student-facing API for any of them — the right way to not build one is to
 * not need one.
 *
 * ## Why `now` comes back from the loader
 *
 * One clock, read once, used for the database window AND handed to the client
 * as its starting value — a `useState(() => Date.now())` down there would run
 * once during SSR and again during hydration with a different answer, and
 * every countdown derived from it would mismatch. It is read inside
 * `loadStudentHome` rather than here because this is a React component, and
 * `react-hooks/purity` is right to refuse an impure call during render.
 */
export const dynamic = "force-dynamic";

export default async function StudentHomePage() {
  const user = await getServerUser();
  // Signed out is the dashboard layout's job; this is the belt to its braces,
  // and it is also what tells TypeScript the id below exists.
  if (!user) redirect("/login");

  const [home, inline] = await Promise.all([loadStudentHome(user.id), loadHomeInline(user.id)]);

  return <StudentHomeClient firstName={user.firstName} home={home} inline={inline} />;
}
