import { evaluate, parse } from "@/lib/studio/maths";

import { type ConceptMap, type SectionIndex, termWriter } from "./concept-map";
import { type DeepPage, KEEP, pageErrors, pageTexts, viewPage } from "./deep-pages";
import { diagramErrors, replaceDiagrams } from "./diagram";
import { readout, valueOf, withParams, type Play } from "./room-graph";
import { type Lab, labErrors } from "./lab";
import { isPattern } from "./patterns";
import { plainText, renderRich, texErrors } from "./rich";
import { NOTE } from "./writing";

/**
 * The Concept Room: one topic taught, step by step, beside its question bank.
 * A room is a list of sections in reading order; each may name the bank skills
 * it teaches (so a wrong answer can point back to it) and the mastery family
 * that drills it. Text is the same rich text as a question (rich.ts).
 *
 * Pure: the import script, the server and the tests share it.
 */

export type Step = { do: string; why?: string; blank?: boolean };

/**
 * One question type of the exam, taught whole: how to know it, the plan, a model answer with its marks,
 * what changes when the question changes, and one to do alone. The question is ours; only the type is the exam's.
 * `pattern` names the type of our own questions (patterns.ts), so the part can open real ones.
 */
export type ExamType = {
  pattern: string[];
  /** The words that give it away, for the list of types. */
  clue: string;
  /** What it is marked on: "Criterion A". */
  for: string;
  marks: number;
  spot: string;
  plan: string[];
  stem: string;
  /** `see`: the section that teaches the idea this line uses. */
  /** `code`: the marks as a mark scheme writes them, "M1", "M1 A1", or "A1 AG" where the answer was given. */
  steps: { do: string; why: string; marks?: number; code?: string; see?: string }[];
  trap: string;
  twists: { change: string; then: string }[];
  yours: { q: string; a: string };
  /** A well-known problem: the name people know it by. */
  famous?: string;
  play?: Play;
};

/** A quick check inside the reading: every option says why it is right, or what went wrong to get there. */
export type Check = { q: string; options: { t: string; say: string; right?: boolean }[] };

/**
 * One idea understood three ways, on the same example: a picture, the reason, the numbers.
 * `same` joins them: it says where one thing appears in all three.
 */
export type ThreeWays = { see: string; why: string; numbers: string; same: string };
const WAYS = ["see", "why", "numbers", "same"] as const;

/**
 * `stage` opens a new part of the room ("Understand", "Do") and holds until the next one.
 * `pages`: the same idea deeper and deeper, in the box of the three ways, which is always its first page.
 * `easy`: an idea's text again in fewer, simpler words. `deep`: read after the text, by those who want the reasons and more examples.
 */
type Base = { id: string; title: string; extended?: boolean; skills?: string[]; drill?: string; stage?: string; check?: Check[]; three?: ThreeWays; pages?: DeepPage[]; easy?: string; deep?: string };
export type RoomSection = Base &
  (
    /** The whole idea before any detail: what it is, how it goes (`flow`, a few short steps) and the one point to keep. */
    | { kind: "start"; what: string; how: string; flow: string[]; point: string }
    /** `ready`: what the student must already know, tested by its checks. */
    | { kind: "idea" | "deeper" | "ready"; text: string; play?: Play; lab?: Lab }
    /** A problem to try before it is taught; then what students often do, and what each try shows. */
    | { kind: "try"; stem: string; tries: { did: string; shows: string }[]; now: string }
    /** One problem solved two or three ways, side by side; `which` says when each is the better choice. */
    | { kind: "compare"; stem: string; ways: { name: string; steps: string[] }[]; which: string }
    /** Wrong working: the student finds the line where it goes wrong (`wrong` counts from 0). */
    | { kind: "spot"; stem: string; lines: string[]; wrong: number; why: string; right: string }
    /** Where the maths holds, and where it breaks and why. */
    | { kind: "limits"; works: string[]; breaks: { what: string; why: string }[] }
    | { kind: "formulas"; items: { name: string; tex: string; when: string; booklet?: boolean }[] }
    /** `finish`: the steps marked `blank` are the student's to do before they are shown. */
    | { kind: "example" | "finish"; stem: string; steps: Step[] }
    /** The list of question types: drawn from the "type" sections, so it is never out of step with them. */
    | { kind: "types"; text: string }
    | ({ kind: "type" } & ExamType)
    | { kind: "exam"; items: { ask: string; win: string }[] }
    | { kind: "mistakes"; items: { wrong: string; fix: string }[] }
    | { kind: "recall"; items: { q: string; a: string }[] }
  );

