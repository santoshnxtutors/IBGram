"use client";

import { useState } from "react";

import { AC_MENU, SearchSelect } from "@/components/ui/search-select";

import {
  CONTROL,
  FIELD,
  NOTE,
  PANEL,
  useReasonedAction,
  type Person,
} from "./MoneyControls";
import {
  consumeSessionAction,
  createPackageAction,
  expirePackagesAction,
  extendPackageAction,
  transferPackageAction,
} from "../_lib/package-actions";

/**
 * A person picker sized like the fields beside it. A fixed width because a
 * native select took the width of its longest name; the trigger would
 * otherwise grow and shrink with whoever is picked.
 */
const PICKER: React.CSSProperties = { ...FIELD, width: "12rem" };

/**
 * The controls that make the packages screen a desk rather than a report.
 *
 * Every one of them goes through `ReasonDialog` (via `useReasonedAction`),
 * with no exceptions and no "this one is small". Recording a single session
 * looks like the harmless click on this page and is in fact the moment
 * deferred revenue becomes our commission and a tutor's payable — the server
 * refuses it without a reason of at least eight characters, so a button that
 * fired straight into the action would only produce an error nobody could
 * interpret.
 *
 * The details each action needs — how many sessions, which tutor — are
 * collected in the row BEFORE the dialog opens, because the dialog collects a
 * reason and a confirmation and nothing else. Mixing the two would make the
 * reason box one field among six, which is how a reason becomes a formality.
 */

/**
 * Per-row controls: draw a session, extend, transfer.
 *
 * `remaining` and `label` are passed in already computed by the page, so this
 * component never does arithmetic on a balance and never formats a date — both
 * of which would have to agree with the server's own rendering to survive
 * hydration.
 */
export function PackageRowActions({
  packageId,
  label,
  remaining,
  canDraw,
  students,
  tutors,
}: {
  packageId: string;
  /** Who this package belongs to, as the page already rendered it. */
  label: string;
  remaining: number;
  /** False for a package that is expired, exhausted or already transferred. */
  canDraw: boolean;
  students: Person[];
  tutors: Person[];
}) {
  const { ask, dialog, message, working } = useReasonedAction();
  const [addSessions, setAddSessions] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [toStudentId, setToStudentId] = useState("");
  const [toTutorId, setToTutorId] = useState("");

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      {canDraw && (
        <button
          type="button"
          style={CONTROL}
          disabled={working}
          title="Record one delivered session: deferred revenue becomes commission and tutor payable"
          onClick={() =>
            ask({
              title: `Record a delivered session for ${label}`,
              detail: `This converts one session of deferred revenue into our commission and the tutor's payable, and leaves ${remaining - 1} on the package. It cannot be undone from this screen.`,
              confirmLabel: "Record the session",
              fields: { id: packageId },
              action: consumeSessionAction,
            })
          }
        >
          Record session
        </button>
      )}

      <details>
        <summary style={{ ...CONTROL, display: "inline-flex", alignItems: "center", listStyle: "none" }}>
          Extend / transfer
        </summary>
        <div style={{ ...PANEL, minWidth: "16rem" }}>
          <div style={{ display: "grid", gap: "4px" }}>
            <span style={NOTE}>Add sessions and/or move the expiry date.</span>
            <span style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
              <input
                type="number"
                min="0"
                step="1"
                aria-label={`Sessions to add for ${label}`}
                placeholder="Sessions"
                style={{ ...FIELD, minWidth: "5rem" }}
                value={addSessions}
                onChange={(event) => setAddSessions(event.target.value)}
              />
              <input
                type="date"
                aria-label={`New expiry date for ${label}`}
                style={FIELD}
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
              <button
                type="button"
                style={CONTROL}
                disabled={working || (!addSessions && !expiresAt)}
                onClick={() =>
                  ask({
                    title: `Extend ${label}'s package`,
                    detail: addSessions
                      ? "Sessions added here are a top-up and book their own package sale, because delivering a session draws on deferred revenue. If no money came in, say so in the reason."
                      : "This moves the expiry date only. No money is booked.",
                    confirmLabel: "Extend",
                    tone: "normal",
                    fields: { id: packageId, addSessions, expiresAt },
                    action: extendPackageAction,
                  })
                }
              >
                Extend
              </button>
            </span>
          </div>

          <div style={{ display: "grid", gap: "4px" }}>
            <span style={NOTE}>
              Move the {remaining} remaining session{remaining === 1 ? "" : "s"} to another student or tutor.
              The old package is kept and points at its replacement.
            </span>
            <span style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
              <SearchSelect
                label={`Move ${label}'s package to student`}
                value={toStudentId}
                onChange={setToStudentId}
                options={[...students.map((person) => ({ value: person.id, label: person.label })), { value: "", label: "Same student", pinned: true }]}
                placeholder="Same student"
                searchPlaceholder={`Search ${students.length} students by name`}
                className=""
                style={PICKER}
                menuClassName={AC_MENU}
              />
              <SearchSelect
                label={`Move ${label}'s package to tutor`}
                value={toTutorId}
                onChange={setToTutorId}
                options={[...tutors.map((person) => ({ value: person.id, label: person.label })), { value: "", label: "Same tutor", pinned: true }]}
                placeholder="Same tutor"
                searchPlaceholder={`Search ${tutors.length} tutors by name`}
                className=""
                style={PICKER}
                menuClassName={AC_MENU}
              />
              <button
                type="button"
                style={CONTROL}
                disabled={working || (!toStudentId && !toTutorId)}
                onClick={() =>
                  ask({
                    title: `Transfer ${label}'s package`,
                    detail: `${remaining} unused session${remaining === 1 ? "" : "s"} move to a new package. No money moves — the obligation to teach is unchanged, only who draws on it.`,
                    confirmLabel: "Transfer",
                    fields: { id: packageId, toStudentId, toTutorId },
                    action: transferPackageAction,
                  })
                }
              >
                Transfer
              </button>
            </span>
          </div>
        </div>
      </details>

      {message}
      {dialog}
    </span>
  );
}

