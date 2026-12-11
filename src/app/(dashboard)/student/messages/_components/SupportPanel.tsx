"use client";

/**
 * "Message IBGram" — the support thread, as a student sees it (§S4).
 *
 * Gap G6: `Conversation` is `@@unique([studentId, tutorId])` and has no third
 * seat, which is why support has been happening on WhatsApp, off the record.
 * This is that conversation as rows in `Thread`: one thread, a stated response
 * window, and a transcript that is still there next week.
 *
 * It is a TRANSCRIPT and not a second chat. No attachments to send, no poll,
 * no presence, no typing indicator — `src/components/threads/` owns all of
 * that for tutoring threads and is not duplicated here. What this needs is
 * that the student can read the reply and answer it, and the smallest thing
 * that does is a list of messages and a box.
 *
 * Every shape comes from `@/lib/student/support-loader` as `import type`: that
 * module imports `server-only`, and value-importing it from a `"use client"`
 * file would 500 every page in the route group.
 */

import { useState, useTransition } from "react";
import { AlertTriangle, Headset, Paperclip, Send } from "lucide-react";

import {
  EmptyInvite,
  InlineError,
  NotMigrated,
  Panel,
  Section,
  StatusDot,
  Timestamp,
  Toast,
  studentButton,
} from "@/components/student";
import type { StudentSupport, SupportMessage } from "@/lib/student/support-loader";

import { sendToSupport } from "../actions";

/** Mirrors the server's `min(5)`, so the button is not live for one character. */
const MIN_BODY = 5;

/**
 * The SLA state, as a short badge and a full sentence.
 *
 * Two strings and not one because `StatusDot` is `whitespace-nowrap` — it has
 * to be, or a dot and its word split across two lines — and a sentence inside
 * it cannot shrink. At 360px that is the whole page sliding sideways under a
 * thumb. The badge stays a couple of words; the sentence wraps in the panel.
 *
 * `band` is the inbox's own SLA band, so what the student is told and what
 * operations are chased for cannot drift apart. Late says so plainly rather
 * than repeating a promise that has already been missed.
 */
function waitLine(support: NonNullable<StudentSupport["support"]>, windowHours: number) {
  if (support.answered) {
    return {
      tone: "ok" as const,
      badge: "Answered",
      line: "The IBGram team has replied in this conversation.",
    };
  }

  const minutes = support.waitingMinutes ?? 0;
  const hours = Math.floor(minutes / 60);
  const waited = hours >= 1 ? `${hours} ${hours === 1 ? "hour" : "hours"}` : `${minutes} minutes`;

  if (support.band === "breached") {
    return {
      tone: "danger" as const,
      badge: "Late",
      line: `Waiting ${waited} for a first reply — longer than it should be, and we are sorry. It is still open and still on the record.`,
    };
  }
  if (support.band === "due") {
    return {
      tone: "warn" as const,
      badge: "Reply due",
      line: `Waiting ${waited} for a first reply, which is right at the ${windowHours}-hour mark.`,
    };
  }
  return {
    tone: "info" as const,
    badge: `Waiting ${waited}`,
    line: `Nobody has replied yet. Somebody answers within ${windowHours} hours.`,
  };
}

function MessageRow({ message }: { message: SupportMessage }) {
  if (message.system) {
    return (
      <li
        className="px-4 py-2.5 text-[length:var(--ac-text-sm)]"
        style={{ color: "var(--ac-ink-3)", background: "var(--ac-surface-2)" }}
      >
        {message.body}
      </li>
    );
  }

  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="min-w-0 truncate font-semibold" style={{ color: "var(--ac-ink)" }}>
          {message.mine ? "You" : "IBGram team"}
        </span>
        <span className="shrink-0 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          <Timestamp value={message.createdAt} />
        </span>
      </div>

      {message.withdrawn ? (
        <p className="mt-1 italic" style={{ color: "var(--ac-ink-3)" }}>
          This message was withdrawn.
        </p>
      ) : (
        message.body && (
          // `break-words` and not `truncate`: a message is read in full, and a
          // pasted order id must not push the panel sideways on a phone.
          <p className="mt-1 whitespace-pre-wrap break-words" style={{ color: "var(--ac-ink-2)" }}>
            {message.body}
          </p>
        )
      )}

      {message.attachmentUrl && (
        <a
          href={message.attachmentUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-flex min-h-11 min-w-0 items-center gap-2 font-semibold underline underline-offset-[3px]"
          style={{ color: "var(--ac-navy-500)" }}
        >
          <Paperclip aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 truncate">{message.attachmentName ?? "Attachment"}</span>
        </a>
      )}
    </li>
  );
}

