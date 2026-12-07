/**
 * Tutor dashboard — page chrome.
 *
 * teacherplan.md §4: no gradient band, no card grid. Elevation is a 1px
 * hairline; a section is a label and a rule, not a box inside a box.
 * Presentational only — safe in a server or a client component.
 */
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * The title block. Replaces the gradient `PageHeader`: one 21px line, one
 * sentence, actions on the right, a hairline underneath.
 */
export function PageTitle({
  title,
  lede,
  actions,
  children,
}: {
  title: ReactNode;
  lede?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="border-b pb-4" style={{ borderColor: "var(--ac-line)" }}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1">
          <h1 className="ac-title">{title}</h1>
          {lede && (
            <p className="mt-1.5 max-w-[62ch]" style={{ color: "var(--ac-ink-2)" }}>
              {lede}
            </p>
          )}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children && <div className="mt-4">{children}</div>}
    </header>
  );
}

/**
 * A labelled run of content. The label is the §4.2 Section style; the body is
 * flush with the page, so nesting a Section inside a column never produces the
 * card-in-a-card the old `SectionCard` grid did.
 */
export function Section({
  label,
  action,
  children,
  className,
  bodyClassName,
}: {
  label: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("min-w-0", className)}>
      <div className="mb-2.5 flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="ac-section">{label}</h2>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className={cn("min-w-0", bodyClassName)}>{children}</div>
    </section>
  );
}

/**
 * A hairline-boxed surface, for the places that genuinely need an edge — a
 * table, a list of rows. One border, never a shadow.
 */
export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn("min-w-0 overflow-hidden rounded-[var(--ac-radius)] border", className)}
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      {children}
    </div>
  );
}

/**
 * The §4.6 desktop split: work on the left, status on the right. Below 1024px
 * it is one column with status *after* work — on a phone the tutor came for
 * the next class, not for their rating.
 */
export function SplitColumns({
  work,
  status,
  className,
}: {
  work: ReactNode;
  status: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_320px]", className)}>
      <div className="flex min-w-0 flex-col gap-8">{work}</div>
      <div className="flex min-w-0 flex-col gap-8">{status}</div>
    </div>
  );
}

/**
 * The one button style this surface uses, as props rather than a component —
 * spread it onto a `button`, an `a` or a `Link` and keep that element's own
 * typing. 36px tall, which the row's padding lifts to a 44px tap target.
 */
export function tutorButton(tone: "primary" | "ghost" = "ghost", className?: string) {
  return {
    className: cn(
      "inline-flex min-h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold transition-colors",
      className,
    ),
    style:
      tone === "primary"
        ? { background: "var(--ac-navy-500)", borderColor: "var(--ac-navy-500)", color: "var(--ac-ink-on-fill)" }
        : { background: "var(--ac-surface)", borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" },
  };
}

/**
 * The one text-control style, in the same props shape as `tutorButton`:
 * spread it onto an `input`, a `select` or a `textarea`. 44px tall, because a
 * field has no row padding to lift it to a tap target.
 *
 * No outline reset: inside the shell the focus rule in globals.css swaps the
 * outline for the house ring, and anywhere else the browser's outline is the
 * only ring there is.
 *
 * 16px below md, because iOS Safari zooms the whole page into any field set
 * smaller and leaves it zoomed; from md up the field inherits the shell's
 * 14px. (The bare var() size class the older copies carry sets nothing: under
 * Tailwind v4 it compiles to a colour.)
 */
export function tutorField(className?: string) {
  return {
    className: cn("h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 max-md:text-[16px]", className),
    style: { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" },
  };
}

/**
 * A labelled control. The label is a real `<label for>` in the Section style,
 * so `id` must be the control's own id: that is what makes a click on the
 * label focus the field and what a screen reader reads as its name.
 */
export function Field({
  id,
  label,
  hint,
  className,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={id} className="ac-section">
        {label}
      </label>
      {children}
      {hint && <span style={{ color: "var(--ac-ink-3)" }}>{hint}</span>}
    </div>
  );
}
