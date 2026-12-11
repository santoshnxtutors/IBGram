/**
 * Student dashboard — page chrome and the button (docs/designstudent.md §6–§7).
 *
 * These used to be the tutor surface's `PageTitle`, `Section` and `Panel`,
 * re-exported, which is half of why the student dashboard looked like the ops
 * console. The student surface now owns them: a title in the display face with
 * no hairline under it, sentence-case section headings instead of 11px
 * capitals, and cards that lift off the page instead of hairline boxes.
 *
 * Same props as before, so every page that imports them keeps working.
 * Presentational only — safe in a server or a client component.
 */
import type { CSSProperties, ReactNode } from "react";

export { SplitColumns } from "@/components/tutor";

import { cn } from "@/lib/utils";

/**
 * The page header: an optional eyebrow, the h1 in the display face, one line
 * of lede, and the page's actions on the right (wrapping under it on a phone).
 */
export function PageTitle({
  title,
  lede,
  eyebrow,
  actions,
  children,
}: {
  title: ReactNode;
  lede?: ReactNode;
  /** A short category above the title, e.g. today's date on Home. */
  eyebrow?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="min-w-0">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0 flex-1 basis-[18rem]">
          {eyebrow && <p className="st-eyebrow mb-1.5">{eyebrow}</p>}
          <h1 className="ac-title">{title}</h1>
          {lede && (
            <p className="mt-2 max-w-[60ch]" style={{ color: "var(--ac-ink-2)" }}>
              {lede}
            </p>
          )}
        </div>
        {actions && <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children && <div className="mt-4 min-w-0">{children}</div>}
    </header>
  );
}

/**
 * A titled block of the page. The heading is a real `h2` in sentence case; an
 * `id` makes it a target for a page's jump bar.
 */
export function Section({
  label,
  action,
  children,
  className,
  bodyClassName,
  id,
  count,
}: {
  label: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  id?: string;
  /** A small figure beside the heading — "Needs you (3)". */
  count?: number;
}) {
  return (
    <section id={id} className={cn("min-w-0 scroll-mt-28", className)}>
      <div className="mb-3 flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="st-h2 flex min-w-0 items-center gap-2">
          <span className="min-w-0">{label}</span>
          {typeof count === "number" && count > 0 && (
            <span
              className="ac-num inline-grid h-6 min-w-6 place-items-center rounded-full px-2 text-[length:var(--ac-text-xs)] font-bold"
              style={{ background: "var(--ac-surface-2)", color: "var(--ac-navy-700)" }}
            >
              {count}
            </span>
          )}
        </h2>
        {action && <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2">{action}</div>}
      </div>
      <div className={cn("min-w-0", bodyClassName)}>{children}</div>
    </section>
  );
}

/** A card: white, 16px corners, a soft lift. */
export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("st-card min-w-0 overflow-hidden", className)}>{children}</div>;
}

/**
 * The one button style, as props to spread onto a `button`, an `a` or a
 * `Link`, so the element keeps its own typing.
 *
 * - `go`      orange fill, navy label — the ONE time-critical action on a
 *             screen (Join class, Pay now). Navy on orange is 7.2:1; white
 *             on orange is 2.5:1 and is never used.
 * - `primary` navy fill — the ordinary main action (Save, Send, Book).
 * - `ghost`   white with an edge — secondary actions.
 * - `quiet`   a text link in a row of actions.
 * - `onDark`  a secondary action sitting on the navy hero.
 *
 * 44px tall at least: this is used on a phone, often by a parent.
 */
export function studentButton(
  tone: "go" | "primary" | "ghost" | "quiet" | "onDark" = "ghost",
  className?: string,
) {
  const base =
    "inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-[var(--ac-radius-sm)] px-4 font-semibold transition-[background-color,border-color,box-shadow,color] duration-150 disabled:cursor-not-allowed disabled:opacity-55";

  const tones = {
    go: "border border-[var(--st-go)] bg-[var(--st-go)] text-[var(--st-go-ink)] shadow-[0_1px_2px_rgba(15,35,80,0.12)] hover:bg-[var(--st-go-hover)] hover:border-[var(--st-go-hover)]",
    primary:
      "border border-[var(--ac-navy-500)] bg-[var(--ac-navy-500)] text-[var(--ac-ink-on-fill)] shadow-[0_1px_2px_rgba(15,35,80,0.12)] hover:bg-[var(--ac-navy-700)] hover:border-[var(--ac-navy-700)]",
    ghost:
      "border border-[var(--ac-line-strong)] bg-[var(--ac-surface)] text-[var(--ac-ink)] hover:border-[var(--ac-navy-500)] hover:bg-[var(--ac-surface-2)]",
    quiet: "px-0 text-[var(--ac-navy-500)] underline decoration-[1.5px] underline-offset-[4px] hover:text-[var(--ac-navy-700)]",
    onDark:
      "border border-[var(--st-hero-line)] bg-transparent text-[var(--st-hero-ink)] hover:bg-[rgba(255,255,255,0.08)]",
  } as const;

  // `style` stays in the shape (always empty now — the colours are classes, so
  // hover works) because some callers read `.style` off the result.
  const style: CSSProperties | undefined = undefined;
  return { className: cn(base, tones[tone], className), style };
}

/**
 * *"Viewing as parent of Aarav"* across the top, with a child switcher when
 * there is more than one. Renders nothing when the viewer is the student.
 *
 * Deliberately not dismissible: whose data you are looking at is not a
 * notification, and the failure it prevents is a parent reading one child's
 * attendance as another's.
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
      className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[var(--ac-radius)] border px-4 py-3"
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
