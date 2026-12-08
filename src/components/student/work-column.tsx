/**
 * Student dashboard — the work column (studentplan.md §4.4).
 *
 * ```
 * ▌ Confirm your demo time with Arjun Rao          [Choose a slot]
 * ▌ 2 sessions left in your Maths package          [Renew]
 * ▌ Rate your class with Priya Menon (yesterday)   [Rate]
 * ```
 *
 * One vertical list, one action per row. This replaces revision 1's grid of
 * section cards, which fault F3 names as "the template answer" — it pushed the
 * one thing a student wants below the fold on a phone.
 *
 * ## Three rules, all of them load-bearing
 *
 * **At most five rows.** The cap is in this component and not in each caller,
 * because a list that is sometimes a to-do list and sometimes a backlog is
 * neither. S1 names the ordering spec; the cap is enforced here so no page can
 * forget it.
 *
 * **One action per row, and it is the resolving action.** Not "view" — a row
 * that sends you somewhere to find out what it wants has not reduced the
 * student's work, it has moved it.
 *
 * **Empty reads as success.** §4.4: *"Nothing needs you. Your next class is
 * tomorrow at 4:30."* Not an illustration of a shrugging robot, and not a
 * blank panel that reads as broken.
 */
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { Spine, type SpineState } from "./marks";

/** §4.4: "at most five items, one action each". */
export const WORK_CAP = 5;

export type WorkItem = {
  id: string;
  /** The sentence. Says what is needed, naming the person or the thing. */
  title: ReactNode;
  /** One short qualifier — a due date, an amount, a time. */
  detail?: ReactNode;
  /**
   * The single resolving control. A `button`, an `a` or a `Link` — the caller
   * owns it, because only the caller knows whether resolving means navigating
   * or submitting.
   */
  action?: ReactNode;
  /**
   * Defaults to `attention`, which is the whole point of this list: every row
   * here is something waiting on the student. `danger` is for overdue and
   * failed.
   */
  tone?: SpineState;
  /** An inline form opened by `action`, shown under the row so it resolves here. */
  panel?: ReactNode;
};

function Row({ item }: { item: WorkItem }) {
  return (
    <li>
      <Spine state={item.tone ?? "attention"} className="py-3.5 pr-1">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
          <div className="min-w-0 flex-1">
            <p className="min-w-0 font-semibold" style={{ color: "var(--ac-ink)" }}>
              {item.title}
            </p>
            {item.detail && (
              <p className="mt-0.5 min-w-0 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                {item.detail}
              </p>
            )}
          </div>
          {item.action && <div className="shrink-0">{item.action}</div>}
        </div>
        {item.panel && <div className="mt-3 min-w-0">{item.panel}</div>}
      </Spine>
    </li>
  );
}

export function WorkColumn({
  items,
  /**
   * The success sentence. A caller with a next class should pass the real one
   * — "Your next class is tomorrow at 4:30" beats "Nothing needs you" alone,
   * because it answers the question the student came with.
   */
  empty = "Nothing needs you right now.",
  cap = WORK_CAP,
  className,
}: {
  items: WorkItem[];
  empty?: ReactNode;
  cap?: number;
  className?: string;
}) {
  const shown = items.slice(0, Math.max(0, cap));
  const hidden = items.length - shown.length;

  if (shown.length === 0) {
    return (
      <div
        className={cn("rounded-[var(--ac-radius)] border px-4 py-5", className)}
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      >
        <div className="flex items-start gap-3">
          {/* A tick, not an empty box. The state IS good news. */}
          <span
            aria-hidden
            className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-[13px] font-bold"
            style={{ background: "var(--ac-ok-50)", color: "var(--ac-ok)" }}
          >
            ✓
          </span>
          <p className="min-w-0" style={{ color: "var(--ac-ink-2)" }}>
            {empty}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn("overflow-hidden rounded-[var(--ac-radius)] border px-4", className)}
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      <ul className="divide-y" style={{ borderColor: "var(--ac-line)" }}>
        {shown.map((item) => (
          <Row key={item.id} item={item} />
        ))}
      </ul>
      {hidden > 0 && (
        /**
         * Say what was cut. A list silently truncated to five reads as a
         * complete list of five, and the student never learns the other three
         * exist — which is how a missed payment becomes a missed term.
         */
        <p className="border-t py-3 text-[length:var(--ac-text-sm)]" style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink-3)" }}>
          {hidden} more {hidden === 1 ? "item needs" : "items need"} you. The most urgent are shown first.
        </p>
      )}
    </div>
  );
}
