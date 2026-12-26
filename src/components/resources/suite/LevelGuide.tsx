"use client";

import { useId, useState } from "react";

import { nextBand, RUBRIC_BANDS, rubricFor } from "@/lib/resources/criterion-rubric";
import { GRADE_EVIDENCE_MARKS, levelFor } from "@/lib/resources/marking";
import type { SubjectProfile } from "@/lib/resources/subjects";

import { CRITERION_COLOUR, CRITERION_TINT } from "./parts";

export type LevelRow = { key: string; name: string; got: number; max: number };

/**
 * MYP: what the levels of a criterion mean, where the student is, and what to do to reach the next band.
 * One button per criterion; one opens at a time. `openOn` is the criterion shown first.
 */
export function LevelGuide({ rows, profile, openOn = null, title = "What the levels mean, and how to move up" }: { rows: LevelRow[]; profile: SubjectProfile; openOn?: string | null; title?: string }) {
  const [open, setOpen] = useState<string | null>(openOn);
  const id = useId();
  const row = rows.find((r) => r.key === open) ?? null;
  const rubric = row ? rubricFor(profile, row.key) : null;
  const at = row ? levelFor(row.got, row.max) : null;
  const next = at ? nextBand(at.band) : null;
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-sm font-semibold text-[#0b1530]">{title}</p>
        <div role="group" aria-label="Levels by criterion" className="flex flex-wrap gap-1.5">
          {rows.map((r) => {
            const on = r.key === open;
            return (
              <button
                key={r.key}
                type="button"
                aria-expanded={on}
                aria-controls={id}
                title={r.name}
                onClick={() => setOpen(on ? null : r.key)}
                className="rounded-full px-3 py-1 text-sm font-semibold ring-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1c47a8]"
                style={on ? { background: CRITERION_COLOUR[r.key], color: "#fff", ["--tw-ring-color" as string]: CRITERION_COLOUR[r.key] } : { background: CRITERION_TINT[r.key], color: CRITERION_COLOUR[r.key], ["--tw-ring-color" as string]: "transparent" }}
              >
                Criterion {r.key}
              </button>
            );
          })}
        </div>
      </div>
      <div id={id} hidden={!rubric}>
        {row && rubric && (
          <div className="mt-3 rounded-2xl border border-[#e3eaf3] bg-white p-4 sm:p-5">
            <p className="font-bold text-[#0b1530]">
              {row.key}: {row.name}
            </p>
            <p className="text-sm text-[#41506b]">{rubric.about}</p>
            <ol className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {RUBRIC_BANDS.map((band) => {
                const here = at?.band === band;
                return (
                  <li
                    key={band}
                    aria-current={here ? "true" : undefined}
                    className="rounded-xl border p-3"
                    style={here ? { borderColor: CRITERION_COLOUR[row.key], background: CRITERION_TINT[row.key] } : { borderColor: "#e3eaf3" }}
                  >
                    <p className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-mono text-sm font-bold text-[#0b1530]">{band}</span>
                      {here && (
                        <span className="text-xs font-bold" style={{ color: CRITERION_COLOUR[row.key] }}>
                          You are about here
                        </span>
                      )}
                    </p>
                    <p className="mt-1 text-sm leading-snug text-[#41506b]">{rubric.bands[band]}</p>
                  </li>
                );
              })}
            </ol>
            <p className="mt-3 text-[#0b1530]">
              <span className="font-bold">{at ? (next ? `To reach ${next}: ` : "To stay at the top: ") : "A good first step: "}</span>
              {rubric.next[at?.band ?? "0"]}
            </p>
            {at && row.max < GRADE_EVIDENCE_MARKS && (
              <p className="mt-1 text-sm text-[#8a4b00]">{`This comes from only ${row.max} ${row.max === 1 ? "mark" : "marks"} of work, so take it as a first hint.`}</p>
            )}
            <p className="mt-2 text-xs text-[#5d6b85]">A plain summary written by IBGram, not the IB&apos;s own wording. Your teacher marks with the official descriptors.</p>
          </div>
        )}
      </div>
    </div>
  );
}
