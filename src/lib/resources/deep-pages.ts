import { renderInline, renderRich } from "./rich";

/**
 * The deeper pages of one idea: the same front box, more pages behind the first. Each page is one small step
 * (feel it, test a guess, see why, keep it), and each belongs to a level: Simple stops after its pages,
 * Full after its own, In depth goes to the end. One path with three stops, never three paths.
 *
 * The words are data, like the rest of the note. The picture is code: `scene` names it (suite/scenes).
 * `[[name]]` in a text is a gap that the picture fills as it moves.
 *
 * Pure: the import script, the server and the tests share it.
 */
export const LEVELS = ["simple", "full", "deep"] as const;
export type Level = (typeof LEVELS)[number];

/** Every picture there is. The component's list is typed by this one, so a name here always has a picture. */
export const SCENES = [
  "plane-walk", "plane-address", "plane-shrink", "plane-address-why", "plane-freedom",
  "plane-tilt", "plane-spin", "plane-hold", "plane-shadow", "plane-stack",
  "plane-shop", "plane-intercepts", "plane-change", "plane-missing", "plane-coefficients", "plane-label",
  "plane-stool", "plane-row", "plane-abc", "plane-product", "plane-tripod",
  "plane-door", "plane-line-point", "plane-lie", "plane-hinge", "plane-book",
  "plane-height", "plane-unit", "plane-proof", "plane-lift",
] as const;
export type SceneName = (typeof SCENES)[number];

type Sets = Record<string, number>;
/** What the student moves. It stands under the picture, or with `beside` under the words. */
export type Control = { beside?: boolean } & (
  | { kind: "slide"; key: string; label: string; min: number; max: number; step: number; value: number; ends?: [string, string] }
  /** One of several: each sets some of the numbers. The first is the start. */
  | { kind: "choose"; options: { label: string; set: Sets }[] }
  /** Buttons that do something to the picture, by name. */
  | { kind: "press"; buttons: { label: string; does: string }[] }
  /** How many of a thing, with − and +. */
  | { kind: "count"; key: string; label: string; min: number; max: number; value: number }
  /** Numbers typed by the student. */
  | { kind: "type"; label: string; keys: string[] }
);

export type DeepPage = {
  name: string;
  level: Level;
  scene: SceneName;
  /** What the picture shows, for those who cannot see it. */
  alt: string;
  title: string;
  text?: string;
  /** The student says what will happen before the picture shows it; `then` is read after the guess. */
  guess?: { ask: string; options: string[]; then: string };
  controls?: Control[];
  /** What the picture measures. It stands under the picture, or with `readBeside` under the words. */
  read?: { label: string; value: string }[];
  readBeside?: boolean;
  /** The line that changes with the picture, by what the picture finds. */
  say?: Record<string, string>;
  /** Shown once they have seen it for themselves. */
  look?: string;
  more?: { title: string; text: string }[];
  /** A reason built by questions: each answer is opened by the student and leaves one line behind. */
  steps?: { q: string; a: string; line: string }[];
  end?: string;
  /** The last page: one sentence to keep, then the same in their own words. */
  keep?: { sentence: string; ask: string; ours: string };
};

/** The place of their own words: one in each idea, so what they wrote keeps its place when pages are added. */
export const KEEP = "keep";

const controlTexts = (c: Control): string[] => {
  switch (c.kind) {
    case "slide":
      return [c.label, ...(c.ends ?? [])];
    case "choose":
      return c.options.map((o) => o.label);
    case "press":
      return c.buttons.map((b) => b.label);
    default:
      return [c.label];
  }
};

