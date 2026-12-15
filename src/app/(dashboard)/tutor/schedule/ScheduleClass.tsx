"use client";

import { useMemo, useState, useSyncExternalStore, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarPlus, ChevronDown } from "lucide-react";

import { InlineError, Panel, tutorButton, tutorField } from "@/components/tutor";
import { AC_MENU, SearchSelect } from "@/components/ui/search-select";
import { zoneName, zoneOptions, zonePlace } from "@/lib/sessions/zone-options";
import { viewerTimeZone } from "@/lib/student/timezone";

import { scheduleClassAction } from "../_lib/t3-actions";
import { BothClocks } from "./clocks";

export type BookableStudent = {
  id: string;
  name: string;
  subject: string | null;
  /** Sessions still to teach on their live package; null when there is no package. */
  left: number | null;
  /** Where the student is, when their contact window or city says (`studentZones`); null when nobody has told us. */
  zone: string | null;
};

const LENGTHS = [30, 45, 60, 75, 90, 120];

/** The device's zone never changes under a page; null on the server so the first render matches the HTML. */
const subscribeNever = () => () => {};
const noZoneOnServer = () => null;

/**
 * "Schedule a class": the tutor picks a student, a date and a time, and can
 * repeat the slot weekly for the rest of the package.
 *
 * Tutor and student are often in different countries — India and the USA, the
 * UAE and Portugal — so both zones are on the form, the time can be typed on
 * either clock, and the class is shown on both before it is booked.
 *
 * Opens in place, like Move and Cancel on the timetable, never in a modal. The
 * server (`scheduleClassAction`) is the judge of what is allowed — whose student
 * it is, how many sessions are left, what clashes — and its sentence is shown
 * as it is.
 */
