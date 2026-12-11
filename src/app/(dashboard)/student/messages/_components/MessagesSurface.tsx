"use client";

/**
 * Messages — the three things §5 puts on this destination, in one surface:
 * *"tutor threads · IBGram support · notifications"*.
 *
 * Three tabs and not three routes. "Did my tutor reply", "has the team got
 * back to me" and "why am I getting this email" are the same question asked
 * three ways, and a student on a phone should not have to guess which page
 * holds the answer.
 *
 * The chat half is `DashboardThreads` — the component the tutor dashboard and
 * the admin inbox already use, untouched. §2.1 says it is the one thing that
 * survives the redesign, so nothing here reimplements a bubble, a poll or an
 * upload.
 */

import { useRef, useState, type KeyboardEvent } from "react";
import { AlertTriangle, Bell, Headset, Info, MessageSquare } from "lucide-react";

import { Panel } from "@/components/student";
import { NotWhileViewing } from "@/components/dashboard/ViewingAs";
import { DashboardThreads } from "@/components/threads/DashboardThreads";
import type {
  StudentEvent,
  StudentNotificationSettings,
  StudentSupport,
} from "@/lib/student/support-loader";

import { EmailPreferences } from "./EmailPreferences";
import { SupportPanel } from "./SupportPanel";

type Tab = "tutors" | "support" | "emails";

const TABS: { key: Tab; label: string; icon: typeof MessageSquare }[] = [
  { key: "tutors", label: "Tutors", icon: MessageSquare },
  // Short enough to survive 360px in a three-up grid without truncating.
  { key: "support", label: "IBGram", icon: Headset },
  { key: "emails", label: "Emails", icon: Bell },
];

const KIND_WORDS = { phone: "a phone number", email: "an email address" } as const;

/**
 * The §S4 safety line, above the composer rather than inside it.
 *
 * `redactContact()` flags and never rewrites, and the reason is in that
 * function's own notes: a mangled message destroys the only evidence a safety
 * case would have, and false positives are certain — an order id and a physics
 * constant are both long digit runs. So the student is told the rule before
 * they type, and told plainly when their own threads have tripped it.
 *
 * The flag is computed server-side in the loader over the student's own
 * tutoring threads. It is not computed here and it is not computed over the
 * support thread, where giving operations a number to call back on is the one
 * case that is always fine.
 *
 * Ceiling worth naming: the warning is a standing line on this tab, not a
 * live check inside the chat's own composer. `src/components/threads/Composer`
 * has no seam for a draft notice and belongs to the shared chat, which this
 * phase must not rewrite. A `draftNotice` prop on `ThreadsShell` would turn
 * this into a per-keystroke warning without touching anything else.
 */