export type Room = { title: string; minutes: number; big: string; sections: RoomSection[] };

export const ROOM_KINDS = ["start", "try", "ready", "compare", "spot", "limits", "idea", "deeper", "formulas", "example", "finish", "types", "type", "exam", "mistakes", "recall"] as const;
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
    for (const fn of [play.fn, play.fn2]) if (fn) evaluate(parse(withParams(fn, start)), 1);
    const corners = [...(play.points ?? []), ...(play.circles ?? []), ...(play.shapes ?? []).flatMap((s) => s.at)];
    for (const c of corners) for (const v of c) if (!Number.isFinite(valueOf(v, start))) out.push(`graph: "${v}" has no value at the start`);
    for (const r of play.readouts ?? []) readout(r.value, start);
  } catch (error) {
    out.push(`graph: ${error instanceof Error ? error.message : "cannot be drawn"}`);
  }
  if (!play.fn && !play.shapes?.length && !play.circles?.length) out.push("graph has nothing to draw");
  if (play.shapes?.some((s) => s.at.length < 2)) out.push("graph: a shape needs two corners or more");
  if (play.names && play.names.length !== (play.points ?? []).length) out.push("graph: one name for each point");
  if (!isText(play.task)) out.push("graph needs a task");
  return out;
}

/** Every rich text of a section, for checking. */
export function textsOf(s: RoomSection): string[] {
  return [...ownTexts(s), ...(s.three ? WAYS.map((k) => s.three?.[k] ?? "") : []), ...(s.pages ?? []).flatMap(pageTexts), ...[s.easy, s.deep].filter((t) => t !== undefined), ...(s.check ?? []).flatMap((c) => [c.q, ...c.options.flatMap((o) => [o.t, o.say])])];
}

function ownTexts(s: RoomSection): string[] {
  switch (s.kind) {
    case "start":
      return [s.what, s.how, ...s.flow, s.point];
    case "limits":
      return [...s.works, ...s.breaks.flatMap((b) => [b.what, b.why])];
    case "idea":
    case "deeper":
    case "ready":
    case "types":
      return [s.text];
    case "type":
      return [s.clue, s.for, s.spot, ...s.plan, s.stem, ...s.steps.flatMap((x) => [x.do, x.why]), s.trap, ...s.twists.flatMap((t) => [t.change, t.then]), s.yours.q, s.yours.a, ...(s.famous === undefined ? [] : [s.famous])];
    case "try":
      return [s.stem, ...s.tries.flatMap((t) => [t.did, t.shows]), s.now];
    case "compare":
      return [s.stem, ...s.ways.flatMap((w) => [w.name, ...w.steps]), s.which];
    case "spot":
      return [s.stem, ...s.lines, s.why, s.right];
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
    if (s.easy !== undefined && s.kind !== "idea" && s.kind !== "deeper") say("only an idea has a simpler text");
    if (s.three !== undefined && s.kind !== "idea" && s.kind !== "deeper") say("only an idea is explained three ways");
    if (s.pages && !s.three) say("deeper pages follow the three ways");
    pageErrors(s.pages ?? []).forEach(say);
    if (s.kind === "finish" && !s.steps.some((x) => x.blank)) say("leaves nothing to finish");
    if (s.kind === "compare" && s.ways.length !== 2 && s.ways.length !== 3) say("compares two or three ways");
    if (s.kind === "spot" && !s.lines[s.wrong]) say("names no wrong line");
    for (const c of s.check ?? []) if (c.options.length < 3 || c.options.filter((o) => o.right).length !== 1) say(`check "${c.q.slice(0, 40)}" needs three options or more, one of them right`);
    if ((s.kind === "idea" || s.kind === "deeper" || s.kind === "type") && s.play) playErrors(s.play).forEach(say);
    if ((s.kind === "idea" || s.kind === "deeper") && s.lab) labErrors(s.lab).forEach(say);
    if (s.kind === "type") {
      for (const p of s.pattern) if (!isPattern(p)) say(`no question type "${p}"`);
      const given = s.steps.reduce((n, x) => n + (x.marks ?? 0), 0);
      if (given !== s.marks) say(`the lines give ${given} marks, the question ${s.marks}`);
      for (const x of s.steps) {
        if (x.code === undefined) continue;
        const parts = x.code.split(" ");
        if (!parts.every((c) => /^([MAR][1-9]|AG)$/.test(c))) say(`"${x.code}" is not a mark code`);
        else if (parts.reduce((n, c) => n + (c === "AG" ? 0 : Number(c[1])), 0) !== (x.marks ?? 0)) say(`"${x.code}" does not give ${x.marks ?? 0} marks`);
      }
      for (const x of s.steps) if (x.see && !room.sections.some((o) => o.id === x.see)) say(`no section "${x.see}"`);
      if (s.plan.length < 2 || s.twists.length < 2) say("needs a plan and two changes or more");
    }
  }
  if (room.sections.some((s) => s.kind === "type") !== room.sections.some((s) => s.kind === "types")) out.push("question types need their list, and the list needs types");
  return out;
}

