import Link from "next/link";
import { Gauge, MessageSquare } from "lucide-react";

import {
  EmptyInvite,
  MetricRail,
  NotMigrated,
  PageTitle,
  Panel,
  Section,
  Spine,
  StatusDot,
  TrackMeter,
  tutorButton,
  type Metric,
} from "@/components/tutor";
import { threadHref } from "@/components/threads/deep-link";

import { loadRoster, type RosterRow } from "../_lib/t5-data";
import { trackRatio } from "../_lib/t5-view";
import { BroadcastComposer } from "./BroadcastComposer";

export const dynamic = "force-dynamic";

/**
 * One grid template, used by the header strip and by every row.
 *
 * The §UI standard: every column declares a width, or none may. Below 1280px
 * none of them do — the row restacks into a name and a wrapped line of facts,
 * because seven columns on a 360px phone is a horizontal scrollbar wearing a
 * table's clothes.
 *
 * `xl`, not `md`: the five figure columns, their gaps and the row padding take
 * 624px before the name gets any, and the 240px side rail is already open from
 * `md`. At 768px the Student column measured 0px wide (no names at all) and the
 * panel clipped Last class and Next class off the right edge; the grid only
 * leaves the name a usable width from about 1160px.
 */
const COLS = "xl:grid xl:grid-cols-[minmax(0,1fr)_92px_84px_100px_118px_118px] xl:items-center xl:gap-x-4";

/**
 * The slot after each row that holds its Message button.
 *
 * Outside the row's own link, because a link inside a link is invalid HTML: the
 * parser splits the two apart and hydration fails. Every row and the header
 * strip reserve it, with or without a thread, so the six columns stay level
 * down the whole table.
 */
const TRAIL = "mr-3 w-11 shrink-0";

const day = (date: Date | null) =>
  date ? date.toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "—";

const pct = (ratio: number | null) => (ratio === null ? "—" : `${Math.round(ratio * 100)}%`);

/**
 * The period a student's live packages cover.
 *
 * Said in full — a start and an end — because "to 27 Feb" on its own does not
 * tell a tutor whether an assignment has begun. An open-ended package says so
 * rather than being given an end date it does not have.
 */
const periodOf = (pack: RosterRow["pack"]): string | null => {
  if (!pack) return null;
  const from = day(pack.startsAt);
  return pack.expiresAt ? `${from} – ${day(pack.expiresAt)}` : `from ${from}, no end date`;
};

