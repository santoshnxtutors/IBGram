import type { Metadata } from "next";
import Link from "next/link";
import { CalendarPlus } from "lucide-react";

import { BookingsPanel } from "@/components/dashboard/BookingsPanel";
import { NotWhileViewing } from "@/components/dashboard/ViewingAs";
import { EmptyInvite, NotMigrated, PageTitle, Section, tutorButton } from "@/components/tutor";
import { startOfLocalDay } from "@/lib/sessions/holidays";
import { studentZones } from "@/lib/sessions/student-zones";
import { inZone } from "@/lib/sessions/timezone";

import { ScheduleClass, type BookableStudent } from "./ScheduleClass";
import { TimetableView, type View } from "./TimetableView";
import { TeachingNav } from "../_lib/teaching-nav";
import { loadTimetable, tutorScope } from "../_lib/t3-data";
import { loadRoster } from "../_lib/t5-data";

export const metadata: Metadata = { title: "Timetable" };
export const dynamic = "force-dynamic";

/**
 * Coming back to this page within 30 seconds reuses the copy the browser already
 * has instead of waiting on the server again. Anything the tutor changes runs a
 * server action that calls revalidatePath, which drops the copy.
 */
export const unstable_dynamicStaleTime = 30;

const DAY_MS = 86_400_000;

/**
 * The range a view covers, as two UTC instants.
 *
 * Both ends are derived with `startOfLocalDay` in the tutor's own zone, so
 * "Monday" is Monday where they are. Reading a calendar date as UTC is how a
 * 23:45 IST class lands on the wrong day of a Gulf tutor's week.
 */
function rangeFor(view: View, on: string, zone: string): { from: Date; to: Date } | null {
  const start = startOfLocalDay(on, zone);
  if (!start) return null;

  if (view === "day") return { from: start, to: new Date(start.getTime() + DAY_MS) };

  if (view === "week") {
    // Weeks begin on Monday. `getUTCDay()` on the calendar date gives the
    // local weekday, because `on` is already a date in the tutor's zone.
    const weekday = new Date(`${on}T00:00:00.000Z`).getUTCDay();
    const back = (weekday + 6) % 7;
    const monday = startOfLocalDay(
      new Date(Date.parse(`${on}T00:00:00.000Z`) - back * DAY_MS).toISOString().slice(0, 10),
      zone,
    );
    if (!monday) return null;
    return { from: monday, to: new Date(monday.getTime() + 7 * DAY_MS) };
  }

  const first = startOfLocalDay(`${on.slice(0, 7)}-01`, zone);
  if (!first) return null;
  const year = Number(on.slice(0, 4));
  const month = Number(on.slice(5, 7));
  const nextMonth = startOfLocalDay(
    new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10),
    zone,
  );
  return { from: first, to: nextMonth ?? new Date(first.getTime() + 31 * DAY_MS) };
}

function one(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

export default async function TutorSchedulePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const viewParam = one(params.view);
  const view: View = viewParam === "day" || viewParam === "month" ? viewParam : "week";
  const onParam = one(params.on);
  const on = /^\d{4}-\d{2}-\d{2}$/.test(onParam) ? onParam : new Date().toISOString().slice(0, 10);

  const scope = await tutorScope();
  const range = scope ? rangeFor(view, on, scope.timezone) : null;
  const [timetable, roster] = await Promise.all([
    scope && range ? loadTimetable(scope, range.from, range.to) : null,
    scope ? loadRoster() : null,
  ]);

  // `?book=<studentId>` (from the roster, a student's record or the assignment
  // email) opens the form on that student; `?book=open` just opens it.
  const book = one(params.book);
  const bookable = (roster?.rows ?? []).filter((row) => row.status === "active" || row.id === book);
  // Where each student is, so the form can show the class on their clock too.
  const zones = await studentZones(bookable.map((row) => row.id));
  const students: BookableStudent[] = bookable.map((row) => ({
    id: row.id,
    name: row.displayName,
    subject: row.subject,
    left: row.pack?.left ?? null,
    zone: zones.get(row.id) ?? null,
  }));
  const today = scope ? inZone(new Date(), scope.timezone).date : on;
  const tomorrow = new Date(Date.parse(`${today}T00:00:00.000Z`) + DAY_MS).toISOString().slice(0, 10);

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <PageTitle
        title="Timetable"
        lede="Every class you teach, with overlaps called out. Book a class below; move or cancel from the class itself — you see what a cancellation does to your pay before you confirm it."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/tutor/schedule?book=open#schedule-class" {...tutorButton("primary")}>
              <CalendarPlus aria-hidden className="size-4" /> Schedule a class
            </Link>
            <Link href="/tutor/availability" {...tutorButton("ghost")}>
              Set availability
            </Link>
          </div>
        }
      >
        <TeachingNav />
      </PageTitle>

      {!scope ? (
        <EmptyInvite title="Your tutor profile is not set up yet">
          Your timetable appears here once your tutor profile exists and classes are booked against it.
        </EmptyInvite>
      ) : timetable === "migration-pending" ? (
        <NotMigrated what="The timetable" />
      ) : !timetable ? (
        <EmptyInvite title="That date could not be read">
          Pick a day from the calendar and the timetable will load.
        </EmptyInvite>
      ) : (
        <>
          <ScheduleClass
            // Remounts on a new deep link, so the form opens on the student it names.
            key={book}
            students={students}
            zone={scope.timezone}
            defaultDate={tomorrow}
            initialStudentId={book && book !== "open" ? book : null}
            defaultOpen={Boolean(book)}
          />
          <TimetableView timetable={timetable} view={view} on={on} />
        </>
      )}

      {/*
        Demo requests kept where they already were. They are not part of the
        timetable — a request is not yet a class — but accepting one is what
        puts the class on the timetable with its classroom and opens the chat,
        and this panel also keeps past and cancelled demos with their actions.
      */}
      <Section label="Demo requests">
        <NotWhileViewing what="Demo classes">
          <BookingsPanel role="tutor" showPast />
        </NotWhileViewing>
      </Section>
    </div>
  );
}
