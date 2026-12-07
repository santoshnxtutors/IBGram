"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Bell } from "lucide-react";

import { Skeleton, studentButton } from "@/components/student";
/**
 * NOTE: `home-loader.ts` imports `server-only`. This is a `"use client"` file,
 * so that import must stay a TYPE import — a value import from here takes down
 * every page in the route group.
 */
import type { HomeNotification } from "@/lib/student/home-loader";
import { groupNotifications, unreadCount } from "@/lib/student/notifications";

import { markStudentNotificationsRead } from "./notification-actions";

/**
 * The §S1 notification bell: real `Notification` rows, grouped, deep-linked,
 * mark-read.
 *
 * All four rules live in `src/lib/student/notifications.ts` and none of them
 * is re-implemented here — `groupNotifications` collapses by kind and day,
 * `unreadCount` counts, and `notificationHref` (inside the grouper) is what
 * makes `group.href` safe to render: an `href` written by whatever raised the
 * notification is a trust boundary, and only an internal absolute path
 * survives it.
 *
 * ## Why the zone is a prop that can be null
 *
 * The day labels ("Today", "Yesterday", "Mon, 3 Mar") are computed in the
 * VIEWER's zone, and the server does not know it — the schema has no column
 * for a student's timezone. Grouping on the server with the server's zone and
 * then re-grouping on the client with the browser's would produce two
 * different sets of labels for the same rows, which React reports as a
 * hydration mismatch and a parent reads as a bug. So the page resolves the
 * zone after mount and passes it down; until it arrives the panel shows a
 * skeleton rather than a wrong date. The badge needs no zone and is correct
 * from the first paint.
 */