export default async function TutorStudentsPage() {
  const roster = await loadRoster();

  if (!roster) {
    return (
      <div className="flex flex-col gap-7">
        <PageTitle title="Your students" lede="Everyone you teach, and everyone you have taught." />
        <EmptyInvite
          title="Create your tutor profile first"
          action={
            <Link href="/tutor/profile" {...tutorButton("primary")}>
              Start my profile
            </Link>
          }
        >
          Your roster is built from the classes attached to your tutor profile, so that has to exist first.
        </EmptyInvite>
      </div>
    );
  }

  const { rows, subjects } = roster;
  const active = rows.filter((row) => row.status === "active");
  const taught = rows.reduce((sum, row) => sum + row.classesTaught, 0);
  const marked = rows.flatMap((row) => (row.attendance.of ? [trackRatio(row.attendance)!] : []));
  const attendance = marked.length ? marked.reduce((a, b) => a + b, 0) / marked.length : null;

  const metrics: Metric[] = [
    { id: "active", label: "Teaching now", value: active.length, hint: "a class booked or sessions left" },
    { id: "all", label: "Taught ever", value: rows.length },
    { id: "classes", label: "Classes given", value: taught },
    {
      id: "attendance",
      label: "Attendance",
      value: pct(attendance),
      hint: attendance === null ? "no registers marked yet" : "across every student",
      tone: attendance !== null && attendance < 0.8 ? "attention" : "default",
    },
  ];

  return (
    <div className="flex flex-col gap-7">
      <PageTitle
        title="Your students"
        lede="Built from your own classes — who you teach, how they are doing, and when you next meet."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/tutor/standing" {...tutorButton("ghost")}>
              <Gauge className="size-4" /> Your standing
            </Link>
            <Link href="/tutor/messages" {...tutorButton("ghost")}>
              <MessageSquare className="size-4" /> Messages
            </Link>
          </div>
        }
      />

      {roster.missing && <NotMigrated what="the teaching, packages and family tables" />}

      <MetricRail metrics={metrics} />

      <BroadcastComposer
        subjects={subjects}
        activeCount={active.length}
        allCount={rows.length}
        disabled={rows.length === 0}
      />

      <Section label={`Roster · ${rows.length}`}>
        {rows.length === 0 ? (
          <EmptyInvite
            title="No students yet"
            action={
              <Link href="/tutor/reviews" {...tutorButton("primary")}>
                Get my review link
              </Link>
            }
          >
            The moment a class is booked with you, that student appears here with their subject, their attendance and
            the date you next meet. Nothing to set up.
          </EmptyInvite>
        ) : (
          <Panel>
            {/* The same `pl-3` the Spine adds to every row, and the same
                trailing slot, so the header columns sit exactly over the
                figures they name. */}
            <div className="hidden border-b pl-3 xl:flex" style={{ borderColor: "var(--ac-line)" }}>
              <div
                className={`min-w-0 flex-1 px-4 py-2 text-[length:var(--ac-text-xs)] font-semibold uppercase tracking-wide ${COLS}`}
                style={{ color: "var(--ac-ink-3)" }}
              >
                <span>Student</span>
                <span>Attendance</span>
                <span>Your mark</span>
                <span>Sessions</span>
                <span>Last class</span>
                <span>Next class</span>
              </div>
              <span aria-hidden className={TRAIL} />
            </div>

            <ul>
              {rows.map((row, index) => (
                <li key={row.id} className={index > 0 ? "border-t" : ""} style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}>
                  <Spine state={row.status === "active" ? "active" : "idle"} className="flex items-center">
                    <Link
                      href={`/tutor/students/${row.id}`}
                      className={`block min-w-0 flex-1 px-4 py-3 ${COLS}`}
                      aria-label={`Open ${row.displayName}'s record`}
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                          {row.displayName}
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                          <span className="truncate">{row.subject ?? "Tuition"}</span>
                          <StatusDot tone={row.status === "active" ? "ok" : "idle"} label={row.status === "active" ? "active" : "past"} />
                          {/* The period the package runs for, from the package
                              itself. Only when there is one — a student who is
                              simply booking classes has no period to state. */}
                          {periodOf(row.pack) && <span className="truncate">{periodOf(row.pack)}</span>}
                          {/* Last message lives on the name line rather than
                              in a seventh column: it is context for the
                              person, not a figure to compare across rows. */}
                          <span className="truncate">
                            {row.lastMessageAt ? `messaged ${day(row.lastMessageAt)}` : "never messaged"}
                          </span>
                          {/* A student with a live package and no class in the
                              diary. Said in words, because the six columns
                              beside it are all "—" and six dashes do not
                              explain themselves. */}
                          {!row.lastSessionAt && !row.nextSessionAt && (
                            <span className="truncate" style={{ color: "var(--ac-warn)" }}>
                              {row.assignedAt
                                ? `assigned ${day(row.assignedAt)} · no class booked yet`
                                : "no class booked yet"}
                            </span>
                          )}
                        </span>
                      </span>

                      {/* Below 1280px the six columns become one wrapped line of
                          labelled facts: readable at 360px and beside the side
                          rail on a tablet, no sideways scroll, nothing clipped. */}
                      <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[length:var(--ac-text-xs)] xl:hidden" style={{ color: "var(--ac-ink-2)" }}>
                        <span>Attendance {pct(trackRatio(row.attendance))}</span>
                        <span>Mark {row.mark ? `${row.mark.value}/5` : "—"}</span>
                        <span className="t5-sessions">
                          {row.pack
                            ? `${row.pack.used}/${row.pack.total} taught, ${row.pack.left} left`
                            : "no package"}
                        </span>
                        {/* Last as well as Next: below 1280px this line is the
                            only layout, and "last class" is a roster fact §T5
                            requires — a tablet user would otherwise never see it. */}
                        <span>Last {day(row.lastSessionAt)}</span>
                        <span>Next {day(row.nextSessionAt)}</span>
                      </span>

                      <span className="hidden xl:block">
                        <TrackMeter
                          value={trackRatio(row.attendance) ?? 0}
                          tone={(trackRatio(row.attendance) ?? 1) < 0.8 ? "warn" : "ok"}
                        />
                        <span className="ac-num mt-1 block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                          {row.attendance.of ? `${row.attendance.n}/${row.attendance.of}` : "—"}
                        </span>
                      </span>
                      <span className="ac-num hidden xl:block" style={{ color: "var(--ac-ink-2)" }}>
                        {row.mark ? `${row.mark.value}/5` : "—"}
                      </span>
                      {/* Used of total, with what is left under it: together
                          they are the only honest answer to "how far through
                          this package am I", because "8 left" reads the same on
                          a half-taught 20 and an untouched 8.
                          `t5-sessions-count` is a test hook, not a style — the
                          mark cell one column over also renders "4/5", so the
                          pair cannot be found by its shape. */}
                      <span className="hidden xl:block">
                        {row.pack ? (
                          <>
                            <span className="t5-sessions-count ac-num block" style={{ color: "var(--ac-ink-2)" }}>
                              {row.pack.used}/{row.pack.total}
                            </span>
                            <span className="ac-num block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                              {row.pack.left} left
                              {row.pack.count > 1 ? ` · ${row.pack.count} packages` : ""}
                            </span>
                          </>
                        ) : (
                          <span className="ac-num block" style={{ color: "var(--ac-ink-3)" }}>
                            no package
                          </span>
                        )}
                      </span>
                      <span className="ac-num hidden xl:block" style={{ color: "var(--ac-ink-3)" }}>
                        {day(row.lastSessionAt)}
                      </span>
                      <span className="ac-num hidden xl:block" style={{ color: "var(--ac-ink-2)" }}>
                        {day(row.nextSessionAt)}
                      </span>
                    </Link>
                    {/* Straight into the thread with this student. No thread
                        means no button: sending "Message Asha" to an inbox with
                        no Asha in it is a button that lies. */}
                    {row.conversationId ? (
                      <Link
                        href={threadHref("/tutor/messages", row.conversationId)}
                        aria-label={`Message ${row.displayName}`}
                        title={`Message ${row.displayName}`}
                        {...tutorButton("ghost", `${TRAIL} h-11 px-0`)}
                      >
                        <MessageSquare aria-hidden className="size-4" />
                      </Link>
                    ) : (
                      <span aria-hidden className={TRAIL} />
                    )}
                  </Spine>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>

      <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        “Your mark” is the average of the 1–5 reads you recorded on your own lesson notes. It is not an IB band and it
        is not shown to the student.
      </p>
    </div>
  );
}
