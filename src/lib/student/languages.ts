/**
 * The languages an account can choose (phase14 `User.preferredLanguage`).
 *
 * Stored and shown today. Email templates are English-only, so a choice other
 * than English is recorded for the day they are translated and the page says
 * so rather than pretending otherwise.
 */
export const LANGUAGES = [
  { code: "en", label: "English" },
  { code: "hi", label: "हिन्दी (Hindi)" },
  { code: "ar", label: "العربية (Arabic)" },
  { code: "fr", label: "Français (French)" },
  { code: "es", label: "Español (Spanish)" },
  { code: "de", label: "Deutsch (German)" },
  { code: "zh", label: "中文 (Chinese)" },
  { code: "ja", label: "日本語 (Japanese)" },
] as const;

export type LanguageCode = (typeof LANGUAGES)[number]["code"];

export const LANGUAGE_CODES = LANGUAGES.map((row) => row.code) as [LanguageCode, ...LanguageCode[]];

/** What the page prints for a stored code; unknown codes read as English. */
export function languageLabel(code: string | null | undefined): string {
  return LANGUAGES.find((row) => row.code === code)?.label ?? "English";
}