export type ViewSection = Pick<Base, "id" | "title" | "extended" | "drill" | "skills"> & {
  kind: RoomSection["kind"];
  html?: string;
  play?: Play;
  lab?: Lab;
  /** "start" only: how it goes, and the point to keep. */
  how?: string;
  point?: string;
  /** One shape for every list: what is shown (`a`), what follows or is hidden (`b`). */
  items?: { a: string; b: string | null; tag?: string; blank?: boolean }[];
  stage?: string;
  check?: { q: string; options: { a: string; b: string; right: boolean }[] }[];
  /** "compare" only. */
  ways?: { name: string; steps: string[] }[];
  /** "spot" only: the line that goes wrong. */
  wrong?: number;
  /** "type" only: rich texts as HTML. `ours`: how many of our questions of this type this learner holds. */
  type?: Omit<ExamType, "pattern" | "stem" | "play"> & { ours?: number };
  /** The same idea in simpler words, and what to read after it to go further. */
  easy?: string;
  deep?: string;
  three?: ThreeWays;
  /** Texts as HTML. */
  pages?: DeepPage[];
};
export type ViewRoom = { title: string; minutes: number; big: string; sections: ViewSection[]; more: number };

type Write = (text: string, seen: Set<string>) => string;

function viewSection(s: RoomSection, write: Write): ViewSection {
  const base: ViewSection = { id: s.id, title: s.title, kind: s.kind, extended: !!s.extended, drill: s.drill, skills: s.skills };
  // Each part explains a word once, at its first use there.
  const seen = new Set<string>();
  const w = (text: string) => write(text, seen);
  if (s.stage) base.stage = s.stage;
  // An option is a button, so no word inside it may be one too.
  const checked = (view: ViewSection): ViewSection => (s.check ? { ...view, check: s.check.map((c) => ({ q: w(c.q), options: c.options.map((o) => ({ a: renderRich(o.t), b: w(o.say), right: !!o.right })) })) } : view);
  // The simple text is read instead of the full one, so it explains its words afresh; the deep one is read after it.
  // The three ways stand above the text, so they explain a word first.
  const three = s.three && { see: w(s.three.see), why: w(s.three.why), numbers: w(s.three.numbers), same: w(s.three.same) };
  // The text below explains its words whether the deeper pages were opened or not.
  const inPages = new Set(seen);
  const pages = s.pages?.map((p) => viewPage(p, (text) => write(text, inPages)));
  const view = ownView(s, base, w);
  return checked({ ...view, ...(three && { three }), ...(pages && { pages }), ...(s.easy && { easy: write(s.easy, new Set()) }), ...(s.deep && { deep: w(s.deep) }) });
}

