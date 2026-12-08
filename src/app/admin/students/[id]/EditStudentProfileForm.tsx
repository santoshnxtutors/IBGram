"use client";

import { useActionState, useId } from "react";

import { updateStudentProfileAction } from "./actions";

/**
 * Edit a student's name and profile. Closed by default (a native <details>),
 * so the record reads first and edits second.
 *
 * The phone field starts empty unless the viewer may read the number: the
 * real value is never put in the page for someone who sees it masked, and a
 * blank field keeps the current number.
 */
export type EditableStudent = {
  userId: string;
  firstName: string;
  lastName: string;
  profile: {
    /** The real number, or null when this viewer sees it masked. */
    phone: string | null;
    phoneMasked: string;
    curriculum: string;
    grade: string;
    school: string;
    city: string;
    goals: string;
  } | null;
};

const FIELD = {
  minHeight: "36px",
  padding: "0 10px",
  border: "1px solid var(--ac-line-strong)",
  borderRadius: "var(--ac-radius-sm)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-sm)",
  width: "100%",
  minWidth: 0,
} as const;

const LABEL = { display: "flex", flexDirection: "column", gap: "4px", fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-ink-2)" } as const;

export function EditStudentProfileForm({ student }: { student: EditableStudent }) {
  const [state, action, pending] = useActionState(updateStudentProfileAction, null);
  const id = useId();
  const p = student.profile;

  return (
    <details>
      <summary style={{ cursor: "pointer", fontSize: "var(--ac-text-sm)", fontWeight: 600, color: "var(--ac-navy-500)" }}>
        Edit profile
      </summary>
      <form action={action} style={{ display: "flex", flexDirection: "column", gap: "12px", marginTop: "12px", maxWidth: "48rem" }}>
        <input type="hidden" name="userId" value={student.userId} />
        <div style={{ display: "grid", gap: "12px", gridTemplateColumns: "repeat(auto-fit, minmax(14rem, 1fr))" }}>
          <label htmlFor={`${id}-first`} style={LABEL}>
            First name
            <input id={`${id}-first`} name="firstName" defaultValue={student.firstName} required maxLength={80} style={FIELD} />
          </label>
          <label htmlFor={`${id}-last`} style={LABEL}>
            Last name
            <input id={`${id}-last`} name="lastName" defaultValue={student.lastName} maxLength={80} style={FIELD} />
          </label>
          {p ? (
            <>
              <label htmlFor={`${id}-phone`} style={LABEL}>
                Phone {p.phone === null ? `(now ${p.phoneMasked}; leave blank to keep)` : null}
                <input id={`${id}-phone`} name="phone" type="tel" defaultValue={p.phone ?? ""} maxLength={20} autoComplete="off" style={FIELD} />
              </label>
              <label htmlFor={`${id}-curriculum`} style={LABEL}>
                Curriculum
                <select id={`${id}-curriculum`} name="curriculum" defaultValue={p.curriculum === "IGCSE" ? "IGCSE" : "IB"} style={FIELD}>
                  <option value="IB">IB</option>
                  <option value="IGCSE">IGCSE</option>
                </select>
              </label>
              <label htmlFor={`${id}-grade`} style={LABEL}>
                Grade or year
                <input id={`${id}-grade`} name="grade" defaultValue={p.grade} required maxLength={60} style={FIELD} />
              </label>
              <label htmlFor={`${id}-school`} style={LABEL}>
                School
                <input id={`${id}-school`} name="school" defaultValue={p.school} maxLength={160} style={FIELD} />
              </label>
              <label htmlFor={`${id}-city`} style={LABEL}>
                City
                <input id={`${id}-city`} name="city" defaultValue={p.city} required minLength={2} maxLength={80} style={FIELD} />
              </label>
            </>
          ) : null}
        </div>
        {p ? (
          <label htmlFor={`${id}-goals`} style={LABEL}>
            Goals
            <textarea id={`${id}-goals`} name="goals" defaultValue={p.goals} maxLength={2000} rows={3} style={{ ...FIELD, padding: "8px 10px" }} />
          </label>
        ) : (
          <p style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
            Only the name can be edited: this account has no student profile yet.
          </p>
        )}
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px" }}>
          <button
            type="submit"
            disabled={pending}
            style={{
              minHeight: "36px",
              padding: "0 14px",
              borderRadius: "var(--ac-radius-sm)",
              border: "1px solid var(--ac-navy-500)",
              background: "var(--ac-navy-500)",
              color: "var(--ac-surface)",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {pending ? "Saving…" : "Save profile"}
          </button>
          {state ? (
            <span
              role={state.ok ? "status" : "alert"}
              style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600, color: state.ok ? "var(--ac-ok)" : "var(--ac-danger)" }}
            >
              {state.ok ? state.message : state.error}
            </span>
          ) : null}
        </div>
      </form>
    </details>
  );
}
