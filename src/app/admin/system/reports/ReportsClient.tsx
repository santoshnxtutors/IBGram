"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { deleteReportAction, setReportActiveAction, type ReportRunPreview } from "../../_lib/report-actions";
import { Panel, Section } from "../../_ui/page-shell";
import { ReasonDialog } from "../../_ui/ReasonDialog";
import { ReportBuilder } from "../../_ui/ReportBuilder";

/**
 * The interactive half of /admin/system/reports: pause, delete, and create.
 *
 * Every date on this page arrives as a finished label from the server. Nothing
 * here reads a clock — `nowIso` is a prop, so "is this report overdue" is a
 * pure function of what the server rendered and cannot disagree with it.
 */

export type ReportRow = {
  id: string;
  name: string;
  savedViewName: string;
  /** The surface with this view's filters and sort applied, when still visible. */
  savedViewHref: string | null;
  surfaceLabel: string;
  /** The schedule in one sentence, from `describeSchedule`. */
  summary: string;
  format: "csv" | "xlsx";
  recipients: string[];
  active: boolean;
  lastRunLabel: string | null;
  lastError: string | null;
  nextRunIso: string | null;
  /** The next three sends, computed server-side from `computeNextRun`. */
  nextSends: ReportRunPreview[];
};

export type ViewOption = { id: string; name: string; surfaceLabel: string };

export type ReportsClientProps = {
  /** This page's own path, revalidated after a change. */
  basePath: string;
  reports: ReportRow[];
  views: ViewOption[];
  /** The server's clock, so nothing here calls `new Date()` during a render. */
  nowIso: string;
  mayExport: boolean;
  /** Why scheduling is impossible for this person at all, if it is. */
  blockedReason: string | null;
  newViewHref: string | null;
  newViewLabel: string | null;
  defaultRecipients: string[];
  initialRuns: ReportRunPreview[];
};

const controlStyle = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
} as const;

