"use client";

import { useMemo, useState, useTransition } from "react";
import { ChevronDown, Megaphone, Send } from "lucide-react";

import { InlineError, Panel, Section, tutorButton, tutorField } from "@/components/tutor";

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
            className="tu-row-link flex min-h-12 cursor-pointer select-none items-center gap-3 px-4 py-3 font-semibold md:px-5"
            style={{ color: "var(--ac-navy-900)" }}
          >
            <Megaphone aria-hidden className="size-4 shrink-0" style={{ color: "var(--ac-navy-700)" }} />
            <span className="min-w-0 flex-1">Write one message to several students</span>
            <span className="hidden shrink-0 text-[13px] font-normal sm:inline" style={{ color: "var(--ac-ink-3)" }}>
              <span className="tu-fig">{activeCount}</span> active
            </span>
            <ChevronDown
              aria-hidden
              className="size-4 shrink-0 transition-transform group-open:rotate-180"
              style={{ color: "var(--ac-ink-3)" }}
            />
          </summary>

          <div className="border-t px-4 py-4 md:px-5 md:py-5" style={{ borderColor: "var(--ac-line)" }}>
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
                  className="tu-btn min-h-11 rounded-[var(--ac-radius-sm)] border px-3.5 text-[14px] font-semibold disabled:opacity-55 md:min-h-10"
                  style={
                    filter === option.key
                      ? { borderColor: "var(--ac-navy-900)", background: "var(--ac-navy-900)", color: "var(--ac-ink-on-fill)" }
                      : { borderColor: "var(--tu-line-input)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }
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
                  {...tutorField("sm:w-auto")}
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
              {...tutorField("mt-1.5")}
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
              {...tutorField("mt-1.5 h-auto py-2.5")}
            />
            <p className="mt-1.5 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
              {body.trim().length < BROADCAST_MIN_BODY
                ? `${BROADCAST_MIN_BODY - body.trim().length} more characters.`
                : "This lands in each student's messages, and emails whoever has email switched on."}
            </p>

            {result && !result.ok && <InlineError className="mt-3">{result.text}</InlineError>}
            {result?.ok && (
              <p
                role="status"
                className="mt-3 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[14px]"
                style={{ background: "var(--tu-money-soft)", color: "var(--tu-money)" }}
              >
                {result.text}
              </p>
            )}

            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
              <button type="button" disabled={pending} onClick={send} {...tutorButton("primary", "w-full sm:w-auto")}>
                <Send aria-hidden className="size-4" />
                {pending ? "Sending…" : audience === null ? "Send" : `Send to ${audience}`}
              </button>
              <span className="min-w-0 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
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