function ownView(s: RoomSection, base: ViewSection, w: (text: string) => string): ViewSection {
  switch (s.kind) {
    case "start":
      return { ...base, html: w(s.what), how: w(s.how), items: s.flow.map((f) => ({ a: w(f), b: null })), point: w(s.point) };
    case "limits":
      return { ...base, items: [...s.works.map((x) => ({ a: w(x), b: null })), ...s.breaks.map((x) => ({ a: w(x.what), b: w(x.why) }))] };
    case "idea":
    case "deeper":
    case "ready":
      return { ...base, html: w(s.text), play: s.play, ...(s.lab && { lab: s.lab }) };
    case "types":
      return { ...base, html: w(s.text) };
    case "type":
      return {
        ...base,
        html: w(s.stem),
        play: s.play,
        type: {
          clue: renderRich(s.clue),
          for: plainText(s.for),
          marks: s.marks,
          spot: w(s.spot),
          plan: s.plan.map(w),
          steps: s.steps.map((x) => ({ ...x, do: w(x.do), why: w(x.why) })),
          trap: w(s.trap),
          twists: s.twists.map((t) => ({ change: w(t.change), then: w(t.then) })),
          yours: { q: w(s.yours.q), a: w(s.yours.a) },
          ...(s.famous && { famous: plainText(s.famous) }),
        },
      };
    case "try":
      return { ...base, html: w(s.stem), items: s.tries.map((t) => ({ a: w(t.did), b: w(t.shows) })), point: w(s.now) };
    case "compare":
      return { ...base, html: w(s.stem), ways: s.ways.map((x) => ({ name: plainText(x.name), steps: x.steps.map(w) })), point: w(s.which) };
    case "spot":
      return { ...base, html: w(s.stem), items: s.lines.map((l) => ({ a: renderRich(l), b: null })), wrong: s.wrong, how: w(s.why), point: w(s.right) };
    case "formulas":
      return {
        ...base,
        items: s.items.map((i) => ({
          a: `${w(`**${i.name}**`)}${renderRich(`$$${i.tex}$$`)}`,
          b: w(i.when),
          tag: i.booklet === undefined ? undefined : i.booklet ? "In the formula booklet" : "Learn it: not in the booklet",
        })),
      };
    case "example":
    case "finish":
      return { ...base, html: w(s.stem), items: s.steps.map((x) => ({ a: w(x.do), b: x.why ? w(x.why) : null, blank: s.kind === "finish" && !!x.blank })) };
    case "exam":
      return { ...base, items: s.items.map((i) => ({ a: w(i.ask), b: w(i.win) })) };
    case "mistakes":
      return { ...base, items: s.items.map((i) => ({ a: w(i.wrong), b: w(i.fix) })) };
    case "recall":
      return { ...base, items: s.items.map((i) => ({ a: w(i.q), b: w(i.a) })) };
  }
}

type Reader = { extended: boolean; trial: boolean };

/** The sections this learner may read: no Extended / HL ones for a lower tier, the opening only for a trial. */
export function openSections(room: Room, { extended, trial }: Reader): { shown: RoomSection[]; more: number } {
  const open = room.sections.filter((s) => extended || !s.extended);
  const shown = trial ? open.slice(0, TRIAL_SECTIONS) : open;
  return { shown, more: open.length - shown.length };
}

/** The room as this learner may read it. */
export function toViewRoom(room: Room, { map = null, topic, ...reader }: Reader & { map?: ConceptMap | null; topic?: string }): ViewRoom {
  const { shown, more } = openSections(room, reader);
  const write = termWriter(map, topic);
  return { title: room.title, minutes: room.minutes, big: plainText(room.big), sections: shown.map((s) => viewSection(s, write)), more };
}

/** What the course page needs to know about a room, with none of its text. */
export function indexOf(room: Room): SectionIndex[] {
  return room.sections.map(({ id, extended, skills, drill, ...s }) => ({ id, ...(extended && { extended }), ...(skills?.length && { skills }), ...(drill && { drill }), ...(s.kind === "type" && { pattern: s.pattern }) }));
}

/** For each question type, the section that shows how to solve it. */
export function sectionsByPattern(sections: readonly SectionIndex[], extended: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of sections) if (extended || !s.extended) for (const p of s.pattern ?? []) out[p] ??= s.id;
  return out;
}

/** For each bank skill, the section that teaches it: a wrong answer links there. */
export function sectionsBySkill(sections: readonly SectionIndex[], extended: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of sections) if (extended || !s.extended) for (const k of s.skills ?? []) out[k] ??= s.id;
  return out;
}

/** Every place in a section that takes writing, with what it asks (rich text, no pictures). Lists grow at the end, so a place keeps its writing. */
export function placesOf(s: RoomSection): Record<string, string | null> {
  const plain = (text: string) => replaceDiagrams(text, () => "").trim();
  const each = (asks: string[]) => Object.fromEntries(asks.map((q, i) => [String(i), plain(q)]));
  const asked = (): Record<string, string> => {
    switch (s.kind) {
      case "try":
        return { try: plain(s.stem) };
      case "compare":
        return { which: `${plain(s.stem)}\n\nWhich way would you choose here, and why?` };
      case "finish":
        return Object.fromEntries(s.steps.flatMap((x, i) => (x.blank ? [[`step-${i}`, `${plain(s.stem)}\n\n**Step ${i + 1}**`]] : [])));
      case "mistakes":
        return each(s.items.map((i) => i.wrong));
      case "recall":
        return each(s.items.map((i) => i.q));
      case "type":
        return { model: plain(s.stem), yours: plain(s.yours.q) };
      default:
        return {};
    }
  };
  const keep = s.pages?.find((p) => p.keep)?.keep;
  return { [NOTE]: null, ...asked(), ...(keep && { [KEEP]: plain(keep.ask) }) };
}
