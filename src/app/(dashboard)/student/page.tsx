import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import "@/components/resources/resources.css";
import { Section, studentButton } from "@/components/student";
import { HomeResources } from "@/components/resources/Library";
import { getServerUser, isViewingAs } from "@/lib/auth/server";
import { SESSION_COOKIE, backendUrl } from "@/lib/backend-proxy";
import type { Booking, DemoRequest } from "@/lib/bookings/api";
import { listConversations } from "@/lib/chat/service";
import { loadMyZone } from "@/lib/sessions/student-zones";
import type { StudentProfileView } from "@/lib/student/profile";
import { libraryOf } from "@/lib/resources/library";
import { loadHomeInline } from "@/lib/student/home-inline";
import { loadStudentHome } from "@/lib/student/home-loader";

import { chatSummary, shapeHome, type HomeLoad } from "./_components/home-data";
import { StudentHomeClient } from "./_components/home-client";

/**
 * The reads the client half used to start only after hydration (bookings, demo
 * requests, profile, chat), done here in the same round as the rest. That was
 * the skeleton every student stared at: page, then hydrate, then four round
 * trips through /api/backend. Null under view-as, where the client shows its
 * notice instead of someone else's data.
 */
async function preloadClientHalf(userId: string): Promise<HomeLoad | null> {
  if (await isViewingAs()) return null;
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  // The same backend routes /api/backend/* proxies to, asked directly: only the
  // session cookie, which is all the backend authenticates by.
  const fromBackend = async <T,>(path: string): Promise<T> => {
    const res = await fetch(`${backendUrl()}/api/${path}`, {
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || body?.success === false) throw new Error(`backend ${path} answered ${res.status}`);
    return body.data as T;
  };
  return shapeHome(
    await Promise.allSettled([
      fromBackend<{ bookings: Booking[] }>("bookings/"),
      fromBackend<{ requests: DemoRequest[] }>("bookings/requests/"),
      fromBackend<StudentProfileView>("student-profile/me/"),
      listConversations(userId).then(chatSummary),
    ]),
  );
}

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

  const [home, inline, lib, preloaded, zone] = await Promise.all([
    loadStudentHome(user.id),
    loadHomeInline(user.id),
    libraryOf(user.id).catch(() => null),
    // A failure here is the client's old path, not a broken Home.
    preloadClientHalf(user.id).catch(() => null),
    loadMyZone(user.id),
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

  return (
    <StudentHomeClient
      firstName={user.firstName}
      home={home}
      inline={inline}
      resources={resources}
      preloaded={preloaded}
      savedZone={zone?.zone ?? null}
    />
  );
}
