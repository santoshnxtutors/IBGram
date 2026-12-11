"use client";

/**
 * Duty, and the demo requests waiting on an answer.
 *
 * The two things on this screen that nobody else owns: every other T2 surface
 * is a list, and this one is the controls.
 *
 * Only this file is `"use client"` — the page around it stays a server
 * component. It value-imports `../_lib/t2-actions` (a `"use server"` module,
 * which is an RPC boundary and is fine) and nothing else from the server side.
 * It must never value-import `../_lib/t2-data`: that file is `server-only` and
 * a value import of it takes down every page in the (dashboard) group.
 */

import { useState, useTransition } from "react";

import { Panel, Section, Timestamp, tutorButton, tutorField } from "@/components/tutor";
import type { T2Result } from "../_lib/t2-rules";
import { answerDemoAction, scheduleDemoAskAction, setDutyAction } from "../_lib/t2-actions";

/**
 * A demo as this screen needs it.
 *
 * `askedAgo` is a string, formatted on the server. Working it out here would
 * read the clock during render — impure, and it differs between the server
 * pass and hydration, which paints the wrong number for a frame.
 */
export type DemoCard = {
  id: string;
  subject: string;
  scheduledAt: string;
  studentName: string;
  notes: string | null;
  askedAgo: string;
  /** True when the requested time is already behind us. */
  stale: boolean;
};

function Result({ result }: { result: T2Result | null }) {
  if (!result) return null;
  const bad = !result.ok;
  return (
    <p
      role={bad ? "alert" : "status"}
      className="mt-3 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[14px]"
      style={{
        background: bad ? "var(--ac-danger-50)" : "var(--tu-money-soft)",
        color: bad ? "var(--ac-danger)" : "var(--tu-money)",
      }}
    >
      {bad ? result.error : result.message}
    </p>
  );
}

/**
 * The row's marker: orange while a family is waiting on an answer, red once
 * the time they asked for has gone. The tint behind a waiting row is the same
 * signal at a glance; the words in the row say it for anyone who cannot see
 * colour.
 */
function WaitingDot({ stale }: { stale: boolean }) {
  return (
    <span
      aria-hidden
      className="mt-[7px] size-2 shrink-0 rounded-full"
      style={{ background: stale ? "var(--ac-danger)" : "var(--tu-attention)" }}
    />
  );
}

const rowStyle = (stale: boolean) => ({
  borderColor: "var(--ac-line)",
  background: stale ? "var(--ac-surface)" : "var(--tu-attention-soft)",
});

/* ────────────────────────────────────────────────────────────────────────── */

/**
 * "I'm taking new students" / "I'm full".
 *
 * One button, and a sentence saying exactly what it does and does not touch —
 * because the thing a tutor is actually afraid of here is disappearing from
 * search for a fortnight, and that is a different switch on a different page.
 */
export function DutyStrip({ duty }: { duty: boolean | null }) {
  const [result, setResult] = useState<T2Result | null>(null);
  const [pending, start] = useTransition();

  if (duty === null) {
    return (
      <Panel className="px-4 py-4 md:px-5">
        <p className="text-[16px] font-semibold" style={{ color: "var(--ac-navy-900)" }}>
          Taking new students
        </p>
        <p className="mt-1 max-w-[64ch]" style={{ color: "var(--ac-ink-2)" }}>
          The switch that stops new requests reaching you is not switched on here yet — the database migration for it
          has not run. Until then every matching request still comes to you.
        </p>
      </Panel>
    );
  }

  const next = !duty;

  return (
    <Panel className="px-4 py-4 md:px-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-[16px] font-semibold" style={{ color: "var(--ac-navy-900)" }}>
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ background: duty ? "var(--tu-money-fill)" : "var(--tu-attention)" }}
            />
            {duty ? "Taking new students" : "Full — no new requests"}
          </p>
          <p className="mt-1 max-w-[64ch]" style={{ color: "var(--ac-ink-2)" }}>
            {duty
              ? "Matching requests reach you. Mark yourself full when your timetable is — your current students, your public profile and your search ranking are all unaffected."
              : "New requests are going to other tutors. Your profile is still live and your current students are unaffected."}
          </p>
        </div>
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            const form = new FormData();
            form.set("accepting", String(next));
            start(async () => setResult(await setDutyAction(form)));
          }}
          {...tutorButton(next ? "primary" : "ghost", "w-full shrink-0 sm:w-auto")}
        >
          {pending ? "Saving…" : next ? "Start taking students" : "Mark me full"}
        </button>
      </div>
      <Result result={result} />
    </Panel>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */

