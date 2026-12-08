import type { InspectorAuditEntry } from "../_lib/inspector";

/**
 * A record's change history (adminplan §4.8, Feedback): who did what, when,
 * why, and the fields it moved. Entries arrive formatted and masked from
 * `loadAuditTrail`, so this renders strings and never reads the clock.
 */
export function AuditTrail({
  entries,
  restricted = false,
  truncated = false,
}: {
  entries: readonly InspectorAuditEntry[];
  /** The viewer lacks the audit-log capability, so nothing was read. */
  restricted?: boolean;
  /** Older entries exist than the ones passed in. */
  truncated?: boolean;
}) {
  if (entries.length === 0) {
    return (
      <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        {restricted ? "Change history needs the audit log capability." : "No recorded changes yet."}
      </p>
    );
  }

  return (
    <>
      <ol className="space-y-2.5">
        {entries.map((entry) => (
          <li key={entry.id} className="border-t pt-2.5 first:border-t-0 first:pt-0" style={{ borderColor: "var(--ac-line)" }}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="ac-data font-semibold" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink)" }}>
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
                style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)", background: "var(--ac-surface-2)" }}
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
                    <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>{change.before}</span>{" "}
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

      {truncated && (
        <p className="mt-2" style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
          Showing the {entries.length} most recent changes.
        </p>
      )}
    </>
  );
}
