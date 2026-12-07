"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, CalendarOff, Plus, Trash2 } from "lucide-react";

import { EmptyInvite, InlineError, NotMigrated, Panel, Section, tutorButton } from "@/components/tutor";
import type { AvailabilityException } from "@/lib/tutor/availability";

import { removeAvailabilityExceptionAction, saveAvailabilityExceptionAction } from "../_lib/exception-actions";
import { liftTimeOffAction, retireAvailabilitySlotAction, saveAvailabilitySlotAction, saveTimeOffAction } from "../_lib/t3-actions";
import type { AvailabilityBoard } from "../_lib/t3-data";

/**
 * The hours a student may book, and the days they may not.
 *
 * ## Why a list per day and not a drag-on-a-grid
 *
 * A drag target has to be at least 44px for a thumb; seven days × a usable
 * number of rows does not fit 360px without horizontal scroll, which the brief
 * rules out. A day with its windows written out is readable at any width,
 * works with a keyboard and a screen reader for free, and is edited with two
 * native pickers the phone already knows how to show.
 *
 * ## Why the preview is not decoration
 *
 * The grid is what the tutor declares; the preview is what a student can
 * actually book, after one-day changes, time off and platform closures have
 * been applied to it.
 * Those are different, and a tutor who cannot see the difference finds out
 * when a booking arrives on a day they are away. It is computed by `windowsOn`
 * — the same function the booking check uses — so it cannot disagree with it.
 */

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The zones this business actually teaches across, plus whatever is stored. */
const ZONES = [
  "Asia/Kolkata",
  "Asia/Dubai",
  "Asia/Riyadh",
  "Asia/Qatar",
  "Asia/Kuwait",
  "Asia/Muscat",
  "Asia/Bahrain",
  "Asia/Singapore",
  "Europe/London",
  "America/New_York",
];

const field =
  "min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-sm)]";
const fieldStyle = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };

function Label({ children, htmlFor }: { children: React.ReactNode; htmlFor: string }) {
  return (
    <label htmlFor={htmlFor} className="ac-section mb-1 block">
      {children}
    </label>
  );
}