export function SupportPanel({ data }: { data: StudentSupport }) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const support = data.support;
  const refusal = support?.refusal ?? null;
  const tooShort = draft.trim().length < MIN_BODY;

  const send = () => {
    setError(null);
    setNote(null);
    const body = draft.trim();
    start(async () => {
      const answer = await sendToSupport({ body });
      if (answer.ok) {
        setNote(answer.message);
        setDraft("");
      } else {
        setError(answer.error);
      }
    });
  };

  if (!data.migrated) {
    return (
      <Section label="IBGram support">
        <NotMigrated what="Messaging the IBGram team" />
      </Section>
    );
  }

  const wait = support ? waitLine(support, data.responseWindowHours) : null;

  /**
   * The box, shared by both states.
   *
   * There is deliberately no contact-detail check on this draft.
   * `screensContact()` is false for a support thread and that is not an
   * oversight: here the student is SUPPOSED to give operations a number to
   * call back on, and flagging the one case that is always fine is how a
   * safety queue fills with noise and the real flag gets dismissed with the
   * rest. The tutoring warning is on the Conversations tab, where it applies.
   */
  const composer = (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <label htmlFor="support-body" className="ac-section">
        {support ? "Add to this conversation" : "What do you need help with?"}
      </label>
      <textarea
        id="support-body"
        rows={4}
        value={draft}
        disabled={pending || refusal !== null}
        onChange={(event) => setDraft(event.target.value)}
        placeholder="A class, an invoice, a tutor, anything at all."
        className="min-w-0 rounded-[var(--ac-radius-sm)] border px-3 py-2.5"
        style={{
          borderColor: "var(--st-line-input)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink)",
        }}
      />

      {refusal ? (
        // The reason, never a silently greyed box. The string is the shared
        // contract's, so this page cannot drift from the rule that produced it.
        <p className="flex items-start gap-2" style={{ color: "var(--ac-warn)" }}>
          <AlertTriangle aria-hidden className="mt-1 size-4 shrink-0" />
          <span className="min-w-0">{refusal}</span>
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <button type="button" onClick={send} disabled={pending || tooShort} {...studentButton("primary")}>
            <Send aria-hidden className="size-4" />
            {pending ? "Sending…" : support ? "Send" : "Message the team"}
          </button>
          {/* The disabled button always has a reason beside it. A send that
              greys out with nothing next to it reads as broken. */}
          <p className="min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            {tooShort
              ? "A few more words, so somebody can act on it."
              : "Everything here is kept in writing, so you always have the record."}
          </p>
        </div>
      )}
    </div>
  );

  return (
    <Section
      label="IBGram support"
      action={wait ? <StatusDot tone={wait.tone} label={wait.badge} /> : null}
    >
      {error && <InlineError className="mb-3">{error}</InlineError>}

      {data.closedSupport && (
        <Panel className="mb-4 px-4 py-3.5">
          <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            Your last conversation was marked resolved
          </p>
          <p className="mt-1" style={{ color: "var(--ac-ink-2)" }}>
            {data.closedSupport.refusal} You cannot reopen it yourself — write below and the team
            picks it up in a new conversation. {data.closedSupport.subject ?? "The old thread"}{" "}
            stays on your record either way
            {data.closedSupport.lastMessageAt && (
              <>
                {" "}
                (last message <Timestamp value={data.closedSupport.lastMessageAt} />)
              </>
            )}
            .
          </p>
        </Panel>
      )}

      {support ? (
        <Panel>
          <div className="border-b px-4 py-2.5" style={{ borderColor: "var(--ac-line)" }}>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <p className="flex min-w-0 items-center gap-2 font-semibold" style={{ color: "var(--ac-ink)" }}>
                <Headset aria-hidden className="size-4 shrink-0" style={{ color: "var(--ac-azure-600)" }} />
                <span className="min-w-0 truncate">{support.subject ?? "IBGram support"}</span>
              </p>
              <p className="shrink-0 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                Opened <Timestamp value={support.openedAt} />
              </p>
            </div>
            {wait && (
              // The sentence the badge cannot hold, where it is free to wrap.
              // `--ac-warn` and `--ac-danger` are the text-safe pair; the words
              // carry the state on their own either way.
              <p
                className="mt-1 text-[length:var(--ac-text-sm)]"
                style={{
                  color:
                    wait.tone === "danger"
                      ? "var(--ac-danger)"
                      : wait.tone === "warn"
                        ? "var(--ac-warn)"
                        : "var(--ac-ink-2)",
                }}
              >
                {wait.line}
              </p>
            )}
          </div>

          {support.arrived > 0 && (
            <p
              className="border-b px-4 py-2 font-semibold"
              style={{
                borderColor: "var(--ac-line)",
                background: "var(--ac-azure-50)",
                color: "var(--ac-navy-700)",
              }}
            >
              {support.arrived === 1 ? "1 new reply" : `${support.arrived} new replies`} since you
              last looked.
            </p>
          )}

          <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
            {support.messages.map((message) => (
              <MessageRow key={message.id} message={message} />
            ))}
          </ul>

          <div className="border-t px-4 py-4" style={{ borderColor: "var(--ac-line)" }}>
            {composer}
          </div>
        </Panel>
      ) : (
        // The composer goes in `action` and not in the children: `EmptyInvite`
        // renders its children inside a `<p>`, and a `<div>` in a paragraph is
        // invalid HTML that React closes early — the box would render above
        // the text it belongs under, differently on the server and the client.
        <EmptyInvite title="Nothing open with the IBGram team" action={composer}>
          Fees, a tutor who is not the right fit, a class that went wrong, a refund — this reaches
          the people who can act on it, and somebody answers within {data.responseWindowHours}{" "}
          hours. Not WhatsApp: in writing, in one place, where you can find it again.
        </EmptyInvite>
      )}

      {note && <Toast message={note} tone="ok" onDone={() => setNote(null)} />}
    </Section>
  );
}
