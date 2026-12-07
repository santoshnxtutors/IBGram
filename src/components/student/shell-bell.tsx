"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

import { loadMyNotifications } from "@/app/(dashboard)/student/_components/notification-actions";
import { NotificationBell } from "@/app/(dashboard)/student/_components/notification-bell";
import { viewerZone } from "@/lib/student/week";

export type ShellNotifications = Awaited<ReturnType<typeof loadMyNotifications>>;

/**
 * The viewer's notifications for the shell, read once per page the student
 * opens. Null until the first answer, so the bell renders nothing rather than
 * a count it does not have. The zone is the browser's, resolved after mount.
 */
export function useShellNotifications(): { data: ShellNotifications | null; zone: string | null } {
  const pathname = usePathname();
  const [data, setData] = useState<ShellNotifications | null>(null);
  const [zone, setZone] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    loadMyNotifications()
      .then((answer) => {
        if (live) setData(answer.ok ? answer : null);
      })
      .catch(() => undefined);
    Promise.resolve(viewerZone()).then((resolved) => {
      if (live) setZone(resolved);
    });
    return () => {
      live = false;
    };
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