const metaStyle = { color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" } as const;

const bodyStyle = { color: "var(--ac-ink-2)", fontSize: "var(--ac-text-sm)" } as const;

/**
 * Pure: `now` is the server's instant, handed over as a prop.
 *
 * An active report whose send time has already passed means the scheduler has
 * not collected it — a different problem from a report that failed, and one
 * that is otherwise completely invisible.
 */
function isOverdue(nextRunIso: string | null, nowIso: string): boolean {
  if (!nextRunIso) return false;
  const next = new Date(nextRunIso).getTime();
  const now = new Date(nowIso).getTime();
  return Number.isFinite(next) && Number.isFinite(now) && next <= now;
}

export function ReportsClient({
  basePath,
  reports,
  views,
  nowIso,
  mayExport,
  blockedReason,
  newViewHref,
  newViewLabel,
  defaultRecipients,
  initialRuns,
}: ReportsClientProps) {
  const router = useRouter();

  const canCreate = mayExport && blockedReason === null && views.length > 0;

  // Derived from props, never from a client-only value: the first visit with
  // nothing scheduled opens straight into the form instead of onto a button.
  const [open, setOpen] = useState(canCreate && reports.length === 0);
  const [selectedViewId, setSelectedViewId] = useState(views[0]?.id ?? "");

  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ id: string; message: string } | null>(null);

  const [confirming, setConfirming] = useState<ReportRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const selected = views.find((view) => view.id === selectedViewId) ?? views[0] ?? null;

  async function toggle(row: ReportRow): Promise<void> {
    if (busyId) return;
    setBusyId(row.id);
    setActionError(null);
    try {
      const result = await setReportActiveAction({
        id: row.id,
        active: !row.active,
        surfacePath: basePath,
      });
      if (!result.ok) {
        setActionError({ id: row.id, message: result.error });
        return;
      }
      router.refresh();
    } catch {
      setActionError({ id: row.id, message: "That change did not go through. Try again." });
    } finally {
      setBusyId(null);
    }
  }

  async function runDelete(reason: string): Promise<void> {
    if (!confirming) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const result = await deleteReportAction({ id: confirming.id, reason, surfacePath: basePath });
      if (!result.ok) {
        setDeleteError(result.error);
        return;
      }
      setConfirming(null);
      router.refresh();
    } catch {
      setDeleteError("The report could not be deleted. Try again.");
    } finally {
      setDeleting(false);
    }
  }

  /**
   * The create area, or nothing. Null when the form is simply closed: the
   * "New report" button in the section header above is the way in, and a
   * heading over an empty panel reads as something that failed to load.
   */
  const createPanel = blockedReason ? (
    <Panel>
      <p role="alert" style={bodyStyle}>
        {blockedReason}
      </p>
    </Panel>
  ) : !mayExport ? (
    <Panel>
      <p style={bodyStyle}>
        Scheduling a report needs the <strong>Export data</strong> capability — a report is an export that
        repeats. Ask an owner for it if you need one.
      </p>
    </Panel>
  ) : views.length === 0 ? (
    <Panel>
      <p style={bodyStyle}>
        You have no saved views yet on the leads or tutors list, and a report has to point at one — that is what
        decides the rows, columns and filters it sends.
      </p>
      {newViewHref && (
        <p className="mt-2" style={{ fontSize: "var(--ac-text-sm)" }}>
          <a href={newViewHref} className="font-semibold underline" style={{ color: "var(--ac-navy-500)" }}>
            Open {newViewLabel ?? "a table"}
          </a>
          <span style={{ color: "var(--ac-ink-3)" }}>
            , filter it to what you want mailed, then save that as a view.
          </span>
        </p>
      )}
    </Panel>
  ) : open ? (
    <Panel>
      <div className="mb-4">
        <label
          htmlFor="report-saved-view"
          className="mb-1 block font-semibold"
          style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}
        >
          Saved view to send
        </label>
        <select
          id="report-saved-view"
          value={selected?.id ?? ""}
          onChange={(event) => setSelectedViewId(event.target.value)}
          className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 sm:max-w-sm"
          style={controlStyle}
        >
          {views.map((view) => (
            <option key={view.id} value={view.id}>
              {view.name} — {view.surfaceLabel}
            </option>
          ))}
        </select>
      </div>

      {selected && (
        <ReportBuilder
          // Remounts on a different view, so the name the form seeds from the
          // view's name follows the choice instead of keeping the first one.
          key={selected.id}
          savedViewId={selected.id}
          savedViewName={selected.name}
          surfacePath={basePath}
          defaultRecipients={defaultRecipients}
          initialRuns={initialRuns}
          // Left open on purpose: the form prints its own confirmation, and
          // unmounting it would delete the receipt on success.
          onCreated={() => router.refresh()}
        />
      )}
    </Panel>
  ) : null;

  return (
    <>
      <Section
        label="Scheduled"
        actions={
          canCreate && !open ? (
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-bold"
              style={{
                background: "var(--ac-navy-500)",
                color: "var(--ac-ink-on-fill)",
                fontSize: "var(--ac-text-xs)",
              }}
            >
              New report
            </button>
          ) : null
        }
      >
        {reports.length === 0 ? (
          <Panel>
            <p style={bodyStyle}>
              Nothing is scheduled. A report takes one of your saved views and mails it on a timer.
            </p>
          </Panel>
        ) : (
          <ul className="grid gap-3">
            {reports.map((row) => {
              const overdue = row.active && isOverdue(row.nextRunIso, nowIso);
              const busy = busyId === row.id;
              return (
                <li key={row.id}>
                  <Panel>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3
                          className="font-bold"
                          style={{ color: "var(--ac-ink)", fontSize: "var(--ac-text-base)" }}
                        >
                          {row.name}
                        </h3>
                        <p className="mt-0.5" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-sm)" }}>
                          {row.summary} · {row.format === "xlsx" ? "Excel" : "CSV"}
                        </p>
                        <p className="mt-0.5" style={metaStyle}>
                          Sends{" "}
                          {row.savedViewHref ? (
                            <a
                              href={row.savedViewHref}
                              className="font-semibold underline"
                              style={{ color: "var(--ac-navy-500)" }}
                            >
                              {row.savedViewName}
                            </a>
                          ) : (
                            <strong style={{ color: "var(--ac-ink-2)" }}>{row.savedViewName}</strong>
                          )}{" "}
                          · {row.surfaceLabel}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="rounded-[var(--ac-radius-sm)] px-2 py-1 font-semibold"
                          style={
                            row.active
                              ? {
                                  background: "var(--ac-ok-50)",
                                  color: "var(--ac-ok)",
                                  fontSize: "var(--ac-text-xs)",
                                }
                              : {
                                  background: "var(--ac-warn-50)",
                                  color: "var(--ac-warn)",
                                  fontSize: "var(--ac-text-xs)",
                                }
                          }
                        >
                          {row.active ? "Active" : "Paused"}
                        </span>
                        <button
                          type="button"
                          onClick={() => void toggle(row)}
                          disabled={busy}
                          className="rounded-[var(--ac-radius-sm)] border px-2 py-1 font-semibold disabled:opacity-40"
                          style={{
                            borderColor: "var(--ac-line-strong)",
                            background: "var(--ac-surface)",
                            color: "var(--ac-ink-2)",
                            fontSize: "var(--ac-text-xs)",
                          }}
                        >
                          {busy ? "Saving…" : row.active ? "Pause" : "Resume"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteError(null);
                            setConfirming(row);
                          }}
                          className="rounded-[var(--ac-radius-sm)] border px-2 py-1 font-semibold"
                          style={{
                            borderColor: "var(--ac-line-strong)",
                            background: "var(--ac-surface)",
                            color: "var(--ac-danger)",
                            fontSize: "var(--ac-text-xs)",
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </div>

                    {/* A schedule that is failing quietly is worse than one that
                        never ran, so the error goes above the send times. */}
                    {row.lastError && (
                      <p
                        role="alert"
                        className="mt-3 rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
                        style={{
                          background: "var(--ac-danger-50)",
                          color: "var(--ac-danger)",
                          fontSize: "var(--ac-text-xs)",
                        }}
                      >
                        Last send failed: {row.lastError}
                      </p>
                    )}

                    {overdue && (
                      <p
                        className="mt-3 rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
                        style={{
                          background: "var(--ac-warn-50)",
                          color: "var(--ac-warn)",
                          fontSize: "var(--ac-text-xs)",
                        }}
                      >
                        Overdue — this was due and has not been collected yet.
                      </p>
                    )}

                    {actionError?.id === row.id && (
                      <p
                        role="alert"
                        className="mt-3 rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
                        style={{
                          background: "var(--ac-danger-50)",
                          color: "var(--ac-danger)",
                          fontSize: "var(--ac-text-xs)",
                        }}
                      >
                        {actionError.message}
                      </p>
                    )}

                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <div>
                        <p className="mb-1 font-semibold" style={metaStyle}>
                          {row.active ? "Next three sends" : "Would send"}
                        </p>
                        <ol
                          className="rounded-[var(--ac-radius-sm)] border"
                          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
                        >
                          {row.nextSends.map((send, index) => (
                            <li
                              key={send.at}
                              className="px-3 py-1.5"
                              style={{
                                borderTop: index === 0 ? undefined : "1px solid var(--ac-line)",
                                color: "var(--ac-ink)",
                                fontSize: "var(--ac-text-sm)",
                              }}
                            >
                              <time dateTime={send.at}>{send.label}</time>
                            </li>
                          ))}
                        </ol>
                        {!row.active && (
                          <p className="mt-1" style={metaStyle}>
                            Paused, so none of these will be sent.
                          </p>
                        )}
                      </div>

                      <div>
                        <p className="mb-1 font-semibold" style={metaStyle}>
                          Recipients
                        </p>
                        <div className="flex flex-wrap gap-1">
                          {row.recipients.map((address) => (
                            <span
                              key={address}
                              className="rounded-[var(--ac-radius-sm)] px-2 py-1 font-semibold"
                              style={{
                                background: "var(--ac-navy-50)",
                                color: "var(--ac-navy-700)",
                                fontSize: "var(--ac-text-xs)",
                              }}
                            >
                              {address}
                            </span>
                          ))}
                        </div>
                        <p className="mt-2" style={metaStyle}>
                          {row.lastRunLabel ? `Last attempted ${row.lastRunLabel}.` : "Not sent yet."}
                        </p>
                      </div>
                    </div>
                  </Panel>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {createPanel && <Section label="New report">{createPanel}</Section>}

      <ReasonDialog
        open={confirming !== null}
        title={confirming ? `Delete "${confirming.name}"` : "Delete report"}
        detail={
          confirming
            ? `Nothing further will be sent to ${confirming.recipients.length} ${
                confirming.recipients.length === 1 ? "address" : "addresses"
              }. The schedule cannot be restored — the saved view it points at is untouched.`
            : undefined
        }
        confirmLabel="Delete report"
        onCancel={() => {
          setConfirming(null);
          setDeleteError(null);
        }}
        onConfirm={runDelete}
        error={deleteError}
        busy={deleting}
      />
    </>
  );
}
