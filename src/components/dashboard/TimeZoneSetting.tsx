"use client";

import { useMemo, useState, useSyncExternalStore, useTransition, type CSSProperties } from "react";

import { saveMyTimezone, type ZoneResult } from "@/app/(dashboard)/zone-actions";
import { AC_MENU, SearchSelect } from "@/components/ui/search-select";
import { zoneName, zoneOptions } from "@/lib/sessions/zone-options";
import { viewerTimeZone } from "@/lib/student/timezone";

type Look = { className?: string; style?: CSSProperties };

/** The device's zone never changes under a page; null on the server so the first render matches the HTML. */
const subscribeNever = () => () => {};
const noZoneOnServer = () => null;

/**
 * "Your time zone", on the student's account page and the tutor's settings.
 *
 * Filled in from this device automatically (`ZoneSync`); picking one here
 * marks it chosen, and a device read never overrides a chosen zone.
 */
export function TimeZoneSetting({
  saved,
  who,
  field,
  button,
}: {
  saved: { zone: string; source: "device" | "chosen" } | null;
  who: "student" | "tutor";
  /** The dashboard's own field and button looks, so the card matches its page. */
  field: Look;
  button: Look;
}) {
  const device = useSyncExternalStore<string | null>(subscribeNever, viewerTimeZone, noZoneOnServer);
  const [zone, setZone] = useState(saved?.zone ?? "");
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ZoneResult | null>(null);
  const shown = zone || (device && device !== "UTC" ? device : "");
  const options = useMemo(() => zoneOptions([saved?.zone, device]), [saved?.zone, device]);

  function save() {
    setResult(null);
    start(async () => {
      setResult(await saveMyTimezone(shown, "chosen").catch(() => ({ ok: false as const, error: "We could not save that. Please try again." })));
    });
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <label htmlFor={`${who}-zone`} className="font-semibold" style={{ color: "var(--ac-ink)" }}>
        Your time zone
      </label>
      <div className="w-full max-w-sm">
        <SearchSelect
          id={`${who}-zone`}
          label="Your time zone"
          value={shown}
          onChange={(next) => {
            setZone(next);
            setResult(null);
          }}
          options={options}
          placeholder="Choose your time zone"
          searchPlaceholder="Search a city, country or GMT+4"
          {...field}
          menuClassName={AC_MENU}
        />
      </div>
      <p className="max-w-[62ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        {who === "tutor"
          ? "Your timetable shows times in this zone, and students in other countries see each class on their own clock. "
          : "Your tutor sees each class on your clock as well as theirs, and our emails give you your own time. "}
        {saved
          ? saved.source === "chosen"
            ? `You chose ${zoneName(saved.zone)}.`
            : `Set to ${zoneName(saved.zone)} from your device. Change it if that is not where you are.`
          : "Not saved yet: pick yours and save."}
      </p>
      <div>
        <button type="button" onClick={save} disabled={pending || !shown} {...button}>
          {pending ? "Saving…" : "Save time zone"}
        </button>
      </div>
      {result && (
        <p
          role={result.ok ? "status" : "alert"}
          className="text-[length:var(--ac-text-sm)] font-semibold"
          style={{ color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)" }}
        >
          {result.ok ? result.message : result.error}
        </p>
      )}
    </div>
  );
}
