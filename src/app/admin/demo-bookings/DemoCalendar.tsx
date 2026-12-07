import { calendarDays, istTime } from "@/lib/demos/calendar";

import { Panel } from "../_ui/page-shell";
import { StatusDot, type DotTone } from "../_ui/marks";

/**
 * The week ahead.
 *
 * A server component with no client JavaScript and no calendar library: seven
 * columns of a CSS grid and an `Intl` formatter do the whole job, and the one
 * thing a calendar component would add — clicking a day to create — already
 * lives in the scheduler form at the bottom of the page.
 *
 * It answers the question the ledger cannot: not "what is booked" but "what
 * does Thursday look like", which is how an operator spots the day with nine
 * classes on it and the day with none.
 */

export type CalendarBooking = {
  id: string;
  subject: string;
  scheduledAt: Date;
  status: string;
  meetLink: string | null;
  student: { firstName: string | null; lastName: string | null };
  tutor: { firstName: string | null; lastName: string | null };
};

const STATUS_TONE: Record<string, DotTone> = {
  requested: "warn",
  confirmed: "info",
  completed: "ok",
  cancelled: "idle",
  no_show: "danger",
  rescheduled: "idle",
};

/** `Object.hasOwn`, never a bare lookup: `status` comes out of the database. */
function tone(status: string): DotTone {
  return Object.hasOwn(STATUS_TONE, status) ? STATUS_TONE[status]! : "idle";
}

function shortName(person: { firstName: string | null; lastName: string | null }, fallback: string): string {
  const name = [person.firstName, person.lastName].filter(Boolean).join(" ").trim();
  return name || fallback;
}

/**
 * `now` is a parameter, never `new Date()` inside the component: the page reads
 * the clock once and passes it in, so the calendar, the ledger and the metric
 * rail all agree about which day is today. A component that reads its own clock
 * disagrees with the rest of the page under a slow render.
 */
export function DemoCalendar({
  bookings,
  now,
  days = 7,
}: {
  bookings: readonly CalendarBooking[];
  now: Date;
  days?: number;
}) {
  const columns = calendarDays(bookings, now, days);

  return (
    <Panel padded={false}>
      <div
        className="grid gap-px"
        style={{
          background: "var(--ac-line)",
          // `auto-fit` rather than a fixed 7: the same markup is one column on
          // a phone and seven on a desk without a media query or a client hook.
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
        }}
      >
        {columns.map((day) => (
          <div
            key={day.key}
            className="min-h-[7rem] px-3 py-2.5"
            style={{ background: day.isToday ? "var(--ac-azure-50)" : "var(--ac-surface)" }}
          >
            <p className="ac-section flex items-baseline justify-between gap-2">
              <span className="truncate">{day.label}</span>
              {day.items.length > 0 && <span className="ac-num">{day.items.length}</span>}
            </p>

            {day.items.length === 0 ? (
              <p className="mt-1.5 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                —
              </p>
            ) : (
              <ul className="mt-1.5 flex flex-col gap-2">
                {day.items.map((booking) => (
                  <li key={booking.id} className="text-[length:var(--ac-text-xs)] leading-5">
                    <span className="ac-num font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {istTime(booking.scheduledAt)}
                    </span>{" "}
                    <span style={{ color: "var(--ac-ink-2)" }}>{booking.subject}</span>
                    <br />
                    <span style={{ color: "var(--ac-ink-3)" }}>
                      {shortName(booking.student, "Student")} · {shortName(booking.tutor, "Tutor")}
                    </span>
                    <br />
                    <StatusDot tone={tone(booking.status)} label={booking.status.replace("_", " ")} />
                    {/* A confirmed class with no link is the thing an operator
                        needs to see before the morning, not after it. */}
                    {!booking.meetLink && booking.status === "confirmed" && (
                      <span style={{ color: "var(--ac-warn)", fontWeight: 600 }}> no link</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    </Panel>
  );
}
