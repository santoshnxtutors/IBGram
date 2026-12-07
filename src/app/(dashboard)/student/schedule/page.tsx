import Link from "next/link";
import { redirect } from "next/navigation";

import { NotMigrated, PageTitle, Panel, ParentBand, Section, studentButton } from "@/components/student";
import { getServerUser } from "@/lib/auth/server";
import { activeCancellationPolicy } from "@/lib/settings/store";
import { loadStudentClasses } from "@/lib/student/classes-loader";
import { canOpen, childView, loadChildren, VIEW_SCOPES } from "@/lib/student/payments";

import { ChildClasses } from "./_components/ChildClasses";
import { ClassesBoard } from "./_components/ClassesBoard";

/**
 * Classes (studentplan.md §5, Phase S2).
 *
 * §5 gives this destination six things — upcoming · past · timetable ·
 * attendance · homework · resources — and S0 could only build two of them,
 * because the tables were not there. They are now. What changed with this
 * phase, concretely:
 *
 *   - **It reads the real model.** `TeachingSession` with its `Attendance`,
 *     `LessonNote` and `StudioRoom`, merged with the `DemoBooking` rows the
 *     page used to show on their own. A student has both kinds of class and
 *     the old page showed whichever half they happened to have.
 *   - **It is a server component.** The classes are read on the server —
 *     under the viewer's own id, or a child's the family rules allowed —
 *     through `loadStudentClasses`, instead of a client fetch against the
 *     bookings API. There is no student-facing classes endpoint and the right
 *     way not to build one is not to need one.
 *   - **Joining goes to the Studio.** `/studio/<teachingSessionId>`, which
 *     mints its own token per render and runs its own gate, from T−10m —
 *     when the tutor has a login to be seated with. A class whose tutor has
 *     none keeps its meeting link instead of a Join that would refuse.
 *   - **A past class links to its record**, `/student/schedule/<id>/`: the
 *     boards, topics, homework and pinned doubts kept in place of a recording.
 *
 * ## A parent's view of a child (`?child=`)
 *
 * The door the Payments page already had, asked through the same rule:
 * `childView`, over the children `loadChildren` lists, needing both `classes`
 * and `attendance`. A refusal reads nothing and names nobody. An allowed
 * child's classes are read under THEIR id and shown by `ChildClasses`, which
 * has nothing to press — every control on the student's own board acts as
 * the signed-in account. Resources stay off it: a tutor shares those with the
 * student, and unlike the lesson note nothing on them says the family may see.
 *
 * ## Why the clock and the clothes are split
 *
 * Everything that needs a timezone or a ticking clock is in `ClassesBoard`,
 * which is a client component for one reason: **the viewer's zone exists only
 * in the browser.** No column in the schema holds it, so a time rendered here
 * would be the deploy host's zone — the exact defect §S2 names a spec for.
 * Resources need no clock, so they stay on the server, where they cost no
 * JavaScript.
 *
 * ## There is no recording
 *
 * §S2, verbatim: *"There is no recording, by decision. Nothing in the UI may
 * imply a replay is coming."* The sentence at the foot of this page is that
 * decision, said once, instead of an empty Recordings tab that reads as
 * broken. It is the only honest thing to put there and it stays.
 *
 * ## What this page still reads the old way
 *
 *   - **Homework's words are the string on `LessonNote`**, which is what the
 *     loader reads. The tracked `Homework` row the note desk writes beside it
 *     — due date, files, hand-in — is fetched by the board itself, so a
 *     hand-in can re-read it without a page load. *Mark done* is still an
 *     `EventLog` row.
 *   - **The zone is the browser's.** `StudentProfile.contactTimezone` exists
 *     only alongside a contact window, so most students have none, and a
 *     student travelling needs the zone they are in rather than the one they
 *     set up.
 */

export const dynamic = "force-dynamic";

