import Link from "next/link";

import { dashboardPathForUser } from "@/lib/auth/types";

/**
 * What somebody sees when they may not come in.
 *
 * The sentence is already decided in `src/lib/studio/join.ts` — written for a
 * parent on a phone, and uniform across the three refusals that must not
 * disclose whether the room exists. This component's only job is to render it
 * with a way forward, because a dead end with no link is how a worried parent
 * ends up emailing at 9pm.
 *
 * `too-early` is the one refusal that is not a problem, so it does not look
 * like one: no alarm colour, and it tells them the link still works.
 */

const TONE: Record<string, { bg: string; border: string; heading: string }> = {
  "too-early": { bg: "var(--ac-ok-50)", border: "var(--ac-green-600)", heading: "Not quite yet" },
  "room-ended": { bg: "var(--ac-surface)", border: "var(--ac-line)", heading: "This class has ended" },
  "too-late": { bg: "var(--ac-surface)", border: "var(--ac-line)", heading: "The classroom has closed" },
  "left-the-room": { bg: "var(--ac-surface)", border: "var(--ac-line)", heading: "You were removed from this class" },
  "no-provider": { bg: "var(--ac-warn-50)", border: "var(--ac-warn)", heading: "The classroom is unavailable" },
  "provider-error": { bg: "var(--ac-warn-50)", border: "var(--ac-warn)", heading: "The classroom could not open" },
};

const DEFAULT_TONE = {
  bg: "var(--ac-surface)",
  border: "var(--ac-line)",
  heading: "This class is not on your timetable",
};

export function Refused({
  reason,
  message,
  role,
}: {
  reason: string;
  message: string;
  /**
   * Whose dashboard the way forward leads to. A tutor refused for arriving
   * early was otherwise sent to the student timetable, which is not theirs.
   */
  role?: string | null;
}) {
  const tone = TONE[reason] ?? DEFAULT_TONE;
  const home = dashboardPathForUser({ accountType: role ?? null });

  return (
    <main className="mx-auto flex min-h-[60vh] max-w-xl flex-col justify-center px-4 py-10">
      <div
        className="rounded-[var(--ac-radius)] border p-6"
        style={{ background: tone.bg, borderColor: tone.border }}
      >
        <h1 className="text-xl font-semibold" style={{ color: "var(--ac-ink)" }}>
          {tone.heading}
        </h1>
        <p className="mt-2 text-[length:var(--ac-text-base)] leading-7" style={{ color: "var(--ac-ink-2)" }}>
          {message}
        </p>

        <div className="mt-5 flex flex-wrap gap-3">
          <Link
            href={`${home}/schedule/`}
            className="rounded-[var(--ac-radius-sm)] border px-4 py-2 text-[length:var(--ac-text-sm)] font-semibold"
            style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}
          >
            My timetable
          </Link>
          <Link
            href={`${home}/messages/`}
            className="rounded-[var(--ac-radius-sm)] px-4 py-2 text-[length:var(--ac-text-sm)] font-semibold"
            style={{ background: "var(--ac-navy-500)", color: "#fff" }}
          >
            Message us
          </Link>
        </div>

        {reason === "too-early" && (
          <p className="mt-4 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            Keep this page open — refresh it when the lesson is due and you will come straight in.
          </p>
        )}
      </div>
    </main>
  );
}
