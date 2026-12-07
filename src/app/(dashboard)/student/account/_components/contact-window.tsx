"use client";

/**
 * When our team may phone — the §S6 contact window, "don't call before 4pm".
 *
 * The zone sits beside the two times and has no blank option once a zone is
 * known, because the times mean nothing without it. A new window starts in the
 * browser's own zone: the server cannot know where the family is, and a
 * default of India would quietly be wrong for every family in the Gulf.
 */

import Link from "next/link";
import { useActionState, useState, useSyncExternalStore } from "react";

import { InlineError, Panel, Toast, studentButton } from "@/components/student";
import { CONTACT_ZONES, type ContactWindow } from "@/lib/student/contact-window";
import { viewerTimeZone } from "@/lib/student/timezone";

import { saveContactWindow, type ContactWindowResult } from "../contact-actions";

const FIELD =
  "min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 outline-none focus:border-[var(--ac-azure-500)]";

const fieldStyle = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
} as const;

/** The browser's zone never changes under a page, so there is nothing to
 *  subscribe to. `null` on the server, so the first render matches the HTML
 *  and the browser's zone arrives on the render after hydration. */
const subscribeNever = () => () => {};
const noZoneOnServer = () => null;

export function ContactWindowForm({ saved, hasProfile }: { saved: ContactWindow | null; hasProfile: boolean }) {
  const browserZone = useSyncExternalStore<string | null>(subscribeNever, viewerTimeZone, noZoneOnServer);
  const [from, setFrom] = useState(saved?.from ?? "");
  const [until, setUntil] = useState(saved?.until ?? "");
  const [zone, setZone] = useState<string | null>(saved?.timeZone ?? null);

  const [result, submit, pending] = useActionState<ContactWindowResult | null, FormData>(
    async (previous, formData) => {
      const outcome = await saveContactWindow(previous, formData);
      // Controlled fields keep what was typed, which is right after a save
      // and wrong after a removal.
      if (outcome.ok && formData.get("intent") === "clear") {
        setFrom("");
        setUntil("");
        setZone(null);
      }
      return outcome;
    },
    null,
  );

  if (!hasProfile) {
    return (
      <Panel className="px-4 py-4">
        <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
          Add your phone number first
        </p>
        <p className="mt-1 max-w-[58ch]" style={{ color: "var(--ac-ink-2)" }}>
          The hours we may call are kept with your phone number, on your profile. Add it there, then choose them
          here.
        </p>
        <div className="mt-3.5">
          <Link href="/student/profile" {...studentButton("ghost")}>
            Edit profile
          </Link>
        </div>
      </Panel>
    );
  }

  const shown = zone ?? browserZone ?? "";
  const zones = [...new Set([shown, ...CONTACT_ZONES])].filter(Boolean);

  return (
    <Panel className="px-4 py-4">
      <p className="max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
        Our team sometimes phones about classes and payments. Choose the hours that suit you and we will keep to
        them, in your time zone rather than ours.
      </p>

      <form action={submit} className="mt-4 flex min-w-0 flex-col gap-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-[1fr_1fr_2fr]">
          <div className="min-w-0">
            <label htmlFor="contact-from" className="mb-1 block font-semibold" style={{ color: "var(--ac-ink)" }}>
              From
            </label>
            <input
              id="contact-from"
              name="from"
              type="time"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
              className={FIELD}
              style={fieldStyle}
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="contact-until" className="mb-1 block font-semibold" style={{ color: "var(--ac-ink)" }}>
              Until
            </label>
            <input
              id="contact-until"
              name="until"
              type="time"
              value={until}
              onChange={(event) => setUntil(event.target.value)}
              className={FIELD}
              style={fieldStyle}
            />
          </div>
          <div className="col-span-2 min-w-0 sm:col-span-1">
            <label htmlFor="contact-zone" className="mb-1 block font-semibold" style={{ color: "var(--ac-ink)" }}>
              Your time zone
            </label>
            <select
              id="contact-zone"
              name="timeZone"
              value={shown}
              onChange={(event) => setZone(event.target.value)}
              className={FIELD}
              style={fieldStyle}
            >
              {!shown && <option value="">Choose your time zone</option>}
              {zones.map((option) => (
                <option key={option} value={option}>
                  {option.replace(/_/g, " ")}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={pending} {...studentButton("primary")}>
            {pending ? "Saving…" : "Save"}
          </button>
          {saved && (
            <button type="submit" name="intent" value="clear" disabled={pending} {...studentButton("ghost")}>
              Remove the window
            </button>
          )}
        </div>
      </form>

      {result && !result.ok && <InlineError className="mt-3">{result.message}</InlineError>}
      {result?.ok && <Toast message={result.message} tone="ok" />}
    </Panel>
  );
}
