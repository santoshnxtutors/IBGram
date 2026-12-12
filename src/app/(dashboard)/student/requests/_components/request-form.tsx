"use client";

/**
 * The "Ask for a tutor" form.
 *
 * Every choice arrives as a prop from the server page — the subjects and
 * cities are the ones reachable tutors actually have, read on the server — so
 * this file imports no vocabulary of its own and cannot drift from the action
 * that re-checks every field.
 *
 * Two values are state rather than plain form fields because the form changes
 * shape around them: the curriculum decides which subjects are listed, and
 * "online" hides the city and area, which an online request does not store.
 * The rest is uncontrolled and read with `FormData` on submit.
 */

import { useState, type FormEvent, type ReactNode } from "react";

import { InlineError, Toast, studentButton } from "@/components/student";
import { AC_MENU, SearchSelect } from "@/components/ui/search-select";

import { postStudentRequest } from "../actions";

export type Choice = { value: string; label: string };
export type SubjectOption = Choice & { curriculum: string };

/** The edge colour comes from theme.css (3:1 for inputs), so only the fill is set here. */
const FIELD = "mt-1.5 block min-h-11 w-full min-w-0 rounded-[var(--ac-radius-sm)] border px-3 py-2 outline-none";

const FIELD_STYLE = {
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
};

function Field({
  label,
  hint,
  children,
  as: Tag = "label",
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  /** "div" around a picker: a wrapping label re-clicks the picker's button on any click inside its open menu. */
  as?: "label" | "div";
}) {
  return (
    <Tag className="block min-w-0">
      <span className="block font-semibold">{label}</span>
      {children}
      {hint && (
        <span className="mt-1.5 block text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          {hint}
        </span>
      )}
    </Tag>
  );
}

export function RequestForm({
  curricula,
  subjects,
  modes,
  cities,
  urgencies,
  bands,
  defaults,
}: {
  curricula: Choice[];
  subjects: SubjectOption[];
  modes: Choice[];
  cities: Choice[];
  urgencies: Choice[];
  bands: readonly string[];
  defaults: { curriculum: string; grade: string; mode: string; citySlug: string };
}) {
  const [curriculum, setCurriculum] = useState(defaults.curriculum);
  const [mode, setMode] = useState(defaults.mode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [posted, setPosted] = useState<string | null>(null);

  const offered = subjects.filter((subject) => subject.curriculum === curriculum);
  const inPerson = mode !== "online";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);

    const result = await postStudentRequest(data).catch(() => null);
    setBusy(false);
    if (!result) {
      setError("We could not reach our server, so nothing was posted. Please try again.");
    } else if (!result.ok) {
      setError(result.error);
    } else {
      // A toast is enough: the request has already appeared in the list below,
      // so nothing in it exists only here.
      setPosted(result.message);
    }
  }

  return (
    <form onSubmit={submit} className="grid min-w-0 gap-5 sm:grid-cols-2">
      <Field label="Curriculum">
        <select
          name="curriculum"
          value={curriculum}
          onChange={(event) => setCurriculum(event.target.value)}
          className={FIELD}
          style={FIELD_STYLE}
        >
          {curricula.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Subject" hint="Only subjects a verified tutor teaches, so every request reaches somebody.">
        {/* Keyed on the curriculum so a switch starts the pick again rather
            than keeping a subject the new list does not hold. */}
        <select key={curriculum} name="subjectSlug" required defaultValue="" className={FIELD} style={FIELD_STYLE}>
          <option value="" disabled>
            Choose a subject
          </option>
          {offered.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Year or grade">
        <input
          name="grade"
          required
          maxLength={60}
          defaultValue={defaults.grade}
          placeholder="IB DP Year 1 (Grade 11)"
          className={FIELD}
          style={FIELD_STYLE}
        />
      </Field>

      <Field label="Lessons">
        <select
          name="mode"
          value={mode}
          onChange={(event) => setMode(event.target.value)}
          className={FIELD}
          style={FIELD_STYLE}
        >
          {modes.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </Field>

      {inPerson && (
        <>
          <Field label="City" as="div">
            <SearchSelect
              name="citySlug"
              label="City"
              defaultValue={defaults.citySlug}
              options={cities}
              placeholder="Choose a city"
              searchPlaceholder={`Search ${cities.length} cities`}
              className={FIELD}
              style={FIELD_STYLE}
              menuClassName={AC_MENU}
            />
          </Field>

          <Field label="Area" hint="Your locality, not your address. Every matching tutor sees it before you pick one.">
            <input
              name="areaName"
              maxLength={60}
              placeholder="DLF Phase 5"
              className={FIELD}
              style={FIELD_STYLE}
            />
          </Field>
        </>
      )}

      <Field label="How soon">
        <select name="urgency" defaultValue="flexible" className={FIELD} style={FIELD_STYLE}>
          {urgencies.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Budget">
        <select name="budgetBand" defaultValue="" className={FIELD} style={FIELD_STYLE}>
          <option value="">Not sure yet</option>
          {bands.map((band) => (
            <option key={band} value={band}>
              {band}
            </option>
          ))}
        </select>
      </Field>

      <div className="flex min-w-0 flex-col gap-3 border-t border-[var(--ac-line)] pt-5 sm:col-span-2 sm:flex-row sm:items-center sm:gap-5">
        <button type="submit" disabled={busy} {...studentButton("primary", "w-full shrink-0 sm:w-auto")}>
          {busy ? "Posting…" : "Post request"}
        </button>
        <p className="min-w-0 max-w-[62ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          Tutors see the subject, grade, lessons, area, how soon and budget, with your first initial. Your name,
          email and phone reach a tutor only when you book their proposal.
        </p>
      </div>
      {error && <InlineError className="min-w-0 sm:col-span-2">{error}</InlineError>}

      {posted && <Toast message={posted} onDone={() => setPosted(null)} />}
    </form>
  );
}
