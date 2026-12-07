"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

import type { InspectorField, InspectorRecord } from "../_lib/inspector";
import { maskField } from "../_lib/masking";
import { RevealField } from "./RevealField";
import { buildHref, type QueryInput } from "./ledger-state";
import { lockBodyScroll } from "./scroll-lock";

/**
 * The record inspector: a right-hand panel opened by `?inspect=<id>`.
 *
 * The panel's open state is the URL and nothing else — there is no `open`
 * prop and no `useState`. That is what makes an inspected record a link you
 * can paste into a thread: the person who opens it lands on the same panel,
 * and Back closes it because closing *is* a navigation. Keeping a copy of
 * "open" in component state is how those two drift apart.
 *
 * Escape and the backdrop both close by following the same close link the
 * header button renders, so there is exactly one definition of where closing
 * goes, and it is a real href rather than a router call this component would
 * have to own.
 *
 * Portalled to <body> with `.ac-overlay`, because the design tokens live on
 * `:root` and a portalled subtree sits outside `.admin-ui` — the mistake that
 * once rendered the command palette fully transparent.
 */

/** The query parameter that opens the panel. */
export const INSPECT_PARAM = "inspect";

const NO_OP_SUBSCRIBE = () => () => {};

/**
 * False while server-rendering, true on the client — without a state update in
 * an effect. Same shape as ReasonDialog's copy, which is not exported.
 */
function useIsClient(): boolean {
  return useSyncExternalStore(
    NO_OP_SUBSCRIBE,
    () => true,
    () => false,
  );
}

