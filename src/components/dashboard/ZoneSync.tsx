"use client";

import { useEffect } from "react";

import { saveMyTimezone } from "@/app/(dashboard)/zone-actions";
import { viewerTimeZone } from "@/lib/student/timezone";

const KEY = "ibgram-zone-saved";

/**
 * Saves this browser's time zone, once per tab session, so the person on the
 * other side of a class — a tutor in Dubai booking a student in Lisbon — sees
 * it on the right clock without anybody typing a zone.
 *
 * Renders nothing. A zone the person picked on their account page is never
 * replaced by this (`saveZone`). "UTC" is skipped: it is what a browser that
 * hides its zone reports, not a place.
 */
export function ZoneSync() {
  useEffect(() => {
    const zone = viewerTimeZone();
    if (zone === "UTC" || zone.startsWith("Etc/")) return;
    try {
      if (sessionStorage.getItem(KEY) === zone) return;
    } catch {
      // Storage blocked: save anyway, the server skips an unchanged zone.
    }
    saveMyTimezone(zone, "device")
      .then((result) => {
        if (!result.ok) return;
        try {
          sessionStorage.setItem(KEY, zone);
        } catch {
          // Nothing to do.
        }
      })
      .catch(() => {});
  }, []);
  return null;
}
