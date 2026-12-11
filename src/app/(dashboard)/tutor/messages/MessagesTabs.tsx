"use client";

import { useMemo, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { Bell, CheckCheck, LifeBuoy, MessageSquare, Users } from "lucide-react";

import { DashboardThreads } from "@/components/threads/DashboardThreads";
import { NotWhileViewing } from "@/components/dashboard/ViewingAs";
import { EmptyInvite, InlineError, Panel, Section, Timestamp, tutorButton } from "@/components/tutor";
import { CHANNELS, CHANNEL_LABELS, type Channel } from "@/lib/notifications/types";

import { markNotificationsRead, saveNotificationPreference } from "../_lib/t5-actions";
import { groupNotifications, type NotificationRow } from "../_lib/t5-view";

type EventRow = { type: string; label: string; group: string; wired: boolean };

/**
 * One surface for everything that reaches a tutor.
 *
 * Two tabs rather than two routes: "did anyone message me" and "did anything
 * happen" are the same question asked twice, and a tutor between classes
 * should not have to guess which page holds the answer.
 *
 * The chat half is `DashboardThreads` — the component the student dashboard
 * and the admin inbox already use — for student threads and the operations
 * thread. Parents are their own tab: a parent thread has no `Conversation`
 * behind it, so it is not a row in that list (`parent/_lib/parent-threads.ts`).
 */
export function MessagesTabs({
  rows,
  unread,
  preferences,
  events,
  groupLabels,
  supportWindow,
  parents,
  parentsWaiting,
  initialTab = "threads",
}: {
  rows: NotificationRow[];
  unread: number;
  preferences: Array<{ eventType: string; channels: Channel[] }>;
  events: EventRow[];
  groupLabels: Record<string, string>;
  supportWindow: string;
  parents: ReactNode;
  parentsWaiting: number;
  initialTab?: "threads" | "parents" | "alerts";
}) {
  const [tab, setTab] = useState<"threads" | "parents" | "alerts">(initialTab);

  return (
    <div className="flex flex-col gap-5">
      {/* The sub-nav's sunk track, so the tabs read like every other tutor
          sub-nav. It wraps rather than scrolls: at 360px the three tabs share
          the row and grow to fill it. */}
      <div
        role="tablist"
        aria-label="Messages and notifications"
        className="flex min-w-0 flex-wrap gap-1 self-stretch rounded-[calc(var(--ac-radius-sm)+4px)] p-1 sm:self-start"
        style={{ background: "var(--ac-surface-2)" }}
      >
        {(
          [
            { key: "threads" as const, label: "Conversations", icon: MessageSquare, badge: 0 },
            { key: "parents" as const, label: "Parents", icon: Users, badge: parentsWaiting },
            { key: "alerts" as const, label: "Notifications", icon: Bell, badge: unread },
          ]
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => setTab(item.key)}
            className="tu-row-link inline-flex min-h-11 flex-auto items-center justify-center gap-2 whitespace-nowrap rounded-[var(--ac-radius-sm)] px-3 text-[14px] font-semibold sm:flex-none sm:px-3.5 md:min-h-10"
            style={
              tab === item.key
                ? { background: "var(--ac-surface)", color: "var(--ac-navy-900)", boxShadow: "var(--tu-shadow-1), inset 0 -2px 0 var(--ac-navy-900)" }
                : { color: "var(--ac-ink-2)" }
            }
          >
            <item.icon aria-hidden className="hidden size-4 shrink-0 sm:block" />
            {item.label}
            {item.badge > 0 && (
              <span
                className="tu-fig grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[12px] leading-none"
                style={{ background: "var(--tu-attention)", color: "var(--ac-ink)" }}
              >
                {item.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {tab === "threads" ? (
        <>
          <p className="tu-panel flex items-start gap-2.5 px-4 py-3 text-[14px] md:px-5" style={{ color: "var(--ac-ink-2)" }}>
            <LifeBuoy aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: "var(--ac-navy-700)" }} />
            <span className="min-w-0">{supportWindow}</span>
          </p>
          <NotWhileViewing what="Chat conversations and contacts">
            <DashboardThreads />
          </NotWhileViewing>
        </>
      ) : tab === "parents" ? (
        parents
      ) : (
        <NotificationCentre
          rows={rows}
          unread={unread}
          preferences={preferences}
          events={events}
          groupLabels={groupLabels}
        />
      )}
    </div>
  );
}

function NotificationCentre({
  rows,
  unread,
  preferences,
  events,
  groupLabels,
}: {
  rows: NotificationRow[];
  unread: number;
  preferences: Array<{ eventType: string; channels: Channel[] }>;
  events: EventRow[];
  groupLabels: Record<string, string>;
}) {
  const [saved, setSaved] = useState<Record<string, Channel[]>>(() =>
    Object.fromEntries(preferences.map((pref) => [pref.eventType, pref.channels])),
  );
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const groups = useMemo(() => groupNotifications(rows, groupLabels), [rows, groupLabels]);
  const byGroup = useMemo(() => {
    const out = new Map<string, EventRow[]>();
    for (const event of events) out.set(event.group, [...(out.get(event.group) ?? []), event]);
    return [...out.entries()];
  }, [events]);

  const markRead = (id?: string) => {
    setError(null);
    start(async () => {
      const form = new FormData();
      if (id) form.set("id", id);
      const answer = await markNotificationsRead(form);
      if (answer.ok) setNote(answer.message);
      else setError(answer.error);
    });
  };

  const toggleChannel = (eventType: string, channel: Channel) => {
    const current = saved[eventType] ?? [];
    const next = current.includes(channel) ? current.filter((c) => c !== channel) : [...current, channel];
    setSaved((prev) => ({ ...prev, [eventType]: next }));
    setError(null);
    start(async () => {
      const answer = await saveNotificationPreference({ eventType, channels: next });
      if (answer.ok) setNote(answer.message);
      else {
        setError(answer.error);
        setSaved((prev) => ({ ...prev, [eventType]: current }));
      }
    });
  };

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <Section
        label={`Recent · ${rows.length}`}
        action={
          unread > 0 ? (
            <button type="button" disabled={pending} onClick={() => markRead()} {...tutorButton("ghost")}>
              <CheckCheck aria-hidden className="size-4" /> Mark all read
            </button>
          ) : null
        }
      >
        {groups.length === 0 ? (
          <EmptyInvite title="Nothing has happened yet">
            Class reminders, cancellations, new requests and payouts land here. Choose which of them reach your inbox
            below — this list keeps everything either way.
          </EmptyInvite>
        ) : (
          <div className="flex flex-col gap-3">
            {groups.map((group) => (
              <Panel key={group.key}>
                <div
                  className="flex min-h-10 items-center justify-between gap-3 border-b px-4 py-2 md:px-5"
                  style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
                >
                  <span className="ac-section">{group.label}</span>
                  {group.unread > 0 && (
                    <span
                      className="inline-flex min-h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-semibold"
                      style={{ background: "var(--tu-attention-soft)", color: "var(--ac-ink)" }}
                    >
                      <span aria-hidden className="size-1.5 rounded-full" style={{ background: "var(--tu-attention)" }} />
                      <span className="tu-fig">{group.unread}</span> unread
                    </span>
                  )}
                </div>
                <ul>
                  {group.items.map((item, index) => (
                    <li
                      key={item.id}
                      className={index > 0 ? "border-t" : ""}
                      style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                    >
                      {/* Unread is an orange dot (red when urgent) and a soft
                          tint; read rows go quiet. The "Mark read" button says
                          the same thing in words. */}
                      <div
                        className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3.5 md:px-5"
                        style={item.readAt ? undefined : { background: "var(--tu-attention-soft)" }}
                      >
                        <span className="flex min-w-0 flex-1 basis-[60%] gap-3">
                          <span
                            aria-hidden
                            className="mt-[7px] size-2 shrink-0 rounded-full"
                            style={{
                              background: item.readAt
                                ? "transparent"
                                : item.priority === "urgent"
                                  ? "var(--ac-danger)"
                                  : "var(--tu-attention)",
                            }}
                          />
                          <span className="min-w-0">
                            <span className="block font-semibold" style={{ color: "var(--ac-navy-900)" }}>
                              {item.href ? (
                                <Link
                                  href={item.href}
                                  onClick={() => markRead(item.id)}
                                  className="underline-offset-2 hover:underline"
                                >
                                  {item.title}
                                </Link>
                              ) : (
                                item.title
                              )}
                            </span>
                            {item.body && (
                              <span className="mt-0.5 block text-[14px]" style={{ color: "var(--ac-ink-2)" }}>
                                {item.body}
                              </span>
                            )}
                            <span className="mt-1 block text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                              {item.actorName ? <>From {item.actorName} · </> : null}
                              <Timestamp value={item.createdAt} className="tu-fig" />
                            </span>
                          </span>
                        </span>
                        {!item.readAt && (
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => markRead(item.id)}
                            {...tutorButton("ghost", "w-full sm:w-auto")}
                          >
                            Mark read
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </Panel>
            ))}
          </div>
        )}
      </Section>

      <Section label="What reaches you, and where">
        {error && <InlineError className="mb-3">{error}</InlineError>}
        {note && !error && (
          <p
            role="status"
            className="mb-3 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[14px]"
            style={{ background: "var(--tu-money-soft)", color: "var(--tu-money)" }}
          >
            {note}
          </p>
        )}

        <div className="flex flex-col gap-3">
          {byGroup.map(([group, groupEvents]) => (
            <Panel key={group}>
              <div
                className="flex min-h-10 items-center border-b px-4 py-2 md:px-5"
                style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
              >
                <span className="ac-section">{group}</span>
              </div>
              <ul>
                {groupEvents.map((event, index) => {
                  const chosen = saved[event.type];
                  return (
                    <li
                      key={event.type}
                      className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 md:px-5 ${index > 0 ? "border-t" : ""}`}
                      style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                    >
                      <span className="min-w-0 flex-1 basis-[55%]">
                        <span className="block font-semibold" style={{ color: "var(--ac-ink)" }}>
                          {event.label}
                        </span>
                        <span className="mt-0.5 block text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
                          {!event.wired
                            ? "Nothing raises this event yet, so choosing a channel will not produce a message."
                            : chosen === undefined
                              ? "Following the platform default."
                              : chosen.length === 0
                                ? "Off everywhere."
                                : `${chosen.map((c) => CHANNEL_LABELS[c]).join(", ")}.`}
                        </span>
                      </span>

                      <span className="flex flex-wrap items-center gap-1.5">
                        {CHANNELS.map((channel) => {
                          const on = (chosen ?? []).includes(channel);
                          return (
                            <button
                              key={channel}
                              type="button"
                              role="switch"
                              aria-checked={on}
                              aria-label={`${CHANNEL_LABELS[channel]} for ${event.label}`}
                              disabled={pending}
                              onClick={() => toggleChannel(event.type, channel)}
                              className="tu-btn min-h-11 rounded-[var(--ac-radius-sm)] border px-3 text-[13px] font-semibold disabled:opacity-55 md:min-h-9"
                              style={
                                on
                                  ? { borderColor: "var(--ac-navy-900)", background: "var(--ac-navy-900)", color: "var(--ac-ink-on-fill)" }
                                  : { borderColor: "var(--tu-line-input)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }
                              }
                            >
                              {CHANNEL_LABELS[channel]}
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

        <p className="mt-3 max-w-[72ch] text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
          Turning everything off for one event is a real setting we keep — it is not the same as never having chosen.
          Choosing the digest for any notification puts you on the Monday email: last week’s classes, earnings, new requests and what still needs you. It does not repeat each notification.
        </p>
      </Section>
    </div>
  );
}
