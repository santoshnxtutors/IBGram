/**
 * The Day Ribbon (designteacher.md §6): today as a strip of hours, each class
 * a block on it, a line where "now" is. It answers "how does my day look"
 * before the list below answers "what do I do next".
 *
 * The strip is decoration for sighted readers — the class list under it says
 * the same thing row by row — so it is `aria-hidden`, and the one sentence
 * that summarises it (`ribbonSummary`) is real text everyone gets.
 *
 * Pure: `now` comes from the page's one clock, like `TodayColumn`.
 */
import type { CSSProperties } from "react";

import { isValidTimeZone } from "@/lib/sessions/timezone";
import { cn } from "@/lib/utils";

import { classEnd, type TodayClass } from "./today-column";

export type RibbonState = "done" | "live" | "next" | "later" | "cancelled";

const DAY_START = 8 * 60;
const DAY_END = 21 * 60;

const ms = (value: string | number | Date) => (value instanceof Date ? value : new Date(value)).getTime();

/** Minutes since midnight on the tutor's clock. */
export function minuteOfDay(at: number, zone?: string | null): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(zone && isValidTimeZone(zone) ? { timeZone: zone } : {}),
  }).formatToParts(new Date(at));
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

const hhmm = (at: number, zone?: string | null) => {
  const minutes = minuteOfDay(at, zone);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
};

/** Readable classes in time order, each with its state on the ribbon. */
export function ribbonBlocks(classes: TodayClass[], now: number) {
  const rows = classes
    .map((klass) => ({ klass, start: ms(klass.startsAt), end: classEnd(klass) }))
    .filter((row) => Number.isFinite(row.start) && Number.isFinite(row.end))
    .sort((a, b) => a.start - b.start);

  let nextTaken = false;
  return rows.map((row) => {
    let state: RibbonState;
    if (row.klass.cancelled) state = "cancelled";
    else if (row.klass.noteWritten || row.klass.attendanceMarked || now >= row.end) state = "done";
    else if (now >= row.start) state = "live";
    else if (!nextTaken) {
      state = "next";
      nextTaken = true;
    } else state = "later";
    return { ...row, state };
  });
}

const span = (minutes: number) => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest}m`;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
};

/** "4 classes · 1 done · next in 1h 20m · free after 19:30" */
export function ribbonSummary(classes: TodayClass[], now: number, zone?: string | null): string {
  const blocks = ribbonBlocks(classes, now);
  const taught = blocks.filter((block) => block.state !== "cancelled");
  if (!taught.length) return blocks.length ? "Today's classes are cancelled" : "No classes today";

  const parts = [`${taught.length} ${taught.length === 1 ? "class" : "classes"}`];
  const done = taught.filter((block) => block.state === "done").length;
  if (done) parts.push(`${done} done`);

  const live = taught.find((block) => block.state === "live");
  const next = taught.find((block) => block.state === "next");
  if (live) parts.push("one on now");
  else if (next) parts.push(`next in ${span(Math.max(1, Math.round((next.start - now) / 60_000)))}`);

  const last = Math.max(...taught.map((block) => block.end));
  parts.push(now >= last ? "all taught" : `free after ${hhmm(last, zone)}`);
  return parts.join(" · ");
}

const BLOCK: Record<RibbonState, { className?: string; style: CSSProperties }> = {
  done: { style: { background: "var(--tu-money-soft)", color: "var(--tu-money)", borderColor: "transparent" } },
  live: {
    style: {
      background: "var(--ac-surface)",
      color: "var(--ac-ink)",
      borderColor: "var(--tu-live)",
      boxShadow: "inset 3px 0 0 var(--tu-live)",
    },
  },
  next: { style: { background: "var(--ac-navy-900)", color: "var(--ac-ink-on-fill)", borderColor: "var(--ac-navy-900)" } },
  later: { style: { background: "var(--ac-surface)", color: "var(--ac-ink)", borderColor: "var(--tu-line-input)" } },
  cancelled: { className: "tu-hatch line-through", style: { color: "var(--ac-ink-3)", borderColor: "var(--ac-line)" } },
};

export function DayRibbon({
  classes,
  now,
  zone,
  className,
}: {
  classes: TodayClass[];
  now: number;
  zone?: string | null;
  className?: string;
}) {
  const blocks = ribbonBlocks(classes, now);
  if (!blocks.length) return null;

  // 08:00–21:00, widened to whole hours around any class outside it.
  const starts = blocks.map((block) => minuteOfDay(block.start, zone));
  const ends = blocks.map((block, index) => starts[index]! + Math.round((block.end - block.start) / 60_000));
  const from = Math.min(DAY_START, Math.floor(Math.min(...starts) / 60) * 60);
  const to = Math.max(DAY_END, Math.min(24 * 60, Math.ceil(Math.max(...ends) / 60) * 60));
  const total = to - from;
  const hours = total / 60;
  const at = (minutes: number) => `${((minutes - from) / total) * 100}%`;

  const nowMinute = minuteOfDay(now, zone);
  const showNow = nowMinute >= from && nowMinute <= to;
  const ticks = Array.from({ length: Math.floor(hours / 2) + 1 }, (_, index) => from + index * 120).filter((tick) => tick <= to);

  return (
    <div aria-hidden className={cn("select-none", className)}>
      <div
        className="tu-ribbon-track relative h-12 rounded-[var(--ac-radius-sm)] border"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-canvas)", "--tu-hours": hours } as CSSProperties}
      >
        {blocks.map((block, index) => {
          const look = BLOCK[block.state];
          const left = starts[index]!;
          const width = Math.max(20, ends[index]! - left);
          return (
            <div
              key={block.klass.id}
              className={cn(
                "absolute inset-y-1 flex min-w-0 items-center gap-1.5 overflow-hidden rounded-[6px] border px-2 text-[12px] font-semibold leading-none",
                look.className,
              )}
              style={{ ...look.style, left: at(left), width: `calc(${(width / total) * 100}% - 2px)` }}
              title={`${hhmm(block.start, zone)} ${block.klass.studentName}`}
            >
              {block.state === "live" && (
                <span className="tu-live-dot size-1.5 shrink-0 rounded-full" style={{ background: "var(--tu-live)" }} />
              )}
              <span className="tu-fig shrink-0">{hhmm(block.start, zone)}</span>
              <span className="min-w-0 truncate font-medium">{block.klass.studentName}</span>
            </div>
          );
        })}
        {showNow && (
          <div className="pointer-events-none absolute -bottom-1 -top-1 w-0.5" style={{ left: at(nowMinute), background: "var(--tu-now)" }}>
            <span className="absolute -left-[3px] -top-1 size-2 rounded-full" style={{ background: "var(--tu-now)" }} />
          </div>
        )}
      </div>
      <div className="relative mt-1.5 h-4">
        {ticks.map((tick) => (
          <span
            key={tick}
            className="tu-fig absolute text-[12px]"
            style={{
              left: at(tick),
              color: "var(--ac-ink-3)",
              transform: tick === from ? undefined : tick === to ? "translateX(-100%)" : "translateX(-50%)",
            }}
          >
            {String(Math.floor(tick / 60) % 24).padStart(2, "0")}:00
          </span>
        ))}
      </div>
    </div>
  );
}
