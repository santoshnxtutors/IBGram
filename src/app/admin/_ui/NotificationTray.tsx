"use client";

import { type ReactNode, useEffect, useId, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell } from "lucide-react";

import { clearReadNotificationsAction, markAllNotificationsReadAction } from "../_lib/notification-actions";

export type TrayNotice = {
  id: string;
  title: string;
  /** Where acting on it happens; null sends the person to the inbox. */
  href: string | null;
  unread: boolean;
  urgent: boolean;
  /** Rendered on the server (a `<Timestamp>`), so "now" is never read during a client render. */
  time: ReactNode;
};

/**
 * The command bar's bell (adminplan §4.7) and the tray it opens (§4.8).
 *
 * The newest few notices, unread first, each linking to where it is acted on;
 * the inbox is the full list. The count and the rows come from the server with
 * the page, so the badge is as fresh as the page it sits on.
 */
export function NotificationTray({
  unread,
  notices,
  inboxHref = "/admin/inbox",
  error = null,
}: {
  unread: number;
  notices: readonly TrayNotice[];
  inboxHref?: string;
  /** Why the notices could not be read, said in the tray instead of a silent empty list. */
  error?: string | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const root = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const badge = unread > 99 ? "99+" : String(unread);

  function markAllRead() {
    setFailure(null);
    startTransition(async () => {
      const result = await markAllNotificationsReadAction();
      if (!result.ok) {
        setFailure(result.error);
        return;
      }
      router.refresh();
    });
  }

  function clearRead() {
    setFailure(null);
    startTransition(async () => {
      const result = await clearReadNotificationsAction();
      if (!result.ok) {
        setFailure(result.error);
        return;
      }
      router.refresh();
    });
  }

  const readCount = notices.filter((n) => !n.unread).length;

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
        className="relative grid size-8 place-items-center rounded-[var(--ac-radius-sm)] border transition-colors hover:bg-[var(--ac-azure-50)]"
        style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
      >
        <Bell aria-hidden className="size-4" />
        {unread > 0 && (
          <span
            aria-hidden
            className="ac-num absolute -right-1.5 -top-1.5 min-w-[18px] rounded-full px-1 text-center text-[10px] font-semibold leading-[18px]"
            style={{ background: "var(--ac-danger)", color: "var(--ac-ink-on-fill)" }}
          >
            {badge}
          </span>
        )}
      </button>

      {open && (
        <div
          id={panelId}
          role="region"
          aria-label="Notifications"
          className="fixed inset-x-2 top-[calc(var(--ac-bar-h)+4px)] z-40 rounded-[var(--ac-radius)] border sm:absolute sm:inset-x-auto sm:right-0 sm:top-[calc(100%+6px)] sm:w-[360px]"
          style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line)", boxShadow: "var(--ac-shadow-overlay)" }}
        >
          <div className="flex items-center justify-between gap-2 border-b px-3 py-2" style={{ borderColor: "var(--ac-line)" }}>
            <p className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink)" }}>
              Notifications
              <span className="ml-1.5 font-normal" style={{ color: "var(--ac-ink-3)" }}>
                {unread > 0 ? `${unread} unread` : "all read"}
              </span>
            </p>
            <span className="flex items-center gap-1.5">
              {unread > 0 && (
                <button
                  type="button"
                  onClick={markAllRead}
                  disabled={pending}
                  className="rounded-[var(--ac-radius-sm)] border px-2 py-1 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-60"
                  style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" }}
                >
                  {pending ? "Marking…" : "Mark all read"}
                </button>
              )}
              {readCount > 0 && (
                <button
                  type="button"
                  onClick={clearRead}
                  disabled={pending}
                  className="rounded-[var(--ac-radius-sm)] border px-2 py-1 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-60"
                  style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-danger)" }}
                >
                  Clear read
                </button>
              )}
            </span>
          </div>

          {failure && (
            <p role="alert" className="px-3 pt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-danger)" }}>
              {failure}
            </p>
          )}

          {error ? (
            <p role="status" className="px-3 py-4 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              {error}
            </p>
          ) : notices.length === 0 ? (
            <p className="px-3 py-4 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              Nothing new. Assignments, breaches and handovers land here.
            </p>
          ) : (
            <ul className="max-h-[60vh] overflow-y-auto py-1">
              {notices.map((notice) => (
                <li key={notice.id}>
                  <Link
                    href={notice.href ?? inboxHref}
                    onClick={() => setOpen(false)}
                    className="flex items-start gap-2 px-3 py-2 transition-colors hover:bg-[var(--ac-azure-50)]"
                  >
                    <span
                      aria-hidden
                      className="mt-1.5 size-2 shrink-0 rounded-full"
                      style={{
                        background: notice.unread
                          ? notice.urgent
                            ? "var(--ac-danger)"
                            : "var(--ac-azure-500)"
                          : "transparent",
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className="block truncate text-[length:var(--ac-text-sm)]"
                        style={{ color: "var(--ac-ink)", fontWeight: notice.unread ? 600 : 400 }}
                      >
                        {notice.title}
                        {notice.unread && <span className="sr-only"> (unread{notice.urgent ? ", urgent" : ""})</span>}
                      </span>
                      <span className="block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                        {notice.time}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}

          <div className="border-t px-3 py-2" style={{ borderColor: "var(--ac-line)" }}>
            <Link
              href={inboxHref}
              onClick={() => setOpen(false)}
              className="text-[length:var(--ac-text-sm)] font-semibold underline-offset-2 hover:underline"
              style={{ color: "var(--ac-navy-700)" }}
            >
              Open inbox
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
