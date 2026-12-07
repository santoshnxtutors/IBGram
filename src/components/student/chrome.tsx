/**
 * Student dashboard — page chrome and the button.
 *
 * `PageTitle`, `Section` and `Panel` are the same objects the tutor surface
 * uses, and studentplan.md §6 lists them in the student set without asking for
 * a second implementation. What differs between the two surfaces is TYPE SIZE
 * and nothing else — 15px body here against 14px there — and that is a token
 * question answered once by `.student-ui` in `globals.css`, not by duplicating
 * a header component.
 *
 * So this file re-exports, and owns only the two things that are genuinely
 * student-shaped: the button (48px, because a thumb on a phone is not a mouse
 * on a laptop) and the parent band.
 */
import type { ReactNode } from "react";

export { PageTitle, Section, Panel, SplitColumns } from "@/components/tutor";

import { cn } from "@/lib/utils";

/**
 * The one button style this surface uses, as props to spread rather than a
 * component — put them on a `button`, an `a` or a `Link` and keep that
 * element's own typing and its own `href` checking.
 *
 * 44px tall, not the tutor surface's 36px. §4.6 calls mobile the primary
 * surface for a student: this is used twice a week, on a phone, often by a
 * parent in their forties, and a 36px target with a 15px label is a miss.
 *
 * `primary` is navy. There is exactly one primary action on any student
 * screen — §4.3 is explicit that the join button must be "unmissable", and a
 * screen with four navy buttons has no unmissable button.
 */
export function studentButton(
  tone: "primary" | "ghost" | "quiet" = "ghost",
  className?: string,
) {
  const base =
    "inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-[var(--ac-radius-sm)] px-4 font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-55";

  if (tone === "quiet") {
    // A text link in a row of actions — "Reschedule · Can't make it" in §4.3.
    // No border and no fill, so it cannot compete with the primary action
    // beside it, but still 44px tall and still focusable.
    return {
      className: cn(base, "px-0 underline underline-offset-[3px]", className),
      style: { color: "var(--ac-navy-500)", background: "transparent", border: "none" },
    };
  }

  return {
    className: cn(base, "border", className),
    style:
      tone === "primary"
        ? {
            background: "var(--ac-navy-500)",
            borderColor: "var(--ac-navy-500)",
            color: "var(--ac-ink-on-fill)",
          }
        : {
            background: "var(--ac-surface)",
            borderColor: "var(--ac-line-strong)",
            color: "var(--ac-ink)",
          },
  };
}

/**
 * The §4.6 parent band — *"Viewing as parent of Aarav"* across the top, in
 * `--azure-50`, with a child switcher when there is more than one.
 *
 * It renders nothing at all when the viewer is the student. The reason this
 * exists in S0 rather than S6, where parent scoping is actually built, is
 * that a band inserted above the content later changes the vertical rhythm of
 * all six pages — so the slot is cut now and filled then.
 *
 * Deliberately not a dismissible notice. Whose data you are looking at is not
 * a notification; it stays on screen for as long as it is true, because the
 * failure it prevents is a parent reading one child's attendance as another's.
 */
export function ParentBand({
  childName,
  switcher,
}: {
  childName?: string | null;
  switcher?: ReactNode;
}) {
  if (!childName) return null;

  return (
    <div
      className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[var(--ac-radius)] border px-4 py-2.5"
      style={{
        borderColor: "var(--ac-azure-500)",
        background: "var(--ac-azure-50)",
        color: "var(--ac-navy-700)",
      }}
    >
      <p className="min-w-0 font-semibold">
        Viewing as parent of <span className="font-bold">{childName}</span>
      </p>
      {switcher && <div className="shrink-0">{switcher}</div>}
    </div>
  );
}
