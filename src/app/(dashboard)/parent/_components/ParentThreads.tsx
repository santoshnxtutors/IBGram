"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";

import { Field, InlineError, Panel, StatusDot, tutorButton, tutorField } from "@/components/tutor";

import { WhenLocal } from "../../student/tutors/_components/viewer-clock";
import { sendParentMessageAction } from "../_lib/actions";
import { PARENT_MESSAGE_MAX, type ParentLine, type Side, type Startable } from "../_lib/thread-rules";

/**
 * Parent-tutor threads, the same component on both sides: `/parent` for one
 * child, and the Parents tab of `/tutor/messages`.
 */
export function ParentThreads({
  side,
  lines,
  startable,
  now,
  empty,
}: {
  side: Side;
  lines: ParentLine[];
  startable: Startable[];
  now: number;
  empty: string;
}) {
  if (lines.length === 0 && startable.length === 0) {
    return (
      <Panel className="px-4 py-4">
        <p style={{ color: "var(--ac-ink-2)" }}>{empty}</p>
      </Panel>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {startable.length > 0 && (
        <Panel className="px-4 py-4">
          <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            Start a conversation
          </p>
          <Composer side={side} targets={startable} idBase="start" />
        </Panel>
      )}

      {lines.map((line) => (
        <Panel key={line.threadId} className="px-4 py-3">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
              {line.otherName}{" "}
              <span className="font-normal" style={{ color: "var(--ac-ink-3)" }}>
                · about {line.childName}
              </span>
            </p>
            {line.awaitingYou && !line.closedReason && <StatusDot tone="warn" label="Waiting for your reply" />}
          </div>
          <ul className="mt-2 flex min-w-0 flex-col gap-2">
            {line.messages.map((message) => (
              <li key={message.id} className="min-w-0 text-[length:var(--ac-text-sm)]">
                <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
                  {message.mine ? "You" : line.otherName}
                </span>{" "}
                <span style={{ color: "var(--ac-ink-3)" }}>
                  <WhenLocal at={message.at} now={now} />
                </span>
                <p className="min-w-0 whitespace-pre-wrap break-words" style={{ color: "var(--ac-ink-2)" }}>
                  {message.body}
                </p>
              </li>
            ))}
          </ul>
          {line.closedReason ? (
            <p className="mt-3 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              {line.closedReason}
            </p>
          ) : (
            <Composer
              side={side}
              targets={[{ otherId: line.otherId, otherName: line.otherName, childId: line.childId, childName: line.childName }]}
              idBase={line.threadId}
            />
          )}
        </Panel>
      ))}
    </div>
  );
}

function targetLabel(side: Side, target: Startable): string {
  return side === "tutor"
    ? `${target.otherName}, parent of ${target.childName}`
    : `${target.otherName}, ${target.childName}'s tutor`;
}

function Composer({ side, targets, idBase }: { side: Side; targets: Startable[]; idBase: string }) {
  const router = useRouter();
  const [chosen, setChosen] = useState(0);
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const target = targets[chosen] ?? targets[0];
  if (!target) return null;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    start(async () => {
      const answer = await sendParentMessageAction(form);
      if (!answer.ok) {
        setError(answer.error);
        return;
      }
      setBody("");
      router.refresh();
    });
  };

  return (
    <form onSubmit={submit} className="mt-3 flex min-w-0 flex-col gap-3">
      <input type="hidden" name="side" value={side} />
      <input type="hidden" name="with" value={target.otherId} />
      <input type="hidden" name="child" value={target.childId} />
      {targets.length > 1 && (
        <Field id={`${idBase}-to`} label="Write to">
          <select
            id={`${idBase}-to`}
            value={chosen}
            onChange={(event) => setChosen(Number(event.target.value))}
            {...tutorField()}
          >
            {targets.map((option, index) => (
              <option key={`${option.otherId}:${option.childId}`} value={index}>
                {targetLabel(side, option)}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field id={`${idBase}-body`} label={targets.length > 1 ? "Message" : `Message to ${target.otherName}`}>
        <textarea
          id={`${idBase}-body`}
          name="body"
          required
          rows={3}
          maxLength={PARENT_MESSAGE_MAX}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          {...tutorField("h-auto min-h-24 py-2")}
        />
      </Field>
      {error && <InlineError>{error}</InlineError>}
      <div>
        <button type="submit" disabled={pending || !body.trim()} {...tutorButton("primary")}>
          {pending ? "Sending…" : "Send"}
        </button>
      </div>
    </form>
  );
}
