"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { Panel, studentButton } from "@/components/student";
import type { StudentClass } from "@/lib/student/classes-loader";
import { localParts } from "@/lib/student/timezone";

import { longDate, monthGrid, monthLabel, shiftMonth } from "./month";

/**
 * The month view of Classes (studentplan.md §S2: "list and month calendar,
 * timezone-correct").
 *
 * The grid only says how many classes fall on each day; the day you pick is
 * listed underneath by `renderDay`, which is the board's own row, so joining,
 * rescheduling and the record link work here exactly as they do in the list.
 * A calendar cell is 47px wide on a phone and has no room for a subject name.
 *
 * Mounted only once the viewer's zone is known, so the first date it draws is
 * already the viewer's today.
 */

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];

export function MonthCalendar({
  classes,
  now,
  zone,
  renderDay,
  month: asked = null,
}: {
  classes: StudentClass[];
  now: number;
  zone: string;
  renderDay: (classes: StudentClass[]) => ReactNode;
  /** `?month=` from the URL; the server loaded that month's classes. */
  month?: string | null;
}) {
  const today = localParts(now, zone).isoDate;
  const month = asked ?? today.slice(0, 7);
  const [picked, setPicked] = useState(month === today.slice(0, 7) ? today : `${month}-01`);
  const params = useSearchParams();

  const weeks = useMemo(() => monthGrid(classes, month, zone), [classes, month, zone]);
  const chosen = weeks.flat().find((day) => day.isoDate === picked);

  /**
   * Prev/next are links: the server reads that month's classes (older ones
   * are not in the default read), and the page remounts the calendar with the
   * selection on that month. `?child=` is kept so a parent stays on the child.
   */
  const hrefFor = (by: number) => {
    const next = new URLSearchParams(params?.toString() ?? "");
    next.set("month", shiftMonth(month, by));
    next.delete("rate");
    return `?${next.toString()}`;
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <Link href={hrefFor(-1)} scroll={false} aria-label="Previous month" {...studentButton("ghost")}>
          ←
        </Link>
        <p className="min-w-0 flex-1 text-center font-semibold" style={{ color: "var(--ac-ink)" }} aria-live="polite">
          {monthLabel(month)}
        </p>
        <Link href={hrefFor(1)} scroll={false} aria-label="Next month" {...studentButton("ghost")}>
          →
        </Link>
      </div>

      <Panel>
        <div
          aria-hidden
          className="grid grid-cols-7 border-b"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
        >
          {WEEKDAYS.map((letter, index) => (
            <span key={index} className="ac-section py-1.5 text-center">
              {letter}
            </span>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {weeks.flat().map((day) => {
            const count = day.classes.length;
            const selected = day.isoDate === picked;
            return (
              <button
                key={day.isoDate}
                type="button"
                onClick={() => setPicked(day.isoDate)}
                aria-pressed={selected}
                aria-label={`${longDate(day.isoDate)}${day.isoDate === today ? ", today" : ""}: ${
                  count === 0 ? "no classes" : count === 1 ? "1 class" : `${count} classes`
                }`}
                className="flex min-h-[52px] min-w-0 flex-col items-center gap-1 border-b border-r py-1.5"
                style={{
                  borderColor: "var(--ac-line)",
                  background: selected ? "var(--ac-surface-2)" : "transparent",
                  boxShadow: selected ? "inset 0 0 0 2px var(--ac-navy-500)" : undefined,
                  color: day.inMonth ? "var(--ac-ink)" : "var(--ac-ink-3)",
                }}
              >
                <span
                  className="ac-num tabular-nums text-[length:var(--ac-text-sm)]"
                  style={{ fontWeight: day.isoDate === today ? 700 : 400 }}
                >
                  {Number(day.isoDate.slice(8))}
                </span>
                {count > 0 && (
                  <span
                    className="ac-num rounded-full px-1.5 text-[11px] font-semibold leading-[17px]"
                    style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </Panel>

      <div className="flex min-w-0 flex-col gap-2">
        <p className="ac-section">
          {longDate(picked)}
          {picked === today ? " · Today" : ""}
        </p>
        {chosen && chosen.classes.length > 0 ? (
          renderDay(chosen.classes)
        ) : (
          <Panel className="px-4 py-3.5">
            <p style={{ color: "var(--ac-ink-2)" }}>No classes on this day.</p>
          </Panel>
        )}
      </div>
    </div>
  );
}
