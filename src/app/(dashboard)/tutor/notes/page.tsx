import type { Metadata } from "next";
import Link from "next/link";

import { EmptyInvite, NotMigrated, PageTitle, Panel, Section, tutorButton } from "@/components/tutor";

import { NoteDesk } from "./NoteDesk";
import { ParentReport } from "./ParentReport";
import { TeachingNav } from "../_lib/teaching-nav";
import { loadNoteDesk, loadReportStudents, tutorScope, type NoteDesk as NoteDeskData } from "../_lib/t3-data";

export const metadata: Metadata = { title: "Lesson notes" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

/** The recent end of the desk's sixty days, which is the part anybody reopens. */
const RECORDS_SHOWN = 12;

/**
 * Each pinned doubt, with the class it was pinned in.
 *
 * The note desk shows the board behind a doubt, and the board reader checks
 * the viewer against the class before it hands over a still — so the doubt
 * has to carry its class id to the client. It is added here because this is
 * where the desk's rows meet the client, and the desk passes doubts straight
 * through to `PinnedDoubts`.
 */
function withClass(desk: NoteDeskData): NoteDeskData {
  const tag = (rows: NoteDeskData["awaiting"]) =>
    rows.map((row) => ({
      ...row,
      doubts: row.doubts.map((doubt) => ({ ...doubt, sessionId: row.session.id })),
    }));
  return { ...desk, awaiting: tag(desk.awaiting), written: tag(desk.written) };
}

export default async function TutorNotesPage() {
  const scope = await tutorScope();
  const now = new Date();

  const [desk, students] = scope
    ? await Promise.all([loadNoteDesk(scope, now), loadReportStudents(scope)])
    : [null, null];

  /**
   * The classes whose record is worth opening: written up or waiting to be,
   * newest first. A class waiting for its write-up is included on purpose —
   * its board and pinned questions are already there, and they are what the
   * tutor writes the note from.
   */
  const records =
    desk && desk !== "migration-pending"
      ? [...desk.awaiting, ...desk.written]
          .sort((a, b) => (a.session.startsAt < b.session.startsAt ? 1 : -1))
          .slice(0, RECORDS_SHOWN)
      : [];

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title="Lesson notes"
        lede="What you taught, what you set, and what you privately thought. The family sees the topics and the homework; the private note stays with you, and the weekly report is built from the rest."
      >
        <TeachingNav />
      </PageTitle>

      {!scope ? (
        <EmptyInvite title="Your tutor profile is not set up yet">
          Lesson notes belong to a tutor profile. Once yours exists, the classes you teach appear here to write up.
        </EmptyInvite>
      ) : desk === "migration-pending" ? (
        <NotMigrated what="Lesson notes" />
      ) : (
        <>
          <NoteDesk desk={withClass(desk!)} />

          {records.length > 0 && (
            <Section label="What we covered">
              <p className="mb-3 max-w-[64ch] text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                Each class as it is kept instead of a recording: the boards the room saved, the questions your student
                pinned, and your note. Your private note is not on it.
              </p>
              <Panel>
                <ul>
                  {records.map((row, index) => (
                    <li
                      key={row.session.id}
                      className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3.5 md:px-5 ${index > 0 ? "border-t" : ""}`}
                      style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                          {row.session.subject} · {row.session.studentName}
                        </span>
                        <span className="tu-fig mt-0.5 block truncate text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                          {row.session.date} {row.session.clock}
                        </span>
                      </span>
                      <Link href={`/tutor/notes/${row.session.id}/`} {...tutorButton("ghost")}>
                        Open the record
                      </Link>
                    </li>
                  ))}
                </ul>
              </Panel>
            </Section>
          )}

          <ParentReport students={students === "migration-pending" || !students ? [] : students} />
        </>
      )}
    </div>
  );
}
