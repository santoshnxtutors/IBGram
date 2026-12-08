"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CalendarClock, Check, MessageSquare, Users, Video, X } from "lucide-react";

import { answerDemoAction } from "@/app/(dashboard)/tutor/_lib/t2-actions";
import { EmptyInvite, InlineError, Panel, Skeleton, StatusDot, tutorButton, type DotTone } from "@/components/tutor";
import { fetchMyBookings, updateBooking, type Booking } from "@/lib/bookings/api";

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

const isPast = (b: Booking) =>
  b.status === "completed" || b.status === "cancelled" || new Date(b.scheduledAt) < new Date();

/** The timetable's tones, because it sits directly above this on the same page. */
const STATUS: Record<Booking["status"], { tone: DotTone; label: string }> = {
  requested: { tone: "warn", label: "Requested" },
  confirmed: { tone: "info", label: "Confirmed" },
  completed: { tone: "ok", label: "Completed" },
  cancelled: { tone: "danger", label: "Cancelled" },
};

// The rows arrive as JSON, so a status this build does not know still shows its own word.
const dot = (status: string) => STATUS[status as Booking["status"]] ?? { tone: "idle" as const, label: status };

const rule = (index: number) => (index > 0 ? { borderColor: "var(--ac-line)" } : undefined);

/**
 * A demo whose join link is a classroom is a class, and the timetable on the
 * same page already lists it with its join, move and cancel. Listed here too it
 * is one lesson in two rows, and this row's time and status go stale the
 * moment the class is moved or cancelled from the timetable.
 */
const isClass = (b: Booking) => Boolean(b.meetLink?.startsWith("/studio/"));

/**
 * Accept through the Studio path rather than the backend's status change,
 * which writes no class and mints a Google Meet: the same accept /tutor/work
 * uses, so a demo accepted on either page becomes the same class.
 */
async function acceptDemo(id: string): Promise<void> {
  const form = new FormData();
  form.set("bookingId", id);
  form.set("choice", "accept");
  const result = await answerDemoAction(form);
  if (!result.ok) throw new Error(result.error);
}

/**
 * Both sides of a demo class, from the same rows. The student gets join/cancel,
 * the tutor gets accept/decline/mark-done.
 *
 * No heading of its own: the page's `Section` label is the heading, and a
 * titled card under a section label is the double header this replaced.
 */
