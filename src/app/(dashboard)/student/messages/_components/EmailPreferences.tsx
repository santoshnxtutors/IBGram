"use client";

/**
 * What IBGram is allowed to email this student about (§5: notifications live
 * inside Messages, not on a seventh destination).
 *
 * One switch per channel per event, saved as it is pressed. The three states a
 * row can be in are different facts and are each said in words, because the
 * difference between them is the whole feature:
 *
 *   - **no row** — following the platform rule, whatever that currently is;
 *   - **a row with channels** — this student chose these;
 *   - **a row with none** — this student switched it off, deliberately.
 *
 * S4's "done when" is *"turning off class-reminder emails stops those and
 * nothing else"*, and that only holds if "off" is a saved value rather than an
 * absent row. The action keeps the empty array for exactly that reason.
 */

import { useMemo, useState, useTransition } from "react";
import { Check } from "lucide-react";

import { InlineError, NotMigrated, Panel, Section, Toast } from "@/components/student";
import { CHANNELS, CHANNEL_LABELS, type Channel } from "@/lib/notifications/types";
import type { StudentEvent, StudentNotificationSettings } from "@/lib/student/support-loader";

import { saveEmailPreference } from "../actions";

export function EmailPreferences({
  settings,
  events,
}: {
  settings: StudentNotificationSettings;
  events: StudentEvent[];
}) {
  const [chosen, setChosen] = useState<Record<string, Channel[]>>(() =>
    Object.fromEntries(settings.preferences.map((row) => [row.eventType, row.channels])),
  );
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const byGroup = useMemo(() => {
    const out = new Map<string, StudentEvent[]>();
    for (const event of events) out.set(event.group, [...(out.get(event.group) ?? []), event]);
    return [...out.entries()];
  }, [events]);

  if (!settings.migrated) {
    return (
      <Section label="What we email you">
        <NotMigrated what="Email settings" />
      </Section>
    );
  }

  const toggle = (event: StudentEvent, channel: Channel) => {
    const before = chosen[event.type] ?? [];
    const after = before.includes(channel)
      ? before.filter((one) => one !== channel)
      : [...before, channel];

    // Optimistic, and rolled back to `before` on failure. A switch that stays
    // where you put it while the save failed is a setting you believe you have.
    setChosen((prev) => ({ ...prev, [event.type]: after }));
    setError(null);
    setNote(null);

    start(async () => {
      const answer = await saveEmailPreference({ eventType: event.type, channels: after });
      if (answer.ok) {
        setNote(answer.message);
      } else {
        setError(answer.error);
        setChosen((prev) => ({ ...prev, [event.type]: before }));
      }
    });
  };

  return (
    <Section label="What we email you">
      {error && <InlineError className="mb-3">{error}</InlineError>}

      <div className="flex flex-col gap-4">
        {byGroup.map(([group, groupEvents]) => (
          <Panel key={group}>
            <h3 className="border-b px-4 py-3 font-bold sm:px-5" style={{ borderColor: "var(--ac-line)", color: "var(--ac-navy-900)" }}>
              {group}
            </h3>
            <ul className="divide-y divide-[var(--ac-line)]">
              {groupEvents.map((event) => {
                const picked = chosen[event.type];
                return (
                  <li
                    key={event.type}
                    className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5"
                  >
                    <span className="min-w-0 flex-1 basis-[55%]">
                      <span className="block font-semibold" style={{ color: "var(--ac-ink)" }}>
                        {event.label}
                      </span>
                      <span
                        className="block text-[length:var(--ac-text-xs)]"
                        style={{ color: "var(--ac-ink-3)" }}
                      >
                        {/* An event nothing raises says so. A switch that can
                            never fire, presented as live, is a setting the
                            student will one day rely on. */}
                        {!event.wired
                          ? "Nothing sends this yet, so choosing a channel will not produce a message."
                          : picked === undefined
                            ? "Following the standard setting."
                            : picked.length === 0
                              ? "Off everywhere."
                              : `${picked.map((one) => CHANNEL_LABELS[one]).join(", ")}.`}
                      </span>
                    </span>

                    <span className="flex flex-wrap items-center gap-1.5">
                      {CHANNELS.map((channel) => {
                        const on = (picked ?? []).includes(channel);
                        return (
                          <button
                            key={channel}
                            type="button"
                            role="switch"
                            aria-checked={on}
                            aria-label={`${CHANNEL_LABELS[channel]} for ${event.label}`}
                            disabled={pending}
                            onClick={() => toggle(event, channel)}
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-55"
                            style={
                              on
                                ? {
                                    borderColor: "var(--ac-navy-500)",
                                    background: "var(--ac-navy-500)",
                                    color: "var(--ac-ink-on-fill)",
                                  }
                                : {
                                    borderColor: "var(--ac-line-strong)",
                                    background: "var(--ac-surface)",
                                    color: "var(--ac-ink-3)",
                                  }
                            }
                          >
                            {/* The state is in `aria-checked`, in the tick and in
                                the line above, never in the colour alone. */}
                            {on && <Check aria-hidden className="size-4 shrink-0" />}
                            {CHANNEL_LABELS[channel]}
                            <span className="sr-only">{on ? " — on" : " — off"}</span>
                          </button>
                        );
                      })}
                    </span>
                  </li>
                );
              })}
            </ul>
          </Panel>
        ))}
      </div>

      <p className="mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        Switching everything off for one event is a real setting we keep. Anything you must be told
        — a password reset, a receipt — is sent whatever is chosen here.
      </p>

      {note && <Toast message={note} tone="ok" onDone={() => setNote(null)} />}
    </Section>
  );
}