export function NotificationBell({
  rows,
  truncated,
  now,
  zone,
  align = "right",
  panelId = "student-notifications",
}: {
  /** null when `Notification` is not migrated on this environment. */
  rows: HomeNotification[] | null;
  /** True when the loader hit its 50-row ceiling. */
  truncated: boolean;
  now: number;
  /** The viewer's IANA zone, or null until the client has resolved it. */
  zone: string | null;
  /** Which edge the panel opens from. "left" for the desktop rail. */
  align?: "left" | "right";
  /** Unique per rendered bell; the shell draws one in the rail and one in the phone bar. */
  panelId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [marked, setMarked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  /**
   * The rows with anything marked in this session folded in, ONCE.
   *
   * The badge, the group counts and each row's "New" word all read this one
   * list, so they cannot disagree about what is unread. The timestamp written
   * in is the page's own `now` — a real instant, never persisted from here;
   * the server stamps the row with its own clock.
   */
  const visible = useMemo(() => {
    if (!rows) return [];
    if (marked.length === 0) return rows;
    const done = new Set(marked);
    const at = new Date(now).toISOString();
    return rows.map((row) => (row.readAt || !done.has(row.id) ? row : { ...row, readAt: at }));
  }, [rows, marked, now]);

  const count = unreadCount(visible);
  const groups = useMemo(
    () => (zone ? groupNotifications(visible, now, zone) : []),
    [visible, now, zone],
  );

  /**
   * Nothing is struck off optimistically.
   *
   * `marked` is only extended when the server says it wrote the rows, so a
   * failed action leaves the badge honest instead of clearing a count the
   * database still holds. There is no rollback path because there is nothing
   * to roll back.
   */
  async function mark(ids: string[]) {
    if (busy || ids.length === 0) return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await markStudentNotificationsRead(ids);
      if (result.ok) setMarked((prev) => [...prev, ...ids]);
      else setFailure(result.error ?? "That could not be saved.");
    } catch {
      setFailure("That could not be saved. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const unreadIds = visible.filter((row) => !row.readAt).map((row) => row.id);

  return (
    <div
      className="relative"
      // Escape closes it from anywhere inside, including the panel's links.
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpen(false);
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={panelId}
        className="relative inline-flex size-11 shrink-0 items-center justify-center rounded-[var(--ac-radius-sm)] border"
        style={{
          background: "var(--ac-surface)",
          borderColor: "var(--ac-line-strong)",
          color: "var(--ac-ink)",
        }}
      >
        <Bell aria-hidden className="size-5" />
        {count > 0 && (
          // Navy, not the brand orange: this is a fill with text on it, and
          // white on #f6871f is about 2.3:1.
          <span
            aria-hidden
            className="ac-num absolute -right-1 -top-1 min-w-[18px] rounded-full px-1 text-[11px] font-bold leading-[18px]"
            style={{ background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }}
          >
            {count > 9 ? "9+" : count}
          </span>
        )}
        <span className="sr-only">
          {rows === null
            ? "Notifications are not switched on yet"
            : count > 0
              ? `Notifications, ${count} unread`
              : "Notifications"}
        </span>
      </button>

      {open && (
        <>
          <div
            id={panelId}
            role="region"
            aria-label="Notifications"
            className={`absolute ${align === "left" ? "left-0" : "right-0"} top-[calc(100%+8px)] z-50 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-[var(--ac-radius)] border`}
            // The one place a shadow is right: an overlay has to separate from
            // the page under it, and `Toast` in the component set uses the same
            // token for the same reason. Everything flat keeps the hairline.
            style={{
              borderColor: "var(--ac-line)",
              background: "var(--ac-surface)",
              boxShadow: "var(--ac-shadow-overlay)",
            }}
          >
            <div
              className="flex items-center justify-between gap-3 border-b px-3 py-1.5"
              style={{ borderColor: "var(--ac-line)" }}
            >
              <h2 className="ac-section">NOTIFICATIONS</h2>
              {unreadIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => void mark(unreadIds)}
                  disabled={busy}
                  {...studentButton("quiet", "shrink-0")}
                >
                  {busy ? "Marking…" : "Mark all read"}
                </button>
              )}
            </div>

            {rows === null ? (
              // Not `<NotMigrated />`: that is a bordered box and this is
              // already inside one — §4 forbids the card-in-a-card. Same words.
              <p className="px-3 py-4" style={{ color: "var(--ac-ink-2)" }}>
                Notifications are not switched on yet. The database migration for them has not run on this
                environment — nothing is lost, and they will appear here once it does.
              </p>
            ) : !zone ? (
              <div className="p-3">
                <Skeleton lines={2} height={44} label="Loading your notifications" />
              </div>
            ) : groups.length === 0 ? (
              <p className="px-3 py-4" style={{ color: "var(--ac-ink-2)" }}>
                Nothing yet. Class reminders, replies from your tutor and payment receipts arrive here.
              </p>
            ) : (
              <ul className="max-h-[60vh] divide-y overflow-y-auto" style={{ borderColor: "var(--ac-line)" }}>
                {groups.map((group) => (
                  <li key={group.id} className="min-w-0">
                    <Link
                      href={group.href}
                      onClick={() => {
                        setOpen(false);
                        if (group.unread > 0) void mark(group.ids);
                      }}
                      className="flex min-w-0 items-start gap-2 px-3 py-3"
                    >
                      <span
                        aria-hidden
                        className="mt-[7px] size-[7px] shrink-0 rounded-full"
                        style={{
                          background:
                            group.unread === 0
                              ? "transparent"
                              : group.urgent
                                ? "var(--ac-danger)"
                                : "var(--ac-azure-500)",
                        }}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
                          {group.title}
                        </span>
                        {group.body && (
                          <span className="mt-0.5 block truncate" style={{ color: "var(--ac-ink-2)" }}>
                            {group.body}
                          </span>
                        )}
                        {/* The dot above is never the only signal — "New" and
                            "Urgent" are words, and the day is spelled out. */}
                        <span
                          className="mt-0.5 block text-[length:var(--ac-text-xs)]"
                          style={{ color: "var(--ac-ink-3)" }}
                        >
                          {[
                            // A group of one has the writer's own title, so
                            // the sender is said here; a bigger group's title
                            // already carries it.
                            group.count === 1 && group.actor ? `From ${group.actor}` : null,
                            group.dayLabel,
                            group.unread > 0 ? "New" : null,
                            group.urgent ? "Urgent" : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}

            {failure && (
              <p
                role="alert"
                className="border-t px-3 py-2 text-[length:var(--ac-text-sm)]"
                style={{ borderColor: "var(--ac-line)", color: "var(--ac-danger)" }}
              >
                {failure}
              </p>
            )}

            {truncated && (
              <p
                className="border-t px-3 py-2 text-[length:var(--ac-text-xs)]"
                style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink-3)" }}
              >
                Showing your {rows?.length ?? 0} most recent.
              </p>
            )}
          </div>

          {/* The click-catcher sits AFTER the panel in the DOM so Tab reaches
              the notifications first, and under it in z-order so it cannot
              swallow their clicks. */}
          <button
            type="button"
            aria-label="Close notifications"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-40 cursor-default"
          />
        </>
      )}
    </div>
  );
}