function ContactSafety({ flagged }: { flagged: StudentSupport["flagged"] }) {
  return (
    <div className="flex flex-col gap-3">
      {/* One slim line, not a panel: the rule, and what we do about it. */}
      <p
        className="flex items-start gap-2.5 rounded-[var(--ac-radius-sm)] px-3.5 py-2.5 text-[length:var(--ac-text-sm)]"
        style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
      >
        <Info aria-hidden className="mt-0.5 size-4 shrink-0" style={{ color: "var(--ac-navy-500)" }} />
        <span className="min-w-0">
          <strong className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            Keep your classes on IBGram.
          </strong>{" "}
          A phone number or email in a tutor chat is flagged for our safety team, never hidden or edited. A
          tutor asking to move to WhatsApp is worth telling us about.
        </span>
      </p>

      {flagged.length > 0 && (
        <Panel className="px-4 py-3.5">
          <p className="flex items-start gap-2 font-semibold" style={{ color: "var(--ac-warn)" }}>
            <AlertTriangle aria-hidden className="mt-1 size-4 shrink-0" />
            <span className="min-w-0">
              Contact details have been shared in{" "}
              {flagged.length === 1 ? "one conversation" : `${flagged.length} conversations`}
            </span>
          </p>
          <ul className="mt-1.5 flex flex-col gap-1">
            {flagged.map((thread) => (
              <li key={thread.id} className="min-w-0" style={{ color: "var(--ac-ink-2)" }}>
                <span className="font-semibold">{thread.withWhom}</span>
                {" — "}
                {thread.kinds.map((kind) => KIND_WORDS[kind]).join(" and ")}
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            Nothing has been removed and no action has been taken. This is here so you know what we
            can see.
          </p>
        </Panel>
      )}
    </div>
  );
}

export function MessagesSurface({
  support,
  settings,
  events,
}: {
  support: StudentSupport;
  settings: StudentNotificationSettings;
  events: StudentEvent[];
}) {
  const [tab, setTab] = useState<Tab>("tutors");
  const arrived = support.support?.arrived ?? 0;
  const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});

  /**
   * The ARIA tabs pattern: one tab in the Tab order (the selected one), and
   * the arrow keys, Home and End move between them, selecting as they go.
   */
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = TABS.findIndex((item) => item.key === tab);
    const next =
      event.key === "ArrowRight"
        ? (at + 1) % TABS.length
        : event.key === "ArrowLeft"
          ? (at - 1 + TABS.length) % TABS.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? TABS.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    const key = TABS[next].key;
    setTab(key);
    tabRefs.current[key]?.focus();
  };

  return (
    <div className="flex min-w-0 flex-col gap-5">
      {/* A segmented control: a sunk track, the chosen segment lifted out of it in white. */}
      <div
        role="tablist"
        aria-label="Messages, support and email settings"
        onKeyDown={onTabKey}
        className="grid w-full grid-cols-3 gap-1 rounded-[var(--ac-radius-sm)] p-1 sm:max-w-md"
        style={{ background: "var(--ac-surface-2)" }}
      >
        {TABS.map((item) => {
          const active = tab === item.key;
          const badge = item.key === "support" ? arrived : 0;
          return (
            <button
              key={item.key}
              ref={(node) => {
                tabRefs.current[item.key] = node;
              }}
              type="button"
              role="tab"
              id={`tab-${item.key}`}
              aria-selected={active}
              aria-controls={`panel-${item.key}`}
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(item.key)}
              // The lift is a class, not an inline style, so the focus ring can replace it.
              className={`flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-[10px] px-2 transition-[background-color,box-shadow,color] duration-150 ${
                active
                  ? "font-bold shadow-[0_1px_2px_rgba(15,35,80,0.08),0_2px_8px_-2px_rgba(15,35,80,0.14)]"
                  : "font-semibold hover:bg-[var(--ac-surface)]"
              }`}
              style={
                active
                  ? { background: "var(--ac-surface)", color: "var(--ac-navy-900)" }
                  : { color: "var(--ac-ink-2)" }
              }
            >
              <item.icon aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 truncate">{item.label}</span>
              {badge > 0 && (
                // Navy with white type (15.3:1). White on orange is 2.5:1 and never used.
                <span
                  className="ac-num grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1.5 text-[length:var(--ac-text-xs)] font-bold"
                  style={{ background: "var(--st-badge)", color: "var(--ac-ink-on-fill)" }}
                >
                  {badge}
                  <span className="sr-only"> new</span>
                </span>
              )}
            </button>
          );
        })}
      </div>

      {tab === "tutors" && (
        <div
          role="tabpanel"
          id="panel-tutors"
          aria-labelledby="tab-tutors"
          className="flex min-w-0 flex-col gap-4"
        >
          {/* Shown whether or not `Thread` is migrated: the advice is true
              either way, and only the flagged list below it needs the rows. */}
          <ContactSafety flagged={support.flagged} />
          <NotWhileViewing what="Chat conversations and contacts">
            <DashboardThreads />
          </NotWhileViewing>
        </div>
      )}

      {tab === "support" && (
        <div role="tabpanel" id="panel-support" aria-labelledby="tab-support" className="min-w-0">
          <SupportPanel data={support} />
        </div>
      )}

      {tab === "emails" && (
        <div role="tabpanel" id="panel-emails" aria-labelledby="tab-emails" className="min-w-0">
          <EmailPreferences settings={settings} events={events} />
        </div>
      )}
    </div>
  );
}
