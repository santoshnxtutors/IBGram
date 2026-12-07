"use client";

import { useActionState } from "react";

import { InlineError, Panel, Toast, studentButton } from "@/components/student";
import { LANGUAGES } from "@/lib/student/languages";

import { setPreferredLanguage, type PreferenceResult } from "../preferences-actions";

/** The account's language (phase14). English is the default and the fallback. */
export function LanguageForm({ migrated, current }: { migrated: boolean; current: string }) {
  const [result, submit, pending] = useActionState<PreferenceResult | null, FormData>(
    (previous, formData) => setPreferredLanguage(previous, formData),
    null,
  );

  return (
    <Panel className="px-4 py-4">
      {migrated ? (
        <form action={submit} className="flex min-w-0 flex-col gap-3">
          <label htmlFor="preferred-language" className="font-semibold" style={{ color: "var(--ac-ink)" }}>
            Language
          </label>
          <select
            id="preferred-language"
            name="language"
            defaultValue={current}
            className="min-h-11 w-full max-w-sm rounded-[var(--ac-radius-sm)] border px-3 outline-none focus:border-[var(--ac-azure-500)]"
            style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
          >
            {LANGUAGES.map((row) => (
              <option key={row.code} value={row.code}>
                {row.label}
              </option>
            ))}
          </select>
          <p className="max-w-[58ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            Emails and this dashboard are in English today. Your choice is kept, so emails switch to it as soon as
            they are available in that language.
          </p>
          <div>
            <button type="submit" disabled={pending} {...studentButton("ghost")}>
              {pending ? "Saving…" : "Save language"}
            </button>
          </div>
        </form>
      ) : (
        <p style={{ color: "var(--ac-ink-2)" }}>Choosing a language is not switched on here yet.</p>
      )}
      {result && !result.ok && <InlineError className="mt-3">{result.error}</InlineError>}
      {result?.ok && <Toast message={result.message} tone="ok" />}
    </Panel>
  );
}