export function ScheduleClass({
  students,
  zone,
  defaultDate,
  initialStudentId,
  defaultOpen,
}: {
  students: BookableStudent[];
  zone: string;
  defaultDate: string;
  initialStudentId: string | null;
  defaultOpen: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(defaultOpen);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [studentId, setStudentId] = useState(
    students.some((s) => s.id === initialStudentId) ? initialStudentId! : (students[0]?.id ?? ""),
  );
  const student = students.find((s) => s.id === studentId) ?? null;
  const [subject, setSubject] = useState(student?.subject ?? "");
  const [tutorZone, setTutorZone] = useState(zone);
  const [studentZone, setStudentZone] = useState(student?.zone ?? "");
  const [typedIn, setTypedIn] = useState<"tutor" | "student">("tutor");
  const [date, setDate] = useState(defaultDate);
  const [time, setTime] = useState("17:00");
  const deviceZone = useSyncExternalStore<string | null>(subscribeNever, viewerTimeZone, noZoneOnServer);
  // Only once the form is open: the list is ~420 zones.
  const zones = useMemo(
    () => (open ? zoneOptions([zone, deviceZone, ...students.map((s) => s.zone)]) : []),
    [open, zone, deviceZone, students],
  );
  const theirName = student?.name ?? "The student";
  const onTheirClock = typedIn === "student" && Boolean(studentZone);
  const typedZone = onTheirClock ? studentZone : tutorZone;

  // As many weeks as the package has left; 12 when there is no package to count against.
  const maxWeeks = Math.max(1, Math.min(26, student?.left ?? 12));

  function pick(id: string) {
    const next = students.find((s) => s.id === id);
    setStudentId(id);
    setSubject(next?.subject ?? "");
    setStudentZone(next?.zone ?? "");
    if (!next?.zone) setTypedIn("tutor");
    setError(null);
    setDone(null);
  }

  function submit(formData: FormData) {
    setError(null);
    setDone(null);
    start(async () => {
      // The zone the date and time were typed in, and both clocks for the messages.
      formData.set("timezone", typedZone);
      formData.set("tutorTimezone", tutorZone);
      formData.set("studentTimezone", studentZone);
      const result = await scheduleClassAction(formData);
      if (result.ok) {
        setDone(result.message);
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <Panel>
      <div id="schedule-class" className="scroll-mt-24">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-controls="schedule-class-form"
          className="flex w-full items-center gap-3 px-4 py-3.5 text-left md:px-5"
        >
          <CalendarPlus aria-hidden className="size-5 shrink-0" style={{ color: "var(--ac-navy-900)" }} />
          <span className="min-w-0 flex-1">
            <span className="block text-[16px] font-semibold" style={{ color: "var(--ac-navy-900)" }}>
              Schedule a class
            </span>
            <span className="block text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
              Book a class with one of your students — once, or the same time every week.
            </span>
          </span>
          <ChevronDown
            aria-hidden
            className="size-4 shrink-0 transition-transform"
            style={{ transform: open ? "rotate(180deg)" : undefined, color: "var(--ac-ink-3)" }}
          />
        </button>

        {open && (
          <div id="schedule-class-form" className="border-t px-4 py-4 md:px-5" style={{ borderColor: "var(--ac-line)" }}>
            {students.length === 0 ? (
              <p className="text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
                You have no students to book yet. A student appears here once IB Gram assigns them to you or a family
                books you.{" "}
                <Link href="/tutor/availability" className="font-semibold underline">
                  Set your availability
                </Link>{" "}
                so families can see when you are free.
              </p>
            ) : (
              // Any edit clears the last answer: an old "has already passed" beside
              // a new date and time reads as if the new one was refused.
              <form action={submit} onChange={() => {
                  setError(null);
                  setDone(null);
                }}
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <div className="min-w-0">
                    <label htmlFor="book-student" className="ac-section mb-1.5 block">
                      Student
                    </label>
                    <SearchSelect
                      id="book-student"
                      name="studentId"
                      label="Student"
                      value={studentId}
                      onChange={pick}
                      options={students.map((s) => ({ value: s.id, label: s.name, hint: s.subject ?? undefined }))}
                      placeholder="Choose a student"
                      searchPlaceholder={`Search ${students.length} student${students.length === 1 ? "" : "s"} by name`}
                      {...tutorField()}
                      menuClassName={AC_MENU}
                    />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="book-subject" className="ac-section mb-1.5 block">
                      Subject
                    </label>
                    <input
                      id="book-subject"
                      name="subject"
                      required
                      minLength={2}
                      maxLength={120}
                      value={subject}
                      onChange={(event) => setSubject(event.target.value)}
                      placeholder="IB Maths AA HL"
                      {...tutorField()}
                    />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="book-length" className="ac-section mb-1.5 block">
                      Length
                    </label>
                    <select id="book-length" name="durationMinutes" defaultValue="60" {...tutorField()}>
                      {LENGTHS.map((minutes) => (
                        <option key={minutes} value={minutes}>
                          {minutes} minutes
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="book-tutor-zone" className="ac-section mb-1.5 block">
                      Your time zone
                    </label>
                    <SearchSelect
                      id="book-tutor-zone"
                      label="Your time zone"
                      value={tutorZone}
                      onChange={(next) => {
                        setTutorZone(next);
                        setError(null);
                      }}
                      options={zones}
                      placeholder="Choose your time zone"
                      searchPlaceholder="Search a city, country or GMT+4"
                      {...tutorField()}
                      menuClassName={AC_MENU}
                    />
                    {deviceZone && deviceZone !== tutorZone && (
                      <button
                        type="button"
                        onClick={() => {
                          setTutorZone(deviceZone);
                          setError(null);
                        }}
                        className="mt-1 min-h-11 text-left text-[13px] font-semibold underline"
                        style={{ color: "var(--ac-navy-900)" }}
                      >
                        Use {zoneName(deviceZone)} (this device)
                      </button>
                    )}
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="book-student-zone" className="ac-section mb-1.5 block">
                      Student&apos;s time zone
                    </label>
                    <SearchSelect
                      id="book-student-zone"
                      label="Student's time zone"
                      value={studentZone}
                      onChange={(next) => {
                        setStudentZone(next);
                        setError(null);
                      }}
                      options={zones}
                      placeholder="Where is the student?"
                      searchPlaceholder="Search a city, country or GMT-5"
                      {...tutorField()}
                      menuClassName={AC_MENU}
                    />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="book-typed-in" className="ac-section mb-1.5 block">
                      Type the time in
                    </label>
                    <select
                      id="book-typed-in"
                      value={onTheirClock ? "student" : "tutor"}
                      onChange={(event) => setTypedIn(event.target.value === "student" ? "student" : "tutor")}
                      {...tutorField()}
                    >
                      <option value="tutor">Your time ({zonePlace(tutorZone)})</option>
                      <option value="student" disabled={!studentZone}>
                        {studentZone ? `Student's time (${zonePlace(studentZone)})` : "Student's time (pick their zone)"}
                      </option>
                    </select>
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="book-date" className="ac-section mb-1.5 block">
                      Date of the first class
                    </label>
                    <input
                      id="book-date"
                      name="date"
                      type="date"
                      required
                      value={date}
                      onChange={(event) => setDate(event.target.value)}
                      {...tutorField("tu-fig")}
                    />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="book-time" className="ac-section mb-1.5 block">
                      Start time ({onTheirClock ? "student's time" : "your time"})
                    </label>
                    <input
                      id="book-time"
                      name="time"
                      type="time"
                      required
                      value={time}
                      onChange={(event) => setTime(event.target.value)}
                      {...tutorField("tu-fig")}
                    />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="book-weeks" className="ac-section mb-1.5 block">
                      Repeat
                    </label>
                    <select id="book-weeks" name="weeks" defaultValue="1" key={studentId} {...tutorField()}>
                      {Array.from({ length: maxWeeks }, (_, index) => index + 1).map((weeks) => (
                        <option key={weeks} value={weeks}>
                          {weeks === 1 ? "Just this once" : `Every week, ${weeks} classes`}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <BothClocks
                  date={date}
                  time={time}
                  typedZone={typedZone}
                  tutorZone={tutorZone}
                  studentZone={studentZone || null}
                  studentName={theirName}
                />

                <p className="mt-2 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                  {student?.left !== null && student?.left !== undefined
                    ? `${student.name} has ${student.left} session${student.left === 1 ? "" : "s"} left on their package. `
                    : ""}
                  The student is told on their timetable and by email, in their own time zone, and the classroom is
                  ready to join 10 minutes before the start.
                </p>

                {error && <InlineError className="mt-3">{error}</InlineError>}
                {done && (
                  <p
                    role="status"
                    className="mt-3 rounded-[var(--ac-radius)] border px-4 py-3 text-[14px]"
                    style={{ borderColor: "var(--ac-ok)", background: "var(--ac-ok-50)", color: "var(--ac-ink)" }}
                  >
                    {done}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="submit" disabled={pending} {...tutorButton("primary")}>
                    {pending ? "Booking…" : "Book the class"}
                  </button>
                  <button type="button" onClick={() => setOpen(false)} {...tutorButton("ghost")}>
                    Close
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}
