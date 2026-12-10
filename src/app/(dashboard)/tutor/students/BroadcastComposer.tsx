"use client";

import { useMemo, useState, useTransition } from "react";
import { Megaphone, Send } from "lucide-react";

import { InlineError, Panel, Section, tutorButton } from "@/components/tutor";

import { sendStudentBroadcast } from "../_lib/t5-actions";
import { BROADCAST_MAX_BODY, BROADCAST_MIN_BODY, type BroadcastFilter } from "../_lib/t5-view";

/**
 * One message to a filtered set of the tutor's own students.
 *
 * Closed by default and opened by a `<details>`: a broadcast box permanently
 * open above the roster is an invitation to send one by accident, and
 * `<details>` gives the disclosure keyboard behaviour for free.
 *
 * The audience is sent as a FILTER, never as a list of ids — the server
 * re-derives who that means from the tutor's own roster. The count shown here
 * is only so the tutor knows what they are about to do.
 */
export function BroadcastComposer({
  subjects,
  activeCount,
  allCount,
  disabled,
}: {
  subjects: string[];
  activeCount: number;
  allCount: number;
  disabled: boolean;
}) {
  const [filter, setFilter] = useState<BroadcastFilter>("active");
  const [subjectName, setSubjectName] = useState(subjects[0] ?? "");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const audience = useMemo(() => {
    if (filter === "all") return allCount;
    if (filter === "active") return activeCount;
    return subjectName ? null : 0;
  }, [filter, subjectName, activeCount, allCount]);

  if (disabled) return null;

  const send = () => {
    setResult(null);
    start(async () => {
      const answer = await sendStudentBroadcast({ subject, body, filter, subjectName });
      setResult(answer.ok ? { ok: true, text: answer.message } : { ok: false, text: answer.error });
      if (answer.ok) {
        setSubject("");
        setBody("");
      }
    });
  };

  return (
    <Section label="Message your students">
      <Panel>
        <details className="group">
          <summary
            className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 py-2.5 font-semibold"
            style={{ color: "var(--ac-ink-2)" }}
          >
            <Megaphone className="size-4 shrink-0" />
            Write one message to several students
            <span className="ml-auto text-[length:var(--ac-text-xs)] font-normal" style={{ color: "var(--ac-ink-3)" }}>
              {activeCount} active
            </span>
          </summary>

          <div className="border-t px-4 py-4" style={{ borderColor: "var(--ac-line)" }}>
            <fieldset className="flex flex-wrap items-center gap-2" disabled={pending}>
              <legend className="ac-section mb-2">Who it goes to</legend>
              {(
                [
                  { key: "active" as const, label: `Active students (${activeCount})` },
                  { key: "all" as const, label: `Everyone I have taught (${allCount})` },
                  { key: "subject" as const, label: "One subject" },
                ] satisfies Array<{ key: BroadcastFilter; label: string }>
              ).map((option) => (
                <button
                  key={option.key}
                  type="button"
                  aria-pressed={filter === option.key}
                  onClick={() => setFilter(option.key)}
                  className="min-h-9 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold"
                  style={
                    filter === option.key
                      ? { borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
                      : { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }
                  }
                >
                  {option.label}
                </button>
              ))}

              {filter === "subject" && (
                <select
                  aria-label="Subject"
                  value={subjectName}
                  onChange={(event) => setSubjectName(event.target.value)}
                  className="min-h-9 rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
                  style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
                >
                  {subjects.length === 0 && <option value="">No subjects yet</option>}
                  {subjects.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              )}
            </fieldset>

            <label htmlFor="broadcast-subject" className="ac-section mt-4 block">
              Subject
            </label>
            <input
              id="broadcast-subject"
              value={subject}
              maxLength={120}
              disabled={pending}
              onChange={(event) => setSubject(event.target.value)}
              placeholder="Homework for this week"
              className="mt-1 min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-3"
              style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
            />

            <label htmlFor="broadcast-body" className="ac-section mt-4 block">
              Message
            </label>
            <textarea
              id="broadcast-body"
              value={body}
              rows={4}
              maxLength={BROADCAST_MAX_BODY}
              disabled={pending}
              onChange={(event) => setBody(event.target.value)}
              placeholder="Past paper 2 is attached in your class folder. Bring your working on Thursday."
              className="mt-1 w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
              style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
            />
            <p className="mt-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              {body.trim().length < BROADCAST_MIN_BODY
                ? `${BROADCAST_MIN_BODY - body.trim().length} more characters.`
                : "This lands in each student's messages, and emails whoever has email switched on."}
            </p>

            {result && !result.ok && <InlineError>{result.text}</InlineError>}
            {result?.ok && (
              <p role="status" className="mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ok)" }}>
                {result.text}
              </p>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button type="button" disabled={pending} onClick={send} {...tutorButton("primary")}>
                <Send className="size-4" />
                {pending ? "Sending…" : audience === null ? "Send" : `Send to ${audience}`}
              </button>
              <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                There is no undo. Email goes out through the platform&rsquo;s volume guard, which will refuse anything over
                its ceiling rather than send it quietly.
              </span>
            </div>
          </div>
        </details>
      </Panel>
    </Section>
  );
}