/** A `<details>` toggle dressed as a ghost button: full width on a phone. */
const disclosure = () => tutorButton("ghost", "w-full cursor-pointer select-none sm:w-auto");

/**
 * One demo, one row, three answers.
 *
 * Accept is one tap. Decline and "another time" open a native `<details>` —
 * keyboard reachable and screen-reader correct without a line of state, and
 * without the focus management a dialog would need. The reason box is only on
 * screen for the row being declined, so a list of six is still a list.
 */
function DemoRow({ demo }: { demo: DemoCard }) {
  const [result, setResult] = useState<T2Result | null>(null);
  const [reason, setReason] = useState("");
  const [at, setAt] = useState("");
  const [pending, start] = useTransition();

  const run = (entries: Record<string, string>) => {
    const form = new FormData();
    form.set("bookingId", demo.id);
    for (const [key, value] of Object.entries(entries)) form.set(key, value);
    start(async () => setResult(await answerDemoAction(form)));
  };

  return (
    <li className="border-b px-4 py-4 last:border-b-0 md:px-5" style={rowStyle(demo.stale)}>
      <div className="flex min-w-0 gap-3">
        <WaitingDot stale={demo.stale} />
        <div className="min-w-0 flex-1">
          {/* The {" "}s are for the row's TEXT: a flex gap spaces the words on
              screen only, so without them the row reads "Chemistry SLwith Aarav"
              to anything that reads text. Whitespace between flex items is not
              rendered, so the layout is unchanged. */}
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <p className="min-w-0 text-[16px] font-semibold" style={{ color: "var(--ac-navy-900)" }}>
              {demo.subject}
            </p>{" "}
            <span className="min-w-0" style={{ color: "var(--ac-ink-2)" }}>
              with {demo.studentName}
            </span>
          </div>

          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            <Timestamp value={demo.scheduledAt} className="tu-fig font-semibold" />{" "}
            <span>
              · asked <span className="tu-fig">{demo.askedAgo}</span>
            </span>
          </p>

          {demo.stale && (
            <p className="mt-2 text-[14px] font-medium" style={{ color: "var(--ac-danger)" }}>
              The time they asked for has passed. Offer another one rather than accepting.
            </p>
          )}

          {demo.notes && (
            <p className="mt-2 max-w-[64ch]" style={{ color: "var(--ac-ink-2)" }}>
              “{demo.notes}”
            </p>
          )}

          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start">
            <button
              type="button"
              disabled={pending}
              onClick={() => run({ choice: "accept" })}
              {...tutorButton("primary", "w-full sm:w-auto")}
            >
              Accept
            </button>

            <details className="min-w-0">
              <summary {...disclosure()}>Another time</summary>
              <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
                <label className="sr-only" htmlFor={`at-${demo.id}`}>
                  New time for {demo.subject}
                </label>
                <input
                  id={`at-${demo.id}`}
                  type="datetime-local"
                  value={at}
                  onChange={(event) => setAt(event.target.value)}
                  {...tutorField("tu-fig sm:w-[15rem]")}
                />
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => run({ choice: "propose", at })}
                  {...tutorButton("ghost", "w-full sm:w-auto")}
                >
                  Offer it
                </button>
              </div>
            </details>

            <details className="min-w-0 sm:flex-1">
              <summary {...disclosure()}>Decline</summary>
              <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
                <label className="sr-only" htmlFor={`why-${demo.id}`}>
                  Why you are declining {demo.subject}
                </label>
                <input
                  id={`why-${demo.id}`}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="Clashes with another class"
                  {...tutorField("sm:max-w-[20rem]")}
                />
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => run({ choice: "decline", reason })}
                  {...tutorButton("danger", "w-full sm:w-auto")}
                >
                  Decline
                </button>
              </div>
            </details>
          </div>

          <Result result={result} />
        </div>
      </div>
    </li>
  );
}

