"use client";

/**
 * The two places this server-rendered page needs the VIEWER's clock.
 *
 * The page itself is a server component, which means every absolute time it
 * prints would otherwise be formatted in the server's zone — IST, on our
 * boxes. §S2 is explicit that this is a bug, not a detail: the business
 * teaches students in Dubai and Riyadh, and 4:30 PM shown to a family in the
 * Gulf is out by an hour and a half.
 *
 * So the first render — on the server, and the first paint in the browser —
 * says `UTC`, visibly labelled, and the zone is corrected once the browser can
 * answer. Both states are honest: neither shows a local-looking time that is
 * not local. `viewerTimeZone()` itself falls back to UTC for the same reason,
 * and its comment says why it must not fall back to India.
 *
 * The `.then()` shape is required, not stylistic: `react-hooks/
 * set-state-in-effect` is flow-insensitive and only accepts state set from a
 * promise continuation. Same pattern as `src/app/(dashboard)/student/page.tsx`.
 */

import { useEffect, useState } from "react";

import { formatClassTime, viewerTimeZone } from "@/lib/student/timezone";

const FALLBACK = "UTC";

function useViewerZone(): string {
  const [zone, setZone] = useState(FALLBACK);

  useEffect(() => {
    let live = true;
    Promise.resolve(viewerTimeZone()).then((resolved) => {
      if (live) setZone(resolved);
    });
    return () => {
      live = false;
    };
  }, []);

  return zone;
}

/**
 * One instant, in the viewer's zone, with the zone named.
 *
 * `now` comes from the page so every time on the screen agrees about what
 * "today" is — a component reading its own clock is how one row says TOMORROW
 * about the same class another row dates.
 */
export function WhenLocal({
  at,
  now,
  full = false,
  sentence = false,
}: {
  at: string;
  now: number;
  /** `WED 4 MAR · 4:30 PM GST` rather than the short eyebrow. */
  full?: boolean;
  /**
   * `Wed 4 Mar · 4:30 PM GST`: the day in sentence case, for a time inside a
   * sentence or a button. The capitals are an eyebrow's, and the parent
   * pages still use them that way, so this is opt-in.
   */
  sentence?: boolean;
}) {
  const zone = useViewerZone();
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return null;

  const parts = formatClassTime(when, zone, now);
  const label = sentence
    ? parts.label.replace(parts.day, parts.day.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase()))
    : parts.label;
  return (
    <time dateTime={at} title={parts.full} className="whitespace-nowrap">
      {full ? parts.full : label}
    </time>
  );
}

/**
 * The viewer's zone, as a form field.
 *
 * `AvailabilityFilter.timeZone` is required and has no default — deliberately,
 * so that nothing can quietly assume `Asia/Kolkata`. The filter form is a
 * plain GET form, so the zone travels with it in a hidden input, and
 * `parseFilters` drops the whole availability facet when it is absent rather
 * than guessing a region.
 */
export function ZoneField() {
  const zone = useViewerZone();
  return <input type="hidden" name="tz" value={zone} readOnly />;
}