/** Mirrors ledger-state's private reader; it is not exported from there. */
function readParam(query: QueryInput, key: string): string | undefined {
  if (query instanceof URLSearchParams) return query.get(key) ?? undefined;
  const value = query[key];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Masked, again.
 *
 * The loader already masks, and this is deliberately a second pass: a panel
 * that renders whatever string it is handed will leak the day a new surface
 * forgets. Skipped when the value is empty, the em-dash placeholder, or
 * already carries mask bullets — `maskEmail("—")` would otherwise turn a
 * "nothing on file" dash into a lone bullet.
 */
export function displayValue(field: InspectorField): string {
  const value = field.value ?? "";
  if (!field.pii || !value || value === "—" || value.includes("•")) return value;
  return maskField(field.pii, value);
}

export type InspectorProps = {
  /**
   * The loaded record, or null when the id in the URL could not be read —
   * deleted, never existed, or outside this viewer's capabilities. The panel
   * still opens, so the person sees why nothing is there.
   */
  record: InspectorRecord | null;
  /** Path the panel closes back to, without its query string. */
  basePath: string;
  /** The page's searchParams. `?inspect=` in here is what opens the panel. */
  query: QueryInput;
  /** Surface-specific buttons. Rendered last, under their own heading. */
  actions?: ReactNode;
};

export function Inspector({ record, basePath, query, actions }: InspectorProps) {
  const inspectId = readParam(query, INSPECT_PARAM)?.trim();
  const open = Boolean(inspectId);
  const closeHref = buildHref(basePath, query, { [INSPECT_PARAM]: null });

  const mounted = useIsClient();
  const closeRef = useRef<HTMLAnchorElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();

  // Escape listens on the document rather than the panel: the panel can lose
  // focus to a field inside it, and a key handler that only fires while the
  // container is focused makes Escape work sometimes.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      closeRef.current?.click();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  // Shared counter, not a local save/restore: two overlays closing in one
  // commit used to leave the page unscrollable.
  useEffect(() => {
    if (!open) return;
    return lockBodyScroll();
  }, [open]);

  // Move focus into the panel on open, and again when the URL points at a
  // different record, so a screen reader announces the new one.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => panelRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open, inspectId]);

  function onPanelKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    // Keep Tab inside the panel: tabbing out of a modal means tabbing through
    // a page the viewer cannot see.
    if (event.key !== "Tab") return;
    const focusables = panelRef.current?.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])',
    );
    if (!focusables || focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  if (!open || !mounted) return null;

  return createPortal(
    // z-60: under ReasonDialog's z-70, so a confirm raised from an action
    // inside the panel sits on top of it rather than behind it.
    <div className="ac-overlay fixed inset-0 z-[60] flex justify-end">
      <Link
        href={closeHref}
        aria-hidden="true"
        tabIndex={-1}
        className="absolute inset-0 cursor-default"
        style={{ background: "var(--ac-scrim)" }}
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-inspect-id={inspectId}
        onKeyDown={onPanelKeyDown}
        // Full-bleed sheet on a phone; a 460px rail from `sm` up.
        className="relative flex h-full w-full flex-col outline-none sm:w-[460px] sm:max-w-[92vw]"
        style={{
          background: "var(--ac-surface)",
          boxShadow: "var(--ac-shadow-overlay)",
          borderLeft: "1px solid var(--ac-line)",
        }}
      >
        <header
          className="flex items-start gap-3 border-b px-4 py-3"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
        >
          <div className="min-w-0 flex-1">
            <p className="ac-section truncate">{record ? record.label : "Record"}</p>
            <h2
              id={titleId}
              className="truncate font-semibold"
              style={{ fontSize: "var(--ac-text-lg)", color: "var(--ac-ink)" }}
            >
              {record ? record.title : "Not available"}
            </h2>
            {record?.subtitle && (
              <p className="truncate" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>
                {record.subtitle}
              </p>
            )}
          </div>

          <Link
            ref={closeRef}
            href={closeHref}
            aria-label="Close inspector"
            className="shrink-0 rounded-[var(--ac-radius-sm)] border px-2.5 py-1.5 font-semibold"
            style={{
              borderColor: "var(--ac-line-strong)",
              background: "var(--ac-surface)",
              color: "var(--ac-ink-2)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            Close
          </Link>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {!record ? (
            <p className="px-4 py-4" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
              This record could not be loaded. It may have been deleted, or it may be outside what
              your access covers.
            </p>
          ) : (
            <>
              <Block label="Record">
                <dl className="-mx-4">
                  {record.fields.map((field) => (
                    <FieldRow key={field.label} field={field} />
                  ))}
                </dl>
              </Block>

              <Block label="Change history">
                <AuditTrail record={record} />
              </Block>

              {record.related.map((group) => (
                <Block key={group.label} label={group.label}>
                  <ul className="space-y-1.5">
                    {group.items.map((item) => (
                      <li key={item.id} className="min-w-0">
                        {item.href ? (
                          <Link
                            href={item.href}
                            className="block truncate underline"
                            style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-navy-500)" }}
                          >
                            {item.title}
                          </Link>
                        ) : (
                          <span
                            className="block truncate"
                            style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}
                          >
                            {item.title}
                          </span>
                        )}
                        {item.detail && (
                          <span
                            className="block truncate"
                            style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}
                          >
                            {item.detail}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </Block>
              ))}

              {actions && (
                <Block label="Actions">
                  <div className="flex flex-wrap gap-2">{actions}</div>
                </Block>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Block({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="border-t px-4 py-3 first:border-t-0" style={{ borderColor: "var(--ac-line)" }}>
      <h3 className="ac-section mb-2">{label}</h3>
      {children}
    </section>
  );
}

function FieldRow({ field }: { field: InspectorField }) {
  const value = displayValue(field);

  return (
    <div
      className="grid grid-cols-[minmax(88px,34%)_1fr] gap-3 border-t px-4 py-1.5 first:border-t-0"
      style={{ borderColor: "var(--ac-line)" }}
    >
      <dt className="min-w-0 break-words" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        {field.label}
      </dt>
      <dd
        data-pii={field.pii ? "true" : undefined}
        className={`min-w-0 break-words${field.mono ? " ac-data" : ""}`}
        style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink)" }}
      >
        {field.reveal ? (
          <RevealField
            masked={value}
            subjectType={field.reveal.subjectType}
            subjectId={field.reveal.subjectId}
            field={field.reveal.field}
            label={field.label}
          />
        ) : (
          value
        )}
      </dd>
    </div>
  );
}

function AuditTrail({ record }: { record: InspectorRecord }) {
  if (record.audit.length === 0) {
    return (
      <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        {record.auditRestricted
          ? "Change history needs the audit log capability."
          : "No recorded changes yet."}
      </p>
    );
  }

  return (
    <>
      <ol className="space-y-2.5">
        {record.audit.map((entry) => (
          <li
            key={entry.id}
            className="border-t pt-2.5 first:border-t-0 first:pt-0"
            style={{ borderColor: "var(--ac-line)" }}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span
                className="ac-data font-semibold"
                style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink)" }}
              >
                {entry.action}
              </span>
              <time dateTime={entry.at} style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                {entry.atLabel}
              </time>
            </div>

            <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}>by {entry.actor}</p>

            {entry.reason && (
              <p
                className="mt-1 rounded-[var(--ac-radius-sm)] px-2 py-1"
                style={{
                  fontSize: "var(--ac-text-xs)",
                  color: "var(--ac-ink-2)",
                  background: "var(--ac-surface-2)",
                }}
              >
                {entry.reason}
              </p>
            )}

            {entry.diff.length > 0 && (
              <ul className="mt-1 space-y-0.5">
                {entry.diff.map((change) => (
                  <li key={change.field} className="min-w-0 break-words">
                    <span className="ac-data" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                      {change.field}
                    </span>{" "}
                    <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                      {change.before}
                    </span>{" "}
                    <span aria-hidden style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
                      →
                    </span>{" "}
                    <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink)" }}>{change.after}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>

      {record.auditTruncated && (
        <p className="mt-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          Showing the {record.audit.length} most recent changes.
        </p>
      )}
    </>
  );
}
