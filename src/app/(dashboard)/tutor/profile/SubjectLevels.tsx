"use client";

import { tutorField } from "@/components/tutor/chrome";

/**
 * The level beside each subject the tutor picked.
 *
 * Free text with suggestions rather than a fixed list: "HL", "SL" and "HL and
 * SL" cover most of the IB, but TOK, the MYP and Cambridge's Core / Extended /
 * AS / A Level all need their own words. Families filter on it, the public
 * profile shows it, and the completeness track counts a subject as done only
 * once it has one.
 */

const SUGGESTIONS = {
  IB: ["HL", "SL", "HL and SL", "MYP", "PYP", "Core"],
  IGCSE: ["Core", "Extended", "Core and Extended", "AS Level", "A Level"],
} as const;

const idPart = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");

export function SubjectLevels({
  curriculum,
  subjects,
  levels,
  onChange,
}: {
  curriculum: "IB" | "IGCSE";
  subjects: readonly string[];
  levels: Readonly<Record<string, string>>;
  onChange: (key: string, level: string) => void;
}) {
  if (subjects.length === 0) return null;
  const listId = `level-options-${curriculum.toLowerCase()}`;

  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="ac-section">Level for each subject</legend>
      <p className="text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
        Needed to publish. Type your own or pick a suggestion.
      </p>
      <datalist id={listId}>
        {SUGGESTIONS[curriculum].map((option) => (
          <option key={option} value={option} />
        ))}
      </datalist>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {subjects.map((name) => {
          const key = `${curriculum}:${name}`;
          const id = `level-${curriculum.toLowerCase()}-${idPart(name)}`;
          return (
            <div key={key} className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={id} className="text-[14px] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
                {name}
              </label>
              <input
                id={id}
                list={listId}
                value={levels[key] ?? ""}
                onChange={(event) => onChange(key, event.target.value)}
                placeholder={curriculum === "IB" ? "HL, SL or HL and SL" : "Core or Extended"}
                maxLength={40}
                {...tutorField()}
              />
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
