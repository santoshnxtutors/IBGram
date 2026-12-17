import Link from "next/link";
import { redirect } from "next/navigation";

import "@/components/resources/resources.css";
import { Section, studentButton } from "@/components/student";
import { HomeResources } from "@/components/resources/Cover";
import { getServerUser } from "@/lib/auth/server";
import { libraryOf } from "@/lib/resources/library";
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
 *
 * ## Resources
 *
 * Rendered here, on the server, and handed to the client as a finished block.
 * A failure there (tables missing, DB hiccup) drops the block, never Home.
 */
export const dynamic = "force-dynamic";

/**
 * Coming back to this tab within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the student changes runs
 * a server action that calls revalidatePath, which drops the copy.
 * A reused copy's clock starts up to 30 seconds behind and catches up on its
 * next minute tick.
 */
export const unstable_dynamicStaleTime = 30;

export default async function StudentHomePage() {
  const user = await getServerUser();
  // Signed out is the dashboard layout's job; this is the belt to its braces,
  // and it is also what tells TypeScript the id below exists.
  if (!user) redirect("/login");

  const [home, inline, lib] = await Promise.all([
    loadStudentHome(user.id),
    loadHomeInline(user.id),
    libraryOf(user.id).catch(() => null),
  ]);

  const resources =
    lib && !lib.empty ? (
      <Section
        label="Resources"
        count={lib.owned.length || undefined}
        action={
          <Link href="/student/resources/" {...studentButton("quiet")}>
            {lib.owned.length ? "All your resources" : "Browse resources"}
          </Link>
        }
      >
        <HomeResources owned={lib.owned} starter={lib.starter} />
      </Section>
    ) : null;

  return <StudentHomeClient firstName={user.firstName} home={home} inline={inline} resources={resources} />;
}
