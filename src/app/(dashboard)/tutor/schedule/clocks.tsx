"use client";

import { fromZone, inZone, type LocalTime } from "@/lib/sessions/timezone";
import { zoneName, zonePlace } from "@/lib/sessions/zone-options";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "Tue 16 Dec, 17:00", built from `inZone`'s numeric parts rather than an
 * `Intl` label: the server and the browser can word a label differently, and
 * this renders on both.
 */
function say(local: LocalTime): string {
  const [year, month, day] = local.date.split("-").map(Number);
  const weekday = new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay();
  return `${DAYS[weekday]} ${day} ${MONTHS[month! - 1]}, ${local.time}`;
}

/**
 * The class on both clocks, live as the tutor types: the line that answers
 * "what time is that for them?" before the class is booked, not after.
 */
export function BothClocks({
  date,
  time,
  typedZone,
  tutorZone,
  studentZone,
  studentName,
}: {
  date: string;
  time: string;
  /** The zone `date` and `time` are in. */
  typedZone: string;
  tutorZone: string;
  studentZone: string | null;
  studentName: string;
}) {
  if (!date || !time) return null;
  const at = fromZone({ date, time }, typedZone);

  return (
    <div
      aria-live="polite"
      className="mt-3 rounded-[var(--ac-radius-sm)] border px-4 py-3 text-[14px]"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)", color: "var(--ac-ink)" }}
    >
      {!at ? (
        <p>
          {date} {time} does not exist in {zonePlace(typedZone)} — the clocks skip that hour. Pick another time.
        </p>
      ) : (
        <>
          <p>
            <span className="font-semibold">You:</span> <span className="tu-fig">{say(inZone(at, tutorZone))}</span>{" "}
            <span style={{ color: "var(--ac-ink-3)" }}>({zoneName(tutorZone)})</span>
          </p>
          {studentZone ? (
            <p className="mt-1">
              <span className="font-semibold">{studentName}:</span>{" "}
              <span className="tu-fig">{say(inZone(at, studentZone))}</span>{" "}
              <span style={{ color: "var(--ac-ink-3)" }}>({zoneName(studentZone)})</span>
            </p>
          ) : (
            <p className="mt-1" style={{ color: "var(--ac-ink-3)" }}>
              {studentName}&apos;s time zone is not known yet. Pick it above to see the class on their clock.
            </p>
          )}
        </>
      )}
    </div>
  );
}