function AddSlotForm({
  dayOfWeek,
  zone,
  onSaved,
  onCancel,
}: {
  dayOfWeek: number;
  zone: string;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function submit(formData: FormData) {
    setError(null);
    start(async () => {
      formData.set("slotId", "");
      formData.set("dayOfWeek", String(dayOfWeek));
      const result = await saveAvailabilitySlotAction(formData);
      if (result.ok) onSaved();
      else setError(result.error);
    });
  }

  const id = `slot-${dayOfWeek}`;

  return (
    <form action={submit} className="border-t px-3 py-3" style={{ borderColor: "var(--ac-line)" }}>
      <div className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-4">
        <div className="min-w-0">
          <Label htmlFor={`${id}-start`}>From</Label>
          <input id={`${id}-start`} name="startTime" type="time" required defaultValue="16:00" className={field} style={fieldStyle} />
        </div>
        <div className="min-w-0">
          <Label htmlFor={`${id}-end`}>To</Label>
          <input id={`${id}-end`} name="endTime" type="time" required defaultValue="18:00" className={field} style={fieldStyle} />
        </div>
        <div className="min-w-0">
          <Label htmlFor={`${id}-mode`}>How</Label>
          <select id={`${id}-mode`} name="mode" defaultValue="online" className={field} style={fieldStyle}>
            <option value="online">Online</option>
            <option value="in-person">In person</option>
          </select>
        </div>
        <div className="min-w-0">
          <Label htmlFor={`${id}-zone`}>Your timezone</Label>
          <select id={`${id}-zone`} name="timezone" defaultValue={zone} className={field} style={fieldStyle}>
            {[...new Set([zone, ...ZONES])].map((option) => (
              <option key={option} value={option}>
                {option.replace("_", " ")}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-0 col-span-2 sm:col-span-2">
          <Label htmlFor={`${id}-from`}>Starts applying (optional)</Label>
          <input id={`${id}-from`} name="effectiveFrom" type="date" className={field} style={fieldStyle} />
        </div>
        <div className="min-w-0 col-span-2 sm:col-span-2">
          <Label htmlFor={`${id}-to`}>Stops applying (optional)</Label>
          <input id={`${id}-to`} name="effectiveTo" type="date" className={field} style={fieldStyle} />
        </div>
      </div>

      <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        These are {DAYS[dayOfWeek]} hours <strong>where you are</strong>. A student in Dubai sees them converted to
        their own clock.
      </p>

      {error && <InlineError className="mt-3">{error}</InlineError>}

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" disabled={pending} {...tutorButton("primary")}>
          {pending ? "Saving…" : "Save these hours"}
        </button>
        <button type="button" onClick={onCancel} disabled={pending} {...tutorButton()}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function DayCard({ day, board, onChanged }: { day: number; board: AvailabilityBoard; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const slots = board.slots.filter((slot) => slot.dayOfWeek === day && slot.isActive);

  function retire(slotId: string) {
    setError(null);
    start(async () => {
      const form = new FormData();
      form.set("slotId", slotId);
      const result = await retireAvailabilitySlotAction(form);
      if (result.ok) onChanged();
      else setError(result.error);
    });
  }

  return (
    <Panel>
      <header
        className="flex items-center justify-between gap-3 border-b px-3 py-2.5"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
      >
        <h3 className="font-semibold" style={{ color: "var(--ac-ink)" }}>
          {DAYS[day]}
        </h3>
        <button
          type="button"
          onClick={() => setAdding((was) => !was)}
          aria-expanded={adding}
          {...tutorButton("ghost")}
        >
          <Plus className="size-4" aria-hidden /> Add hours
        </button>
      </header>

      {slots.length === 0 && !adding ? (
        <p className="px-3 py-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          Not teaching on {DAYS[day]}s. Nobody can book this day.
        </p>
      ) : (
        <ul>
          {slots.map((slot) => (
            <li
              key={slot.id}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b px-3 py-2.5 last:border-b-0"
              style={{ borderColor: "var(--ac-line)" }}
            >
              <span className="min-w-0 flex-1">
                <span className="ac-num block tabular-nums font-semibold" style={{ color: "var(--ac-ink)" }}>
                  {slot.startTime}–{slot.endTime}
                </span>
                <span className="block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  {slot.mode === "online" ? "Online" : "In person"} · {slot.timezone.replace("_", " ")}
                  {slot.effectiveFrom ? ` · from ${slot.effectiveFrom}` : ""}
                  {slot.effectiveTo ? ` · until ${slot.effectiveTo}` : ""}
                </span>
              </span>
              <button
                type="button"
                disabled={pending}
                onClick={() => retire(slot.id)}
                className="inline-flex min-h-9 shrink-0 items-center gap-1.5 text-[length:var(--ac-text-sm)] font-semibold"
                style={{ color: "var(--ac-danger)" }}
              >
                <Trash2 className="size-4" aria-hidden /> Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {error && <InlineError className="mx-3 mb-3">{error}</InlineError>}

      {adding && (
        <AddSlotForm
          dayOfWeek={day}
          zone={board.zone}
          onSaved={() => {
            setAdding(false);
            onChanged();
          }}
          onCancel={() => setAdding(false)}
        />
      )}
    </Panel>
  );
}

const CHANGE_HELP = {
  open: "These hours replace your usual ones on that date only. Every other week stays as it is.",
  closed: "Leave both times blank to block the whole day, or fill them in to block part of it.",
} as const;

function describeChange(change: AvailabilityException): string {
  const hours = change.startTime && change.endTime ? `${change.startTime}–${change.endTime}` : null;
  const zone = (change.timezone ?? "").replace("_", " ");
  if (change.kind === "open") return `Teaching ${hours} instead of your usual hours · ${zone}`;
  return `${hours ? `Not available ${hours}` : "Not available all day"} · ${zone}`;
}

function ChangeForm({
  zone,
  kind,
  onKind,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  zone: string;
  kind: "open" | "closed";
  onKind: (kind: "open" | "closed") => void;
  pending: boolean;
  error: string | null;
  onSubmit: (formData: FormData) => void;
  onCancel: () => void;
}) {
  return (
    <form action={onSubmit} className="mb-3 rounded-[var(--ac-radius)] border p-3" style={{ borderColor: "var(--ac-line-strong)" }}>
      <div className="grid grid-cols-2 gap-x-3 gap-y-3">
        <div className="min-w-0">
          <Label htmlFor="change-date">Date</Label>
          <input id="change-date" name="date" type="date" required className={field} style={fieldStyle} />
        </div>
        <div className="min-w-0">
          <Label htmlFor="change-kind">That day</Label>
          <select
            id="change-kind"
            name="kind"
            value={kind}
            onChange={(event) => onKind(event.target.value === "closed" ? "closed" : "open")}
            className={field}
            style={fieldStyle}
          >
            <option value="open">Teaching different hours</option>
            <option value="closed">Not available</option>
          </select>
        </div>
        <div className="min-w-0">
          <Label htmlFor="change-from">{kind === "open" ? "From" : "From (optional)"}</Label>
          <input id="change-from" name="startTime" type="time" required={kind === "open"} className={field} style={fieldStyle} />
        </div>
        <div className="min-w-0">
          <Label htmlFor="change-to">{kind === "open" ? "To" : "To (optional)"}</Label>
          <input id="change-to" name="endTime" type="time" required={kind === "open"} className={field} style={fieldStyle} />
        </div>
        <div className="min-w-0">
          <Label htmlFor="change-zone">Timezone</Label>
          <select id="change-zone" name="timezone" defaultValue={zone} className={field} style={fieldStyle}>
            {[...new Set([zone, ...ZONES])].map((option) => (
              <option key={option} value={option}>
                {option.replace("_", " ")}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-0">
          <Label htmlFor="change-note">Note (optional)</Label>
          <input id="change-note" name="note" maxLength={120} placeholder="Mock exam week" className={field} style={fieldStyle} />
        </div>
      </div>

      <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        {CHANGE_HELP[kind]}
      </p>

      {error && <InlineError className="mt-3">{error}</InlineError>}

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" disabled={pending} {...tutorButton("primary")}>
          {pending ? "Saving…" : "Save the change"}
        </button>
        <button type="button" onClick={onCancel} disabled={pending} {...tutorButton()}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * One date that is not like the others: an extra Saturday, a later Tuesday,
 * a blocked afternoon. Time off below is for being away; this is for a single
 * day that still has teaching in it, or loses only part of its hours.
 */
function DayChanges({ board, onChanged }: { board: AvailabilityBoard; onChanged: () => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"open" | "closed">("open");

  function submit(formData: FormData) {
    setError(null);
    start(async () => {
      const result = await saveAvailabilityExceptionAction(formData);
      if (result.ok) {
        setOpen(false);
        onChanged();
      } else setError(result.error);
    });
  }

  function remove(changeId: string) {
    setError(null);
    start(async () => {
      const form = new FormData();
      form.set("changeId", changeId);
      const result = await removeAvailabilityExceptionAction(form);
      if (result.ok) onChanged();
      else setError(result.error);
    });
  }

  if (board.changes === null) {
    return (
      <Section label="Changes to one day">
        <NotMigrated what="Changing a single day" />
      </Section>
    );
  }

  return (
    <Section
      label="Changes to one day"
      action={
        <button type="button" onClick={() => setOpen((was) => !was)} aria-expanded={open} {...tutorButton("ghost")}>
          <CalendarClock className="size-4" aria-hidden /> Change a day
        </button>
      }
    >
      {open && <ChangeForm zone={board.zone} kind={kind} onKind={setKind} pending={pending} error={error} onSubmit={submit} onCancel={() => setOpen(false)} />}

      {!open && error && <InlineError className="mb-3">{error}</InlineError>}

      {board.changes.length === 0 ? (
        <EmptyInvite title="No one-day changes">
          Teaching a Saturday you normally keep free, or out for one afternoon? Change that date here and your weekly
          hours stay exactly as they are.
        </EmptyInvite>
      ) : (
        <Panel>
          <ul>
            {board.changes.map((change, index) => (
              <li
                key={change.id}
                className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2.5 ${index > 0 ? "border-t" : ""}`}
                style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
              >
                <span className="min-w-0 flex-1">
                  <span className="ac-num block truncate font-semibold tabular-nums" style={{ color: "var(--ac-ink)" }}>
                    {change.date}
                  </span>
                  <span className="block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                    {describeChange(change)}
                    {change.note ? ` · ${change.note}` : ""}
                  </span>
                </span>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => remove(change.id)}
                  className="inline-flex min-h-9 shrink-0 items-center gap-1.5 text-[length:var(--ac-text-sm)] font-semibold"
                  style={{ color: "var(--ac-danger)" }}
                >
                  <Trash2 className="size-4" aria-hidden /> Remove
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </Section>
  );
}

function TimeOff({ board, onChanged }: { board: AvailabilityBoard; onChanged: () => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  function submit(formData: FormData) {
    setError(null);
    start(async () => {
      const result = await saveTimeOffAction(formData);
      if (result.ok) {
        setOpen(false);
        onChanged();
      } else setError(result.error);
    });
  }

  function lift(holidayId: string) {
    setError(null);
    start(async () => {
      const form = new FormData();
      form.set("holidayId", holidayId);
      const result = await liftTimeOffAction(form);
      if (result.ok) onChanged();
      else setError(result.error);
    });
  }

  const live = board.timeOff.filter((entry) => entry.isActive);

  return (
    <Section
      label="Time off"
      action={
        <button type="button" onClick={() => setOpen((was) => !was)} aria-expanded={open} {...tutorButton("ghost")}>
          <CalendarOff className="size-4" aria-hidden /> Book time off
        </button>
      }
    >
      {open && (
        <form action={submit} className="mb-3 rounded-[var(--ac-radius)] border p-3" style={{ borderColor: "var(--ac-line-strong)" }}>
          <div className="grid grid-cols-2 gap-x-3 gap-y-3">
            <div className="col-span-2 min-w-0">
              <Label htmlFor="off-name">What is it?</Label>
              <input id="off-name" name="name" required maxLength={120} placeholder="Away for Eid" className={field} style={fieldStyle} />
            </div>
            <div className="min-w-0">
              <Label htmlFor="off-start">First day</Label>
              <input id="off-start" name="startDate" type="date" required className={field} style={fieldStyle} />
            </div>
            <div className="min-w-0">
              <Label htmlFor="off-end">Last day</Label>
              <input id="off-end" name="endDate" type="date" required className={field} style={fieldStyle} />
            </div>
            <div className="min-w-0">
              <Label htmlFor="off-from">From (optional)</Label>
              <input id="off-from" name="startTime" type="time" className={field} style={fieldStyle} />
            </div>
            <div className="min-w-0">
              <Label htmlFor="off-to">To (optional)</Label>
              <input id="off-to" name="endTime" type="time" className={field} style={fieldStyle} />
            </div>
            <div className="col-span-2 min-w-0">
              <Label htmlFor="off-zone">Timezone</Label>
              <select id="off-zone" name="timezone" defaultValue={board.zone} className={field} style={fieldStyle}>
                {[...new Set([board.zone, ...ZONES])].map((option) => (
                  <option key={option} value={option}>
                    {option.replace("_", " ")}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            Leave both times blank for whole days. Fill them in for a morning off — a whole day booked for a Tuesday
            morning would block that afternoon&rsquo;s classes too.
          </p>

          {error && <InlineError className="mt-3">{error}</InlineError>}

          <div className="mt-3 flex flex-wrap gap-2">
            <button type="submit" disabled={pending} {...tutorButton("primary")}>
              {pending ? "Saving…" : "Book it"}
            </button>
            <button type="button" onClick={() => setOpen(false)} disabled={pending} {...tutorButton()}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* A failed Cancel on a row below, said where it can be seen. */}
      {!open && error && <InlineError className="mb-3">{error}</InlineError>}

      {live.length === 0 ? (
        <EmptyInvite title="No time off booked">
          Days you book here stop students booking you, and the hours disappear from the preview below. Holidays IB
          Gram closes for appear here too, so you can see them without asking.
        </EmptyInvite>
      ) : (
        <Panel>
          <ul>
            {live.map((entry, index) => (
              <li
                key={entry.id}
                className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2.5 ${index > 0 ? "border-t" : ""}`}
                style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                    {entry.name}
                  </span>
                  <span className="ac-num block truncate text-[length:var(--ac-text-xs)] tabular-nums" style={{ color: "var(--ac-ink-3)" }}>
                    {entry.startDate === entry.endDate ? entry.startDate : `${entry.startDate} → ${entry.endDate}`}
                    {entry.startTime && entry.endTime ? ` · ${entry.startTime}–${entry.endTime}` : " · all day"}
                    {entry.scope === "platform" ? " · IB Gram closed" : ""}
                  </span>
                </span>
                {entry.scope === "tutor" ? (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => lift(entry.id)}
                    className="inline-flex min-h-9 shrink-0 items-center gap-1.5 text-[length:var(--ac-text-sm)] font-semibold"
                    style={{ color: "var(--ac-danger)" }}
                  >
                    <Trash2 className="size-4" aria-hidden /> Cancel
                  </button>
                ) : (
                  <span className="shrink-0 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                    Set by IB Gram
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </Section>
  );
}

function Preview({ board }: { board: AvailabilityBoard }) {
  const bookable = useMemo(() => board.preview.filter((day) => day.windows.length > 0), [board.preview]);

  return (
    <Section
      label="What a student can book, next two weeks"
      action={
        <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          {board.zone.replace("_", " ")}
        </span>
      }
    >
      {bookable.length === 0 ? (
        <EmptyInvite title="Nothing is bookable yet">
          Add hours to a day above and they appear here. This list is what a student sees — your weekly hours with your
          one-day changes applied and your time off and any IB Gram closure taken out, so what you read here is what
          they can actually choose.
        </EmptyInvite>
      ) : (
        <Panel>
          <ul>
            {board.preview.map((day, index) => (
              <li
                key={day.date}
                className={`flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-3 py-2 ${index > 0 ? "border-t" : ""}`}
                style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
              >
                <span className="ac-num shrink-0 tabular-nums" style={{ color: "var(--ac-ink-2)" }}>
                  {day.date}
                </span>
                <span className="ac-num min-w-0 flex-1 text-right tabular-nums" style={{ color: day.windows.length ? "var(--ac-ink)" : "var(--ac-ink-3)" }}>
                  {day.windows.length === 0
                    ? "—"
                    : day.windows.map((window) => `${window.start}–${window.end}`).join("  ·  ")}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </Section>
  );
}

export function AvailabilityEditor({ board }: { board: AvailabilityBoard }) {
  const router = useRouter();
  const refresh = () => router.refresh();

  return (
    <div className="flex flex-col gap-7">
      <Section label="Your teaching week">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {DAYS.map((_, day) => (
            <DayCard key={day} day={day} board={board} onChanged={refresh} />
          ))}
        </div>
      </Section>

      <DayChanges board={board} onChanged={refresh} />
      <TimeOff board={board} onChanged={refresh} />
      <Preview board={board} />
    </div>
  );
}