export default async function StudentClassesPage({
  searchParams,
}: {
  searchParams: Promise<{ rate?: string; child?: string | string[] }>;
}) {
  const user = await getServerUser();
  if (!user) redirect("/login");

  const { rate, child: asked } = await searchParams;

  const [children, policy] = await Promise.all([loadChildren(user.id), activeCancellationPolicy()]);
  const { child, refused } = childView(user.id, asked, children, VIEW_SCOPES.classes);

  if (refused) {
    /**
     * Refused with nothing: no name, no class, and the same sentence for a
     * child who is not this viewer's and an id that is nobody's, so the page
     * cannot be used to find out which ids are real.
     */
    return (
      <div className="flex flex-col gap-7">
        <PageTitle title="Classes" />
        <Panel className="px-4 py-4">
          <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            That is not one of your children
          </p>
          <p className="mt-1 max-w-[58ch]" style={{ color: "var(--ac-ink-2)" }}>
            You see a child&apos;s classes only while you are a parent or guardian in their household. Nothing about
            any other account is on this page.
          </p>
          <div className="mt-3.5">
            <Link href="/student/schedule" {...studentButton("ghost")}>
              Back to your classes
            </Link>
          </div>
        </Panel>
      </div>
    );
  }

  // Whose classes are on screen: the child the family rules just allowed, or
  // the viewer. Every query in the loader is keyed to this one id.
  const data = await loadStudentClasses(child?.studentId ?? user.id);

  if (child) {
    const childName = child.name ?? "your child";
    return (
      <div className="flex flex-col gap-7">
        <ParentBand
          childName={childName}
          switcher={
            <Link href="/student/schedule" {...studentButton("ghost")}>
              Your own classes
            </Link>
          }
        />
        <PageTitle
          title="Classes"
          lede={`What ${childName} has booked, what has happened, and whether they turned up.`}
          actions={
            canOpen(child, VIEW_SCOPES.money) ? (
              <Link href={`/student/payments?child=${encodeURIComponent(child.studentId)}`} {...studentButton("ghost")}>
                Their payments
              </Link>
            ) : undefined
          }
        />
        <ChildClasses
          childName={childName}
          classes={data.classes}
          attendance={data.attendance}
          migrated={data.migrated}
          serverNow={data.now}
        />
      </div>
    );
  }

  // The children whose classes this viewer may open, for the way in below.
  const viewable = children.filter((row) => canOpen(row, VIEW_SCOPES.classes));

  /**
   * One clock for the page, taken by the loader at the moment it read the rows.
   *
   * Not a `Date.now()` here: `react-hooks/purity` forbids it in a component,
   * and it would in any case be a different instant from the one the classes
   * were read at. The board starts its own ticking clock from this value, so
   * the HTML the server sent and the first client render agree about which
   * classes are still upcoming.
   */
  const serverNow = data.now;

  const bySubject = new Map<string, typeof data.resources>();
  for (const row of data.resources) {
    const key = row.subject?.trim() || "For you";
    const held = bySubject.get(key);
    if (held) held.push(row);
    else bySubject.set(key, [row]);
  }

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="Classes"
        lede="Everything booked, everything that has happened, and what was covered in each one."
        actions={
          <Link href="/student/tutors" {...studentButton("ghost")}>
            Book a class
          </Link>
        }
      />

      {/* A parent's way in to each child's classes. Only children the family
          rules let this viewer see are listed. */}
      {viewable.length > 0 && (
        <Section label="Your children">
          <Panel className="px-4 py-4">
            <p className="min-w-0" style={{ color: "var(--ac-ink-2)" }}>
              You are a parent or guardian in their household, so you can see their timetable, what was covered and
              whether they turned up.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {viewable.map((row) => (
                <Link
                  key={row.studentId}
                  href={`/student/schedule?child=${encodeURIComponent(row.studentId)}`}
                  {...studentButton("ghost", "max-w-[16rem]")}
                >
                  <span className="min-w-0 truncate">{row.name ?? "Unnamed account"}</span>
                </Link>
              ))}
            </div>
          </Panel>
        </Section>
      )}

      <ClassesBoard
        classes={data.classes}
        attendance={data.attendance}
        homeworkDoubts={data.homeworkDoubts}
        migrated={data.migrated}
        policy={{
          freeHours: policy.freeHours,
          lateFeePercent: policy.lateFeePercent,
          consumesSession: policy.consumesSession,
        }}
        serverNow={serverNow}
        rateId={typeof rate === "string" && rate ? rate : null}
      />

      <Section label="Resources">
        {!data.migrated ? (
          <NotMigrated what="Resources" />
        ) : bySubject.size === 0 ? (
          <Panel className="px-4 py-4">
            <p style={{ color: "var(--ac-ink-2)" }}>
              Worksheets, past papers and links your tutor shares will appear here, grouped by subject.
            </p>
          </Panel>
        ) : (
          <Panel className="px-4">
            <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
              {[...bySubject.entries()].map(([subject, rows]) => (
                <li key={subject} className="py-3.5">
                  <p className="ac-section">{subject}</p>
                  <ul className="mt-1.5 flex flex-col gap-1.5">
                    {rows.map((row) => (
                      <li
                        key={row.id}
                        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
                      >
                        <span className="min-w-0 flex-1 truncate" style={{ color: "var(--ac-ink)" }}>
                          {row.title}
                        </span>
                        {row.url ? (
                          <a
                            href={row.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            {...studentButton("quiet", "shrink-0")}
                          >
                            {row.kind === "link" ? "Open" : "Download"}
                          </a>
                        ) : (
                          /**
                           * A file whose asset row has gone keeps its name and
                           * loses its link. A "Download" that 404s is worse
                           * than a sentence saying so, because the student
                           * tries it the night before a test.
                           */
                          <span
                            className="shrink-0 text-[length:var(--ac-text-sm)]"
                            style={{ color: "var(--ac-ink-3)" }}
                          >
                            No longer available
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>

      <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        Classes are not recorded. There is no replay coming — what is kept instead is the board pages, the
        topics covered, the homework and the notes above, which is what you revise from.
      </p>
    </div>
  );
}
