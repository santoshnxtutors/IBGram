/**
 * Tutor dashboard — page chrome ("Navy Desk", designteacher.md §4).
 *
 * White paper panels on a cool desk-grey canvas: 12px corners, a hairline and
 * the faintest shadow. One h1 per page, sections titled in sentence case.
 * Presentational only — safe in a server or a client component.
 *
 * `tutorButton` and `tutorField` are also used by shared components (threads,
 * account settings) that render inside the student and parent shells, so every
 * --tu-* token they read carries a console fallback.
 */
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * The title block: one h1, one sentence, actions on the right. `children` is
 * the place for a page's sub-nav, under the title.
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
    <header className="min-w-0">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1">
          <h1 className="ac-title">{title}</h1>
          {lede && (
            <p className="mt-1 max-w-[64ch]" style={{ color: "var(--ac-ink-2)" }}>
              {lede}
            </p>
          )}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children && <div className="mt-5">{children}</div>}
    </header>
  );
}

/**
 * A titled run of content. The heading is the 16px section style; the body is
 * flush, so a Section inside a Panel never becomes a card in a card.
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
      <div className="mb-3 flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="tu-section">{label}</h2>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className={cn("min-w-0", bodyClassName)}>{children}</div>
    </section>
  );
}

/** A sheet of paper: white, 12px corners, a hairline and a 1px shadow. */
export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn("min-w-0 overflow-hidden rounded-[var(--ac-radius)] border", className)}
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", boxShadow: "var(--tu-shadow-1, none)" }}
    >
      {children}
    </div>
  );
}

/**
 * The desktop split: work on the left, status on the right. Below 1024px it is
 * one column with status *after* work — on a phone the tutor came for the next
 * class, not for their rating.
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
    <div className={cn("grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]", className)}>
      <div className="flex min-w-0 flex-col gap-6">{work}</div>
      <div className="flex min-w-0 flex-col gap-6">{status}</div>
    </div>
  );
}

/**
 * The one button style this surface uses, as props rather than a component —
 * spread it onto a `button`, an `a` or a `Link` and keep that element's own
 * typing. 44px tall on a phone, 40px from md. Primary is navy; there is no
 * orange button anywhere on this surface.
 */
export function tutorButton(tone: "primary" | "ghost" | "danger" = "ghost", className?: string) {
  return {
    className: cn(
      "tu-btn inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--ac-radius-sm)] border px-4 text-[14px] font-semibold md:min-h-10 disabled:cursor-not-allowed disabled:opacity-55",
      className,
    ),
    style:
      tone === "primary"
        ? { background: "var(--ac-navy-900)", borderColor: "var(--ac-navy-900)", color: "var(--ac-ink-on-fill)" }
        : tone === "danger"
          ? { background: "var(--ac-surface)", borderColor: "var(--ac-danger)", color: "var(--ac-danger)" }
          : { background: "var(--ac-surface)", borderColor: "var(--tu-line-input, var(--ac-line-strong))", color: "var(--ac-ink)" },
  };
}

/**
 * The one text-control style, in the same props shape as `tutorButton`:
 * spread it onto an `input`, a `select` or a `textarea`. 44px tall, with a
 * border dark enough to find (3.6:1, WCAG 1.4.11).
 *
 * No outline reset: inside the shell the focus rule in globals.css swaps the
 * outline for the house ring, and anywhere else the browser's outline is the
 * only ring there is.
 *
 * 16px below md, because iOS Safari zooms the whole page into any field set
 * smaller and leaves it zoomed.
 */
export function tutorField(className?: string) {
  return {
    className: cn("h-11 w-full rounded-[var(--ac-radius-sm)] border px-3 max-md:text-[16px]", className),
    style: { borderColor: "var(--tu-line-input, var(--ac-line-strong))", background: "var(--ac-surface)", color: "var(--ac-ink)" },
  };
}

/**
 * A labelled control. The label is a real `<label for>`, so `id` must be the
 * control's own id: that is what makes a click on the label focus the field
 * and what a screen reader reads as its name.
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
      {hint && (
        <span className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
          {hint}
        </span>
      )}
    </div>
  );
}
