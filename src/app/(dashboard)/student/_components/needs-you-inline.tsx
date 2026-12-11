"use client";

/**
 * The inline halves of Home's "Needs you" rows (studentplan.md S1: "every
 * Needs you item resolves without leaving Home").
 *
 * Neither form owns a write of its own. Rating posts to the same
 * `/api/reviews/<slug>/` the review page uses — it stamps the signed-in author,
 * which is what clears the row — and the profile field goes through the same
 * `saveMyStudentProfile` the profile page calls, with the rest of the profile
 * sent back unchanged.
 */

import { useState, type FormEvent } from "react";

import { InlineError, studentButton } from "@/components/student";
import { saveMyStudentProfile, type StudentProfileInput, type StudentProfileView } from "@/lib/student/profile";

const fieldStyle = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
} as const;
const fieldClass = "mt-1.5 w-full rounded-[var(--ac-radius-sm)] border px-3 py-2";

export function RateInline({
  slug,
  tutorName,
  authorName,
  onDone,
}: {
  slug: string;
  tutorName: string;
  authorName: string;
  onDone: () => void;
}) {
  const [stars, setStars] = useState(5);
  const [name, setName] = useState(authorName);
  const [quote, setQuote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/reviews/${encodeURIComponent(slug)}/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ authorName: name, authorRole: "Student", rating: stars, quote }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(body?.error ?? "Could not send your review. Please try again.");
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send your review.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} aria-label={`Rate your class with ${tutorName}`}>
      <fieldset>
        <legend className="ac-section">Your rating</legend>
        <div className="mt-1.5 flex gap-1">
          {[1, 2, 3, 4, 5].map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={stars === value}
              aria-label={`${value} star${value === 1 ? "" : "s"}`}
              onClick={() => setStars(value)}
              className="grid size-11 place-items-center text-2xl"
              style={{ color: value <= stars ? "var(--ac-ink)" : "var(--ac-ink-3)" }}
            >
              {value <= stars ? "★" : "☆"}
            </button>
          ))}
        </div>
      </fieldset>
      <label className="mt-3 block">
        <span className="ac-section">Your name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} className={fieldClass} style={fieldStyle} />
      </label>
      <label className="mt-3 block">
        <span className="ac-section">What was the class like?</span>
        <textarea
          value={quote}
          onChange={(e) => setQuote(e.target.value)}
          rows={3}
          required
          minLength={20}
          maxLength={2000}
          className={fieldClass}
          style={fieldStyle}
        />
      </label>
      {error && (
        <div className="mt-3">
          <InlineError>{error}</InlineError>
        </div>
      )}
      <button type="submit" disabled={busy} {...studentButton("primary", "mt-3")}>
        {busy ? "Sending…" : "Send review"}
      </button>
    </form>
  );
}

/** The blank fields a single text box can fill. Curriculum and city need the profile page's pickers. */
export const INLINE_PROFILE_FIELDS = ["phone", "subjects", "goals"] as const;
type InlineField = (typeof INLINE_PROFILE_FIELDS)[number];

const PROFILE_LABEL: Record<InlineField, string> = {
  phone: "Contact number",
  subjects: "Subjects (separate them with commas)",
  goals: "Your goals",
};

export function ProfileInline({
  profile,
  field,
  onDone,
}: {
  profile: NonNullable<StudentProfileView["profile"]>;
  field: InlineField;
  onDone: () => void;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const text = value.trim();
    const patch: Partial<StudentProfileInput> =
      field === "subjects"
        ? { subjects: text.split(",").map((s) => s.trim()).filter(Boolean) }
        : { [field]: text };
    if (field === "subjects" ? !patch.subjects?.length : !text) return setError("Please fill this in first.");
    setBusy(true);
    try {
      await saveMyStudentProfile({ ...profile, ...patch });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save your profile.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <label className="block">
        <span className="ac-section">{PROFILE_LABEL[field]}</span>
        {field === "goals" ? (
          <textarea value={value} onChange={(e) => setValue(e.target.value)} rows={3} maxLength={2000} className={fieldClass} style={fieldStyle} />
        ) : (
          <input
            type={field === "phone" ? "tel" : "text"}
            autoComplete={field === "phone" ? "tel" : undefined}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            maxLength={field === "phone" ? 32 : 400}
            className={fieldClass}
            style={fieldStyle}
          />
        )}
      </label>
      {error && (
        <div className="mt-3">
          <InlineError>{error}</InlineError>
        </div>
      )}
      <button type="submit" disabled={busy} {...studentButton("primary", "mt-3")}>
        {busy ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
