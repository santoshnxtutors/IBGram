"use client";

import { useMemo, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { Bell, CheckCheck, LifeBuoy, MessageSquare, Users } from "lucide-react";

import { DashboardThreads } from "@/components/threads/DashboardThreads";
import { NotWhileViewing } from "@/components/dashboard/ViewingAs";
import { EmptyInvite, InlineError, Panel, Section, Spine, StatusDot, Timestamp, tutorButton } from "@/components/tutor";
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
      <div
        role="tablist"
        aria-label="Messages and notifications"
        className="inline-flex self-start overflow-hidden rounded-[var(--ac-radius-sm)] border"
        style={{ borderColor: "var(--ac-line-strong)" }}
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
            className="flex min-h-11 items-center gap-2 px-4 text-[length:var(--ac-text-sm)] font-semibold"
            style={
              tab === item.key
                ? { background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
                : { background: "var(--ac-surface)", color: "var(--ac-ink-2)" }
            }
          >
            <item.icon className="size-4" />
            {item.label}
            {item.badge > 0 && (
              <span
                className="ac-num rounded-full px-1.5 text-[length:var(--ac-text-xs)] font-bold"
                style={{ background: "var(--ac-orange-500)", color: "var(--ac-ink-on-fill)" }}
              >
                {item.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {tab === "threads" ? (
        <>
          <p
            className="flex items-start gap-2 rounded-[var(--ac-radius-sm)] border px-3 py-2.5 text-[length:var(--ac-text-sm)]"
            style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink-2)" }}
          >
            <LifeBuoy className="mt-0.5 size-4 shrink-0" style={{ color: "var(--ac-azure-600)" }} />
            <span>{supportWindow}</span>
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
    <div className="flex flex-col gap-7">
      <Section
        label={`Recent · ${rows.length}`}
        action={
          unread > 0 ? (
            <button type="button" disabled={pending} onClick={() => markRead()} {...tutorButton("ghost")}>
              <CheckCheck className="size-4" /> Mark all read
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
          <div className="flex flex-col gap-4">
            {groups.map((group) => (
              <Panel key={group.key}>
                <div
                  className="flex items-center justify-between gap-3 border-b px-4 py-2"
                  style={{ borderColor: "var(--ac-line)" }}
                >
                  <span className="ac-section">{group.label}</span>
                  {group.unread > 0 && <StatusDot tone="warn" label={`${group.unread} unread`} />}
                </div>
                <ul>
                  {group.items.map((item, index) => (
                    <li
                      key={item.id}
                      className={index > 0 ? "border-t" : ""}
                      style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                    >
                      <Spine state={item.readAt ? "idle" : item.priority === "urgent" ? "danger" : "attention"}>
                        <div className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3">
                          <span className="min-w-0 flex-1 basis-[60%]">
                            <span className="block font-semibold" style={{ color: "var(--ac-ink)" }}>
                              {item.href ? (
                                <Link href={item.href} onClick={() => markRead(item.id)}>
                                  {item.title}
                                </Link>
                              ) : (
                                item.title
                              )}
                            </span>
                            {item.body && (
                              <span className="mt-0.5 block text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
                                {item.body}
                              </span>
                            )}
                            <span className="mt-1 block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                              {item.actorName ? <>From {item.actorName} · </> : null}
                              <Timestamp value={item.createdAt} />
                            </span>
                          </span>
                          {!item.readAt && (
                            <button
                              type="button"
                              disabled={pending}
                              onClick={() => markRead(item.id)}
                              {...tutorButton("ghost")}
                            >
                              Mark read
                            </button>
                          )}
                        </div>
                      </Spine>
                    </li>
                  ))}
                </ul>
              </Panel>
            ))}
          </div>
        )}
      </Section>

      <Section label="What reaches you, and where">
        {error && <InlineError>{error}</InlineError>}
        {note && !error && (
          <p role="status" className="mb-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ok)" }}>
            {note}
          </p>
        )}

        <div className="flex flex-col gap-4">
          {byGroup.map(([group, groupEvents]) => (
            <Panel key={group}>
              <div className="border-b px-4 py-2" style={{ borderColor: "var(--ac-line)" }}>
                <span className="ac-section">{group}</span>
              </div>
              <ul>
                {groupEvents.map((event, index) => {
                  const chosen = saved[event.type];
                  return (
                    <li
                      key={event.type}
                      className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 ${index > 0 ? "border-t" : ""}`}
                      style={index > 0 ? { borderColor: "var(--ac-line)" } : undefined}
                    >
                      <span className="min-w-0 flex-1 basis-[55%]">
                        <span className="block font-medium" style={{ color: "var(--ac-ink)" }}>
                          {event.label}
                        </span>
                        <span className="block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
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
                              className="min-h-9 rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-xs)] font-semibold"
                              style={
                                on
                                  ? { borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
                                  : { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink-3)" }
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

        <p className="mt-3 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          Turning everything off for one event is a real setting we keep — it is not the same as never having chosen.
          Choosing the digest for any notification puts you on the Monday email: last week’s classes, earnings, new requests and what still needs you. It does not repeat each notification.
        </p>
      </Section>
    </div>
  );
}