/** Every rich text of a page, for checking. */
export const pageTexts = (p: DeepPage): string[] => [
  p.title,
  ...[p.text, p.look, p.end].filter((t) => t !== undefined),
  ...(p.guess ? [p.guess.ask, ...p.guess.options, p.guess.then] : []),
  ...(p.controls ?? []).flatMap(controlTexts),
  ...(p.read ?? []).flatMap((r) => [r.label, r.value]),
  ...Object.values(p.say ?? {}),
  ...(p.more ?? []).flatMap((m) => [m.title, m.text]),
  ...(p.steps ?? []).flatMap((s) => [s.q, s.a, s.line]),
  ...(p.keep ? [p.keep.sentence, p.keep.ask, p.keep.ours] : []),
];

/** What is wrong with the pages of one idea, in plain words. Their texts are checked with the rest of the note. */
export function pageErrors(pages: DeepPage[]): string[] {
  const out: string[] = [];
  let before = 0;
  pages.forEach((p, i) => {
    const say = (m: string) => out.push(`page ${i + 2} (${p.name}): ${m}`);
    if (!p.name?.trim() || !p.alt?.trim()) say("needs a name and what the picture shows");
    const level = LEVELS.indexOf(p.level);
    if (level < 0) say(`no level "${p.level}"`);
    else if (level < before) say("comes after a deeper page: the path goes Simple, Full, In depth");
    before = Math.max(before, level);
    if (!SCENES.includes(p.scene)) say(`no picture "${p.scene}"`);
    if (p.guess && p.guess.options.length < 2) say("a guess needs two options or more");
    if (!!p.steps?.length !== !!p.end) say("questions need an end, and an end needs questions");
    for (const t of pageTexts(p)) if (t?.match(/\$\$[\s\S]+?\$\$|\$[^$\n]+\$/g)?.some((m) => m.includes("[["))) say("a gap cannot stand inside maths");
    for (const c of p.controls ?? []) {
      if (c.kind === "slide" || c.kind === "count") {
        if (!(c.min < c.max && c.value >= c.min && c.value <= c.max)) say(`"${c.key}" has a bad range`);
      }
      if (c.kind === "slide" && !(c.step > 0)) say(`"${c.key}" has a bad step`);
      if (c.kind === "choose" && c.options.length < 2) say("a choice needs two options or more");
    }
  });
  if (pages.filter((p) => p.keep).length > 1) out.push("only one page keeps their own words");
  return out;
}

/** The same page with its texts as HTML. An option or a button holds no word to press, so those are written plain. */
export function viewPage(p: DeepPage, w: (text: string) => string): DeepPage {
  const control = (c: Control): Control => {
    switch (c.kind) {
      case "slide":
        return { ...c, label: renderInline(c.label), ...(c.ends && { ends: [renderInline(c.ends[0]), renderInline(c.ends[1])] as [string, string] }) };
      case "choose":
        return { ...c, options: c.options.map((o) => ({ ...o, label: renderInline(o.label) })) };
      case "press":
        return { ...c, buttons: c.buttons.map((b) => ({ ...b, label: renderInline(b.label) })) };
      default:
        return { ...c, label: renderInline(c.label) };
    }
  };
  return {
    ...p,
    title: renderInline(p.title),
    ...(p.text && { text: w(p.text) }),
    ...(p.guess && { guess: { ask: w(p.guess.ask), options: p.guess.options.map(renderInline), then: w(p.guess.then) } }),
    ...(p.controls && { controls: p.controls.map(control) }),
    ...(p.read && { read: p.read.map((r) => ({ label: renderInline(r.label), value: renderInline(r.value) })) }),
    ...(p.say && { say: Object.fromEntries(Object.entries(p.say).map(([k, t]) => [k, renderRich(t)])) }),
    ...(p.look && { look: w(p.look) }),
    ...(p.more && { more: p.more.map((m) => ({ title: renderInline(m.title), text: w(m.text) })) }),
    ...(p.steps && { steps: p.steps.map((s) => ({ q: w(s.q), a: w(s.a), line: renderInline(s.line) })) }),
    ...(p.end && { end: w(p.end) }),
    ...(p.keep && { keep: { sentence: renderInline(p.keep.sentence), ask: w(p.keep.ask), ours: w(p.keep.ours) } }),
  };
}
