"use client";

import { useState } from "react";
import Link from "next/link";
import { GraduationCap } from "lucide-react";

import { practiceKey, practiceMarks, PRACTICE_MINUTES, type PracticeMinutes } from "@/lib/resources/practice-paper";
import { paperRules, type CourseLabels } from "@/lib/resources/programme";
import type { Dashboard } from "@/lib/resources/suite-dashboard";
import type { PaperKey } from "@/lib/resources/types";

import { button, Eyebrow, Panel } from "./parts";

const chip = (on: boolean) => `rounded-full px-3 py-1 text-sm font-semibold ${on ? "bg-[#0f2350] text-white" : "bg-white text-[#41506b] ring-1 ring-[#e3eaf3]"}`;

/**
 * "Make a practice paper": one criterion (MYP) or one paper (DP), 30 or 60 minutes, the whole course
 * or one area. It opens in the exam room; the questions are chosen there, when the clock starts.
 */
export function PracticeMaker({ dash, examPath, labels }: { dash: Dashboard; examPath: string; labels: CourseLabels }) {
  const choices = labels.dp
    ? labels.papers.map((p) => ({ key: p as string, name: paperRules(dash.course, p).name, about: paperRules(dash.course, p).style }))
    : labels.objectives.map((o) => ({ key: o.key, name: `Criterion ${o.key}`, about: o.name }));
  // Opens on the weakest measured criterion: the one worth the practice.
  const weakest = labels.dp ? null : [...dash.criteria].filter((c) => c.max > 0).sort((a, b) => a.got / a.max - b.got / b.max)[0]?.key;
  const [focus, setFocus] = useState(weakest ?? choices[0]?.key ?? "A");
  const [minutes, setMinutes] = useState<PracticeMinutes>(30);
  const [area, setArea] = useState("");
  const { areas, running, recent } = dash.practice;
  if (areas.length === 0) return null;
  const chosen = choices.find((c) => c.key === focus);
  const marks = practiceMarks({ minutes, paper: labels.dp ? (focus as PaperKey) : null });

  return (
    <Panel className="flex flex-col gap-4 p-5 sm:p-6">
      <div>
        <Eyebrow>Make a practice paper</Eyebrow>
        <h2 className="mt-1 text-xl font-extrabold text-[#0b1530]">{labels.dp ? "One paper, as long as you have" : "One criterion, as long as you have"}</h2>
        <p className="max-w-2xl text-[#41506b]">
          Built from your question bank, new questions first, and sat in the exam room against the clock. Make as many as you like: each one is different.
        </p>
      </div>
      {running && (
        <p className="flex flex-wrap items-center gap-3 rounded-xl bg-[#fff4e5] px-4 py-3 text-[#8a4b00]">
          <span className="min-w-0 flex-1 font-semibold">{running.title} is still running. The clock has not stopped.</span>
          <Link href={`${examPath}/${running.key}/`} className={button.navy}>
            Return to it
          </Link>
        </p>
      )}
      <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
        <div>
          <p className="mb-1.5 text-sm font-semibold text-[#0b1530]">{labels.dp ? "Paper" : "Criterion"}</p>
          <div role="group" aria-label={labels.dp ? "Practice paper: which paper" : "Practice paper: which criterion"} className="flex flex-wrap gap-1.5">
            {choices.map((c) => (
              <button key={c.key} type="button" aria-pressed={focus === c.key} title={c.about} onClick={() => setFocus(c.key)} className={chip(focus === c.key)}>
                {c.name}
              </button>
            ))}
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-semibold text-[#0b1530]">Length</p>
          <div role="group" aria-label="Practice paper: length" className="flex gap-1.5">
            {PRACTICE_MINUTES.map((m) => (
              <button key={m} type="button" aria-pressed={minutes === m} onClick={() => setMinutes(m)} className={chip(minutes === m)}>
                {m} min
              </button>
            ))}
          </div>
        </div>
        <label className="text-sm font-semibold text-[#0b1530]">
          Topics
          <select value={area} onChange={(e) => setArea(e.target.value)} className="mt-1.5 block rounded-lg border border-[#cbd5e3] bg-white px-2.5 py-1.5 font-normal text-[#0b1530]">
            <option value="">The whole course</option>
            {areas.map((a) => (
              <option key={a.slug} value={a.slug}>
                {a.title}
              </option>
            ))}
          </select>
        </label>
        <Link href={`${examPath}/${practiceKey({ minutes, area: area || null, focus })}/`} className={button.primary}>
          <GraduationCap aria-hidden className="size-4" /> Open the paper
        </Link>
      </div>
      <p className="text-sm text-[#5d6b85]">{`${chosen ? `${chosen.name}: ${chosen.about}. ` : ""}About ${marks} marks. The clock starts only when you press Begin.`}</p>
      {recent.length > 0 && (
        <ul aria-label="Your last practice papers" className="flex flex-col divide-y divide-[#eef2f8] border-t border-[#eef2f8] text-sm">
          {recent.map((r) => (
            <li key={`${r.key}-${r.at}`} className="flex justify-between gap-3 py-2">
              <span className="text-[#0b1530]">{r.title}</span>
              <span className="font-mono text-[#41506b]">{`${r.score}/${r.max}`}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