export function BookingsPanel({
  role,
  limit,
  showPast = false,
}: {
  role: "student" | "tutor";
  limit?: number;
  showPast?: boolean;
}) {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /**
   * State is written from the promise's continuations, never from the body:
   * `react-hooks/set-state-in-effect` is flow-insensitive and reads a direct
   * call (even after an `await`) as a render loop when the effect runs this.
   */
  const load = useCallback(
    () =>
      fetchMyBookings().then(
        ({ bookings: rows }) => {
          setBookings(rows.filter((b) => b.viewerRole === role && !isClass(b)));
          setFailed(false);
          setLoading(false);
        },
        () => {
          // Said, not hidden: an empty list here would tell a tutor that nobody
          // has asked for a demo, when the truth is that the list did not load.
          setFailed(true);
          setLoading(false);
        },
      ),
    [role],
  );

  useEffect(() => {
    load();
  }, [load]);

  const act = async (id: string, change: () => Promise<unknown>) => {
    setBusyId(id);
    setError(null);
    try {
      await change();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update that booking.");
    } finally {
      setBusyId(null);
    }
  };

  const { upcoming, past } = useMemo(() => {
    const sorted = [...bookings].sort((a, b) => +new Date(a.scheduledAt) - +new Date(b.scheduledAt));
    return { upcoming: sorted.filter((b) => !isPast(b)), past: sorted.filter(isPast).reverse() };
  }, [bookings]);

  const visible = limit ? upcoming.slice(0, limit) : upcoming;
  const messagesHref = role === "tutor" ? "/tutor/messages" : "/student/messages";

  return (
    <div className="flex flex-col gap-4">
      {error && <InlineError>{error}</InlineError>}

      {loading ? (
        <Skeleton lines={2} height={88} label="Loading your demo classes" />
      ) : failed ? (
        <InlineError
          onRetry={() => {
            setLoading(true);
            load();
          }}
        >
          Your demo classes could not be loaded.
        </InlineError>
      ) : visible.length === 0 ? (
        <EmptyInvite
          title={role === "tutor" ? "No demo requests yet" : "No demos booked yet"}
          action={
            role === "student" ? (
              <Link href="/student/tutors" {...tutorButton("primary")}>
                <Users className="size-4" /> Find a tutor
              </Link>
            ) : undefined
          }
        >
          {role === "tutor"
            ? "Demo requests waiting for your answer land here; booked demos are on your timetable. Keep your profile live and share it to get more requests."
            : "Pick a tutor and book a free demo class — it takes under a minute."}
        </EmptyInvite>
      ) : (
        <Panel>
          <ul>
            {visible.map((b, index) => {
              const other = role === "tutor" ? b.student : b.tutor;
              const busy = busyId === b.id;
              return (
                <li
                  key={b.id}
                  className={`flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between ${index > 0 ? "border-t" : ""}`}
                  style={rule(index)}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                        {b.subject}
                      </span>
                      <span className="text-[length:var(--ac-text-xs)]">
                        <StatusDot {...dot(b.status)} />
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                      {role === "tutor" ? "Student" : "Tutor"}:{" "}
                      <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                        {other.name}
                      </span>
                    </p>
                    <p
                      className="ac-num mt-1 flex items-center gap-1.5 text-[length:var(--ac-text-xs)]"
                      style={{ color: "var(--ac-ink-3)" }}
                    >
                      <CalendarClock className="size-3.5" /> {when(b.scheduledAt)}
                    </p>
                    {b.notes && (
                      <p className="mt-1.5 text-[length:var(--ac-text-xs)] italic" style={{ color: "var(--ac-ink-3)" }}>
                        &ldquo;{b.notes}&rdquo;
                      </p>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-wrap gap-2">
                    {role === "tutor" && b.status === "requested" && (
                      <button type="button" disabled={busy} onClick={() => act(b.id, () => acceptDemo(b.id))} {...tutorButton("primary")}>
                        <Check className="size-4" /> Accept
                      </button>
                    )}
                    {/* Only a demo confirmed before the Studio reaches this: a classroom link is a class, filtered out above. */}
                    {b.status === "confirmed" && b.meetLink && (
                      <a href={b.meetLink} target="_blank" rel="noopener noreferrer" {...tutorButton("primary")}>
                        <Video className="size-4" /> Join Meet
                      </a>
                    )}
                    {role === "tutor" && b.status === "confirmed" && !b.meetLink && (
                      <Link href={`/demo/${b.id}`} {...tutorButton("ghost")}>
                        <Video className="size-4" /> Start
                      </Link>
                    )}
                    {b.status === "confirmed" && (
                      <Link href={messagesHref} {...tutorButton("ghost")}>
                        <MessageSquare className="size-4" /> Chat
                      </Link>
                    )}
                    {role === "tutor" && b.status === "confirmed" && (
                      <button type="button" disabled={busy} onClick={() => act(b.id, () => updateBooking(b.id, "completed"))} {...tutorButton("ghost")}>
                        Mark done
                      </button>
                    )}
                    {(b.status === "requested" || b.status === "confirmed") && (
                      <button type="button" disabled={busy} onClick={() => act(b.id, () => updateBooking(b.id, "cancelled"))} {...tutorButton("ghost")}>
                        <X className="size-4" /> {role === "tutor" ? "Decline" : "Cancel"}
                      </button>
                    )}
                    {role === "student" && b.status === "requested" && (
                      <span className="self-center text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                        Waiting for the tutor
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {limit && upcoming.length > limit ? (
            <div className="border-t px-4 py-3" style={{ borderColor: "var(--ac-line)" }}>
              <Link href={role === "tutor" ? "/tutor/schedule" : "/student/schedule"} {...tutorButton("ghost")}>
                View all {upcoming.length}
              </Link>
            </div>
          ) : null}
        </Panel>
      )}

      <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        {role === "tutor"
          ? "Accepting a request puts it on your timetable as a class with its own classroom, and opens a chat with the student."
          : "Once your tutor accepts, the demo is on your timetable with its classroom."}
      </p>

      {showPast && past.length > 0 && (
        <div>
          <h3 className="ac-section mb-2.5">Past &amp; cancelled</h3>
          <Panel>
            <ul>
              {past.map((b, index) => (
                <li
                  key={b.id}
                  className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 ${index > 0 ? "border-t" : ""}`}
                  style={rule(index)}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {b.subject}
                    </span>
                    <span className="ac-num block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                      {role === "tutor" ? b.student.name : b.tutor.name} · {when(b.scheduledAt)}
                    </span>
                  </span>
                  <span className="text-[length:var(--ac-text-xs)]">
                    <StatusDot {...dot(b.status)} />
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      )}
    </div>
  );
}
