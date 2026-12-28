import { evaluate, parse } from "@/lib/studio/maths";

import { diagramErrors } from "./diagram";
import { readout, withParams, type Play } from "./room-graph";
import { plainText, renderInline, renderRich, texErrors } from "./rich";

/**
 * The Concept Room: one topic taught, step by step, beside its question bank.
 * A room is a list of sections in reading order; each may name the bank skills
 * it teaches (so a wrong answer can point back to it) and the mastery family
 * that drills it. Text is the same rich text as a question (rich.ts).
 *
 * Pure: the import script, the server and the tests share it.
 */

export type Step = { do: string; why?: string; blank?: boolean };

type Base = { id: string; title: string; extended?: boolean; skills?: string[]; drill?: string };
export type RoomSection = Base &
  (
    | { kind: "idea" | "deeper"; text: string; play?: Play }
    | { kind: "formulas"; items: { name: string; tex: string; when: string; booklet?: boolean }[] }
    /** `finish`: the steps marked `blank` are the student's to do before they are shown. */
    | { kind: "example" | "finish"; stem: string; steps: Step[] }
    | { kind: "exam"; items: { ask: string; win: string }[] }
    | { kind: "mistakes"; items: { wrong: string; fix: string }[] }
    | { kind: "recall"; items: { q: string; a: string }[] }
  );

export type Room = { title: string; minutes: number; big: string; sections: RoomSection[] };

export const ROOM_KINDS = ["idea", "deeper", "formulas", "example", "finish", "exam", "mistakes", "recall"] as const;
/** A trial reads the opening of every room; the rest opens with the course. */
export const TRIAL_SECTIONS = 2;

const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

function playErrors(play: Play): string[] {
  const out: string[] = [];
  const start = Object.fromEntries((play.params ?? []).map((p) => [p.name, p.value]));
  for (const p of play.params ?? []) {
    if (!/^[a-df-wyz]$/.test(p.name)) out.push(`param "${p.name}" must be one letter, not x or e`);
    if (!(p.min < p.max && p.step > 0 && p.value >= p.min && p.value <= p.max)) out.push(`param "${p.name}" has a bad range`);
  }
  try {
    evaluate(parse(withParams(play.fn, start)), 1);
    for (const r of play.readouts ?? []) readout(r.value, start);
  } catch (error) {
    out.push(`graph: ${error instanceof Error ? error.message : "cannot be drawn"}`);
  }
  if (!isText(play.task)) out.push("graph needs a task");
  return out;
}

/** Every rich text of a section, for checking. */
function textsOf(s: RoomSection): string[] {
  switch (s.kind) {
    case "idea":
    case "deeper":
      return [s.text];
    case "formulas":
      return s.items.flatMap((i) => [`$${i.tex}$`, i.when]);
    case "example":
    case "finish":
      return [s.stem, ...s.steps.flatMap((x) => [x.do, x.why ?? "-"])];
    case "exam":
      return s.items.flatMap((i) => [i.ask, i.win]);
    case "mistakes":
      return s.items.flatMap((i) => [i.wrong, i.fix]);
    case "recall":
      return s.items.flatMap((i) => [i.q, i.a]);
  }
}

/** What is wrong with a room, in plain words; empty when it can go in. */
export function roomErrors(room: Room): string[] {
  const out: string[] = [];
  if (!isText(room?.title) || !isText(room?.big) || !(room?.minutes > 0)) out.push("a room needs a title, a big idea and minutes");
  if (!Array.isArray(room?.sections) || room.sections.length === 0) return [...out, "a room needs sections"];
  const ids = new Set<string>();
  for (const s of room.sections) {
    const say = (m: string) => out.push(`${s.id}: ${m}`);
    if (!/^[a-z0-9-]+$/.test(s.id ?? "") || ids.has(s.id)) say("needs its own id");
    ids.add(s.id);
    if (!isText(s.title)) say("needs a title");
    if (!(ROOM_KINDS as readonly string[]).includes(s.kind)) {
      say(`unknown kind "${s.kind}"`);
      continue;
    }
    if (textsOf(s).some((t) => !isText(t))) say("has an empty text");
    for (const t of textsOf(s)) for (const e of [...texErrors(t ?? ""), ...diagramErrors(t ?? "")]) say(e);
    if (s.kind === "finish" && !s.steps.some((x) => x.blank)) say("leaves nothing to finish");
    if ((s.kind === "idea" || s.kind === "deeper") && s.play) playErrors(s.play).forEach(say);
  }
  return out;
}

export type ViewSection = Pick<Base, "id" | "title" | "extended" | "drill" | "skills"> & {
  kind: RoomSection["kind"];
  html?: string;
  play?: Play;
  /** One shape for every list: what is shown (`a`), what follows or is hidden (`b`). */
  items?: { a: string; b: string | null; tag?: string; blank?: boolean }[];
};
export type ViewRoom = { title: string; minutes: number; big: string; sections: ViewSection[]; more: number };

function viewSection(s: RoomSection): ViewSection {
  const base: ViewSection = { id: s.id, title: s.title, kind: s.kind, extended: !!s.extended, drill: s.drill, skills: s.skills };
  switch (s.kind) {
    case "idea":
    case "deeper":
      return { ...base, html: renderRich(s.text), play: s.play };
    case "formulas":
      return {
        ...base,
        items: s.items.map((i) => ({
          a: `<p><strong>${renderInline(i.name)}</strong></p>${renderRich(`$$${i.tex}$$`)}`,
          b: renderRich(i.when),
          tag: i.booklet === undefined ? undefined : i.booklet ? "In the formula booklet" : "Learn it: not in the booklet",
        })),
      };
    case "example":
    case "finish":
      return { ...base, html: renderRich(s.stem), items: s.steps.map((x) => ({ a: renderRich(x.do), b: x.why ? renderRich(x.why) : null, blank: s.kind === "finish" && !!x.blank })) };
    case "exam":
      return { ...base, items: s.items.map((i) => ({ a: renderRich(i.ask), b: renderRich(i.win) })) };
    case "mistakes":
      return { ...base, items: s.items.map((i) => ({ a: renderRich(i.wrong), b: renderRich(i.fix) })) };
    case "recall":
      return { ...base, items: s.items.map((i) => ({ a: renderRich(i.q), b: renderRich(i.a) })) };
  }
}

/** The room as this learner may read it: no Extended / HL sections for a lower tier, the opening only for a trial. */
export function toViewRoom(room: Room, { extended, trial }: { extended: boolean; trial: boolean }): ViewRoom {
  const open = room.sections.filter((s) => extended || !s.extended);
  const shown = trial ? open.slice(0, TRIAL_SECTIONS) : open;
  return { title: room.title, minutes: room.minutes, big: plainText(room.big), sections: shown.map(viewSection), more: open.length - shown.length };
}

/** For each bank skill, the section that teaches it: a wrong answer links there. */
export function sectionsBySkill(room: Room, extended: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of room.sections) if (extended || !s.extended) for (const k of s.skills ?? []) out[k] ??= s.id;
  return out;
}