/**
 * The expiry sweep.
 *
 * One button, because the sweep is one guarded `updateMany`: pressing it twice
 * expires each package once. `overdue` is counted by the page so the button
 * can say how many rows it is about to touch — a sweep that reports its scope
 * only afterwards is a sweep nobody runs twice.
 */
export function PackageSweepBar({ overdue }: { overdue: number }) {
  const { ask, dialog, message, working } = useReasonedAction();

  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "10px",
        padding: "10px 12px",
        borderBottom: "1px solid var(--ac-line)",
        background: "var(--ac-surface-2)",
      }}
    >
      <span style={{ fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
        {overdue > 0
          ? `${overdue} package${overdue === 1 ? "" : "s"} past their expiry date and still active`
          : "Nothing is past its expiry date"}
      </span>
      <button
        type="button"
        style={CONTROL}
        disabled={working || overdue === 0}
        onClick={() =>
          ask({
            title: "Expire every package past its date",
            detail:
              "Each package past its expiry date is marked expired and no more sessions can be drawn from it. The unused value stays in deferred revenue — nothing is recognised as revenue and no tutor is paid for it.",
            confirmLabel: "Expire them",
            fields: {},
            action: expirePackagesAction,
          })
        }
      >
        Run the expiry sweep
      </button>
      {message}
      {dialog}
    </div>
  );
}

/**
 * Sell a package.
 *
 * A disclosure rather than a permanent form: this screen is read far more
 * often than it is written to, and a six-field form above the table pushes the
 * balances everybody came for below the fold.
 */
export function NewPackageForm({ students, tutors }: { students: Person[]; tutors: Person[] }) {
  const { ask, dialog, message, working } = useReasonedAction();
  const [fields, setFields] = useState({
    studentId: "",
    tutorId: "",
    subject: "",
    curriculum: "",
    sessionsTotal: "",
    ratePerSession: "",
    expiresAt: "",
  });

  const set = (key: keyof typeof fields) => (event: { target: { value: string } }) =>
    setFields((current) => ({ ...current, [key]: event.target.value }));

  const student = students.find((person) => person.id === fields.studentId);
  const ready = Boolean(fields.studentId && fields.sessionsTotal && fields.ratePerSession);

  return (
    <details style={{ marginBottom: "12px" }}>
      <summary
        style={{
          ...CONTROL,
          height: "30px",
          display: "inline-flex",
          alignItems: "center",
          listStyle: "none",
        }}
      >
        Sell a package
      </summary>

      <div style={{ ...PANEL, padding: "12px", maxWidth: "48rem" }}>
        <span style={NOTE}>
          The whole value is booked as deferred revenue, not as earnings — a package is teaching
          promised, not teaching done. Each delivered session converts one session&apos;s worth.
        </span>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
          <SearchSelect
            label="Student"
            value={fields.studentId}
            onChange={(studentId) => setFields((current) => ({ ...current, studentId }))}
            options={students.map((person) => ({ value: person.id, label: person.label }))}
            placeholder="Student…"
            searchPlaceholder={`Search ${students.length} students by name`}
            className=""
            style={PICKER}
            menuClassName={AC_MENU}
          />
          <SearchSelect
            label="Tutor"
            value={fields.tutorId}
            onChange={(tutorId) => setFields((current) => ({ ...current, tutorId }))}
            options={[...tutors.map((person) => ({ value: person.id, label: person.label })), { value: "", label: "No tutor", pinned: true }]}
            placeholder="Tutor (optional)…"
            searchPlaceholder={`Search ${tutors.length} tutors by name`}
            className=""
            style={PICKER}
            menuClassName={AC_MENU}
          />
          <input
            aria-label="Subject"
            placeholder="Subject"
            style={FIELD}
            value={fields.subject}
            onChange={set("subject")}
          />
          <input
            aria-label="Curriculum"
            placeholder="Curriculum"
            style={FIELD}
            value={fields.curriculum}
            onChange={set("curriculum")}
          />
          <input
            type="number"
            min="1"
            step="1"
            aria-label="Sessions"
            placeholder="Sessions"
            style={{ ...FIELD, minWidth: "5rem" }}
            value={fields.sessionsTotal}
            onChange={set("sessionsTotal")}
          />
          <input
            // Text, not number: a money field with a spinner invites arrow-key
            // edits, and `toMoney` wants the digits the operator typed rather
            // than whatever a browser's number input decided they meant.
            inputMode="decimal"
            aria-label="Rate per session"
            placeholder="Rate per session"
            style={FIELD}
            value={fields.ratePerSession}
            onChange={set("ratePerSession")}
          />
          <input type="date" aria-label="Expires on" style={FIELD} value={fields.expiresAt} onChange={set("expiresAt")} />
        </div>

        <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <button
            type="button"
            style={{ ...CONTROL, height: "30px" }}
            disabled={working || !ready}
            onClick={() =>
              ask({
                title: `Sell a package to ${student?.label ?? "this student"}`,
                detail: `${fields.sessionsTotal} sessions at ${fields.ratePerSession} are booked as deferred revenue against this student. The ledger entry cannot be edited afterwards, only corrected by a further entry.`,
                confirmLabel: "Create the package",
                tone: "normal",
                fields,
                action: createPackageAction,
              })
            }
          >
            Create package
          </button>
          {message}
        </span>
      </div>
      {dialog}
    </details>
  );
}
