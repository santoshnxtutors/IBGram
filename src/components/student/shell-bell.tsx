"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";

import { loadMyNotifications } from "@/app/(dashboard)/student/_components/notification-actions";
import { NotificationBell } from "@/app/(dashboard)/student/_components/notification-bell";
import { viewerZone } from "@/lib/student/week";

export type ShellNotifications = Awaited<ReturnType<typeof loadMyNotifications>>;

/** A tab switch re-reads the bell at most this often. Opening the dashboard always reads it. */
export const BELL_REREAD_MS = 60_000;

/**
 * The viewer's notifications for the shell. Null until the first answer, so
 * the bell renders nothing rather than a count it does not have. The zone is
 * the browser's, resolved after mount.
 *
 * Read on the first page and then at most once a minute as the student moves
 * between tabs, not on every tab. The read is a server action, and every tab
 * switch used to send one: a second request beside the page itself, and one
 * that any on-page action (Classes' homework read) had to queue behind.
 *
 * The shell outlives every page, so the last read is remembered across
 * navigations, and an answer still lands after the student has moved on: it
 * is their own bell either way. A failed read is forgotten, so the next tab
 * switch asks again.
 */
export function useShellNotifications(): { data: ShellNotifications | null; zone: string | null } {
  const pathname = usePathname();
  const [data, setData] = useState<ShellNotifications | null>(null);
  const [zone, setZone] = useState<string | null>(null);
  const mounted = useRef(false);
  const askedAt = useRef(0);

  useEffect(() => {
    mounted.current = true;
    Promise.resolve(viewerZone()).then((resolved) => {
      if (mounted.current) setZone(resolved);
    });
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const now = Date.now();
    if (now - askedAt.current < BELL_REREAD_MS) return;
    askedAt.current = now;
    loadMyNotifications()
      .then((answer) => {
        if (!answer.ok) askedAt.current = 0;
        if (mounted.current) setData(answer.ok ? answer : null);
      })
      .catch(() => {
        askedAt.current = 0;
      });
  }, [pathname]);

  return { data, zone };
}

export function ShellBell({
  data,
  zone,
  align,
  panelId,
}: {
  data: ShellNotifications | null;
  zone: string | null;
  align?: "left" | "right";
  panelId: string;
}) {
  if (!data) return null;
  return (
    <NotificationBell
      // Remount on a fresh read so locally marked rows do not outlive it.
      key={data.now}
      rows={data.rows}
      truncated={data.truncated}
      now={data.now}
      zone={zone}
      align={align}
      panelId={panelId}
    />
  );
}