export function DemoQueue({ demos }: { demos: DemoCard[] }) {
  return (
    <Section label={`Demo requests · ${demos.length}`}>
      <Panel>
        <ul>
          {demos.map((demo) => (
            <DemoRow key={demo.id} demo={demo} />
          ))}
        </ul>
      </Panel>
    </Section>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */

/**
 * A `DemoRequest` with no booking: a family who asked and was never answered.
 *
 * `preferredAt` is what they asked for — it is NOT scheduled, and the copy
 * says so, because a row that reads like a class in the diary is a class the
 * tutor will not turn up to.
 */
export type DemoAsk = {
  id: string;
  subject: string;
  preferredAt: string;
  studentName: string;
  notes: string | null;
  askedAgo: string;
  /** True when the time they asked for is already behind us. */
  stale: boolean;
};

/**
 * One tap when the time they asked for is still ahead; a time to offer when it
 * is not.
 *
 * The action does NOT invent a time in the first case — it uses the family's
 * own `preferredAt`, read on the server from the row, so nothing here has to
 * be trusted.
 */
function DemoAskRow({ ask }: { ask: DemoAsk }) {
  const [result, setResult] = useState<T2Result | null>(null);
  const [at, setAt] = useState("");
  const [pending, start] = useTransition();

  const run = (when: string) => {
    const form = new FormData();
    form.set("requestId", ask.id);
    if (when) form.set("at", when);
    start(async () => setResult(await scheduleDemoAskAction(form)));
  };

  return (
    <li className="border-b px-4 py-4 last:border-b-0 md:px-5" style={rowStyle(ask.stale)}>
      <div className="flex min-w-0 gap-3">
        <WaitingDot stale={ask.stale} />
        <div className="min-w-0 flex-1">
          {/* Real spaces between the flex items, as in DemoRow. */}
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <p className="min-w-0 text-[16px] font-semibold" style={{ color: "var(--ac-navy-900)" }}>
              {ask.subject}
            </p>{" "}
            <span className="min-w-0" style={{ color: "var(--ac-ink-2)" }}>
              with {ask.studentName}
            </span>
          </div>

          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
            <span>They asked for</span> <Timestamp value={ask.preferredAt} className="tu-fig font-semibold" />{" "}
            <span>
              · <span className="tu-fig">{ask.askedAgo}</span>
            </span>
          </p>

          <p className="mt-2 max-w-[64ch]" style={{ color: ask.stale ? "var(--ac-danger)" : "var(--ac-ink-2)" }}>
            {ask.stale
              ? "This never reached your queue, and the time they asked for has passed. Offer them another one."
              : "This never reached your queue — it came in before your login was linked. Put it on and you can accept it."}
          </p>

          {ask.notes && (
            <p className="mt-2 max-w-[64ch]" style={{ color: "var(--ac-ink-2)" }}>
              “{ask.notes}”
            </p>
          )}

          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            {ask.stale ? (
              <>
                <label className="sr-only" htmlFor={`ask-at-${ask.id}`}>
                  New time for {ask.subject} with {ask.studentName}
                </label>
                <input
                  id={`ask-at-${ask.id}`}
                  type="datetime-local"
                  value={at}
                  onChange={(event) => setAt(event.target.value)}
                  {...tutorField("tu-fig sm:w-[15rem]")}
                />
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => run(at)}
                  {...tutorButton("primary", "w-full sm:w-auto")}
                >
                  {pending ? "Saving…" : "Offer this time"}
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={pending}
                onClick={() => run("")}
                {...tutorButton("primary", "w-full sm:w-auto")}
              >
                {pending ? "Saving…" : "Put it on my queue"}
              </button>
            )}
          </div>

          <Result result={result} />
        </div>
      </div>
    </li>
  );
}

/**
 * Above the booking queue, not below it: these are the OLDEST families
 * waiting, and they have been waiting precisely because nothing showed them.
 */
export function DemoAsks({ asks }: { asks: DemoAsk[] }) {
  return (
    <Section label={`Asked for you, never scheduled · ${asks.length}`}>
      <Panel>
        <ul>
          {asks.map((ask) => (
            <DemoAskRow key={ask.id} ask={ask} />
          ))}
        </ul>
      </Panel>
    </Section>
  );
}
