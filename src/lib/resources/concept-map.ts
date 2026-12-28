import { renderRich, texErrors } from "./rich";

/**
 * The concept map: every idea once, with what it means, what it is built from and where it grows to.
 * One set of data does three jobs: the 3D path, the meaning of any word in a Concept Room, and the
 * way from an idea to its notes and questions.
 *
 * `needs` runs back and forward (what comes first / next); `up` is the same idea on a higher floor.
 * Pure: the import script, the server and the tests share it.
 */

export const FLOORS = ["Before MYP 4", "MYP Standard", "MYP Extended", "DP SL", "DP HL"] as const;

/** Where a course teaches the idea. `level` when that course has it on another floor (log laws: SL in AA, HL in AI). */
export type Place = { suite: string; topic: string; section?: string; level?: number };
/** A word that means this idea only in some topics: "tangent" is a ratio in one and a line in another. `in` is a topic path, or its beginning. */
export type LocalWord = { word: string; in: string };
export type Concept = { id: string; name: string; say: string; level: number; needs: string[]; up?: string[]; also?: string[]; local?: LocalWord[]; at?: Place[] };
export type ConceptMap = { concepts: Concept[] };

/** One room section as the index keeps it: enough to link to, none of its text. */
export type SectionIndex = { id: string; extended?: boolean; skills?: string[]; drill?: string; pattern?: string[] };

const byId = (map: ConceptMap) => new Map(map.concepts.map((c) => [c.id, c]));

/** What is wrong with a map, in plain words; empty when it can go in. */
export function mapErrors(map: ConceptMap): string[] {
  const out: string[] = [];
  const all = byId(map);
  const words = new Map<string, string>();
  for (const c of map.concepts) {
    const say = (m: string) => out.push(`${c.id}: ${m}`);
    if (!/^[a-z0-9-]+$/.test(c.id) || all.get(c.id) !== c) say("needs its own id");
    if (!c.name?.trim() || !c.say?.trim()) say("needs a name and a meaning");
    if (!FLOORS[c.level]) say("needs a floor from 0 to 4");
    texErrors(c.say ?? "").forEach(say);
    for (const n of c.needs) {
      const back = all.get(n);
      if (!back) say(`needs "${n}", which is not on the map`);
      else if (back.level > c.level) say(`needs "${n}", which is on a higher floor`);
    }
    for (const u of c.up ?? []) {
      const higher = all.get(u);
      if (!higher) say(`grows to "${u}", which is not on the map`);
      else if (higher.level <= c.level) say(`grows to "${u}", which is not on a higher floor`);
    }
    for (const w of [c.name, ...(c.also ?? [])].map((x) => x.toLowerCase())) {
      if (words.has(w) && words.get(w) !== c.id) say(`shares the word "${w}" with ${words.get(w)}`);
      words.set(w, c.id);
    }
    if (c.local?.some((l) => !l.word?.trim() || !l.in?.trim())) say("a local word needs the word and its topic");
  }
  // An idea that needs itself, round a loop, could never be started.
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): void => {
    if (state.get(id) === 2 || !all.has(id)) return;
    if (state.get(id) === 1) {
      out.push(`${id}: needs itself, round a loop`);
      return;
    }
    state.set(id, 1);
    all.get(id)!.needs.forEach(visit);
    state.set(id, 2);
  };
  for (const c of map.concepts) visit(c.id);
  return out;
}

/* ── Words in a text ───────────────────────────────────────────────── */

const OPEN = "\uE100";
const MID = "\uE101";
const CLOSE = "\uE102";
/** Maths and diagrams: never searched for words. */
const FIXED = /```[\s\S]*?```|\$\$[\s\S]+?\$\$|\$[^$]+?\$/g;
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Renders rich text with the first use of each known word made a button (`data-term`) that explains it. A span, not a button element: it must break and sit beside a full stop as text does. */
export function termWriter(map: ConceptMap | null, topic = "") {
  const words = new Map<string, string>();
  for (const c of map?.concepts ?? []) for (const w of [c.name, ...(c.also ?? [])]) words.set(w.toLowerCase(), c.id);
  // What a word means in this topic comes before what it means anywhere else.
  for (const c of map?.concepts ?? []) for (const l of c.local ?? []) if (topic.startsWith(l.in)) words.set(l.word.toLowerCase(), c.id);
  const list = [...words.keys()].sort((a, b) => b.length - a.length).map(literal);
  const find = list.length ? new RegExp(`(?<![\\w-])(?:${list.join("|")})(?![\\w-])`, "gi") : null;
  const mark = (text: string, seen: Set<string>) =>
    text.replace(find!, (word) => {
      const id = words.get(word.toLowerCase())!;
      if (seen.has(id)) return word;
      seen.add(id);
      return `${OPEN}${id}${MID}${word}${CLOSE}`;
    });
  /** `seen`: words already explained nearby; it grows as this text is written. */
  return (text: string, seen: Set<string>): string => {
    if (!find) return renderRich(text);
    let out = "";
    let at = 0;
    for (const m of text.matchAll(FIXED)) {
      out += mark(text.slice(at, m.index), seen) + m[0];
      at = (m.index ?? 0) + m[0].length;
    }
    return renderRich(out + mark(text.slice(at), seen)).replace(/\uE100([a-z0-9-]+)\uE101([^\uE102]*)\uE102/g, '<span role="button" tabindex="0" class="rs-term" data-term="$1">$2</span>');
  };
}

/* ── What one learner sees ─────────────────────────────────────────── */

/** Where the DP courses teach an idea: AA or AI, SL (floor 3) or HL (floor 4), and the syllabus number. */
export type Book = "AA" | "AI";
export type DpPlace = { book: Book; level: 3 | 4; ref: string };

export type ViewConcept = {
  id: string;
  name: string;
  level: number;
  /** Its meaning, drawn; null while a trial has not opened it. */
  say: string | null;
  needs: string[];
  next: string[];
  up: string[];
  down: string[];
  dp: DpPlace[];
  /** Where this learner can read it and practise it; null when their course does not hold it. */
  open: { topic: string; section: string | null; drill: string | null } | null;
};

type MapScope = {
  suite: string;
  extended: boolean;
  trial: boolean;
  /** The course's topics: is each for the higher tier only? */
  topics: ReadonlyMap<string, boolean>;
  rooms: ReadonlyMap<string, SectionIndex[]>;
  /** How many sections of a room a trial reads. */
  trialSections: number;
};

export function toViewMap(map: ConceptMap, scope: MapScope): ViewConcept[] {
  const write = termWriter(map);
  const next = new Map<string, string[]>();
  const down = new Map<string, string[]>();
  const add = (m: Map<string, string[]>, key: string, id: string) => m.set(key, [...(m.get(key) ?? []), id]);
  for (const c of map.concepts) {
    for (const n of c.needs) add(next, n, c.id);
    for (const u of c.up ?? []) add(down, u, c.id);
  }
  return map.concepts.map((c) => {
    const place = c.at?.find((p) => p.suite === scope.suite);
    const inCourse = !!place && scope.topics.has(place.topic) && (scope.extended || !scope.topics.get(place.topic));
    const readable = (scope.rooms.get(place?.topic ?? "") ?? []).filter((s) => scope.extended || !s.extended);
    const at = place?.section ? readable.findIndex((s) => s.id === place.section) : -1;
    // A section the learner's tier does not hold closes the idea too: its questions are of that tier.
    const closed = !inCourse || (!!place?.section && scope.rooms.has(place.topic) && at < 0);
    const early = at >= 0 && at < scope.trialSections;
    return {
      id: c.id,
      name: c.name,
      level: place?.level ?? c.level,
      say: scope.trial && !early ? null : write(c.say, new Set([c.id])),
      needs: c.needs,
      next: next.get(c.id) ?? [],
      up: c.up ?? [],
      down: down.get(c.id) ?? [],
      dp: dpPlaces(c),
      open: closed || !place ? null : { topic: place.topic, section: at >= 0 && (!scope.trial || early) ? readable[at].id : null, drill: at >= 0 ? (readable[at].drill ?? null) : null },
    };
  });
}

/** Read from the topic's own address: "…/ahl-3-12-vectors" in an AA suite is AA HL 3.12. */
const dpPlaces = (c: Concept): DpPlace[] =>
  (c.at ?? []).flatMap((p) => {
    const book = /^dp-maths-(aa|ai)/.exec(p.suite);
    const at = /\/(sl|ahl)-(\d+)-(\d+)-/.exec(p.topic);
    return book && at ? [{ book: book[1].toUpperCase() as Book, level: at[1] === "sl" ? (3 as const) : (4 as const), ref: `${at[2]}.${at[3]}` }] : [];
  });

/** "AA SL 1.7 · AI HL 1.9"; `short` leaves out what the floor already says: "AA + AI". */
export function dpLabel(c: ViewConcept, short = false): string {
  const same = c.dp.every((p) => p.level === c.level);
  return short && same ? c.dp.map((p) => p.book).join(" + ") : c.dp.map((p) => `${p.book} ${p.level === 3 ? "SL" : "HL"}${short ? "" : ` ${p.ref}`}`).join(" · ");
}

/**
 * The map as one DP course sees it: the DP floors keep only that course's ideas, each on the floor where that
 * course teaches it (laws of logarithms: SL in AA, HL in AI). `keep`: the idea being read, never taken away.
 */
export function onRoute(concepts: readonly ViewConcept[], book: Book | null, keep?: string): ViewConcept[] {
  if (!book) return [...concepts];
  const kept = concepts.flatMap((c) => {
    const at = c.dp.find((p) => p.book === book);
    if (c.level < 3) return [c];
    return at ? [{ ...c, level: at.level, dp: [at] }] : c.id === keep ? [c] : [];
  });
  const has = new Set(kept.map((c) => c.id));
  const only = (ids: string[]) => ids.filter((id) => has.has(id));
  return kept.map((c) => ({ ...c, needs: only(c.needs), next: only(c.next), up: only(c.up), down: only(c.down) }));
}

/** The longest way up to an idea, first step first: how it is built. */
export function trailTo(concepts: readonly ViewConcept[], id: string): string[] {
  const all = new Map(concepts.map((c) => [c.id, c]));
  const known = new Map<string, string[]>();
  const walk = (at: string, open: ReadonlySet<string>): string[] => {
    const hit = known.get(at);
    if (hit) return hit;
    const c = all.get(at);
    if (!c || open.has(at)) return [];
    const inside = new Set(open).add(at);
    const best = [...c.needs, ...c.down].map((n) => walk(n, inside)).reduce((a, b) => (b.length > a.length ? b : a), [] as string[]);
    const out = [...best, at];
    known.set(at, out);
    return out;
  };
  return walk(id, new Set());
}

/** How much there is on an idea and how much of it this student has done, from their own marks. */
export type Standing = { state: "strong" | "started" | "new"; total: number; tried: number; /** The share of the marks, when the questions are on this idea alone. */ share: number | null };
/** `key`: "sub" or "sub/ultra", as a section's `drill` names it. */
type Area = { key: string; total: number; tried: number; share: number; mastered: boolean };
type TopicProgress = { bank: { total: number; done: number }; mastery: { subtopics: (Area & { ultras: Area[] })[] } };

/** Null when the course holds no questions on it. The idea's own set is used when there is one; the whole topic's bank otherwise, which never counts as "strong". */
export function standingOf(c: ViewConcept, topics: ReadonlyMap<string, TopicProgress>): Standing | null {
  const topic = c.open && topics.get(c.open.topic);
  if (!topic) return null;
  const area = topic.mastery.subtopics.flatMap((s) => [s, ...s.ultras]).find((a) => a.key === c.open?.drill);
  if (area?.total) return { state: area.mastered ? "strong" : area.tried ? "started" : "new", total: area.total, tried: area.tried, share: area.tried ? area.share : null };
  return topic.bank.total ? { state: topic.bank.done ? "started" : "new", total: topic.bank.total, tried: topic.bank.done, share: null } : null;
}

/**
 * The nearest thing to look at before an idea: something it is built on that the student has not tried,
 * or whose own questions they are not strong in. Null when their marks show nothing of the kind.
 */
export function gapBefore(before: readonly ViewConcept[], topics: ReadonlyMap<string, TopicProgress>): ViewConcept | null {
  return (
    before.find((c) => {
      const s = standingOf(c, topics);
      return !!s && (s.state === "new" || (s.state === "started" && s.share !== null));
    }) ?? null
  );
}

export type Spot = { id: string; step: number; floor: number; lane: number };
const SIDE = { near: 4, far: 2 };

/** The idea in the middle, two steps back on the left, two forward on the right, the same idea above and below. `left`: direct neighbours that found no room. */
export function around(concepts: readonly ViewConcept[], id: string, steps = 2): { spots: Spot[]; links: { from: string; to: string; up: boolean; far?: boolean }[]; left: number } {
  const all = new Map(concepts.map((c) => [c.id, c]));
  const focus = all.get(id);
  if (!focus) return { spots: [], links: [], left: 0 };
  const step = new Map<string, number>([[id, 0]]);
  const put = (ids: readonly string[], n: number, most: number) => {
    let left = most;
    for (const x of ids) if (left > 0 && all.has(x) && !step.has(x)) {
      step.set(x, n);
      left -= 1;
    }
  };
  put([...focus.up, ...focus.down], 0, SIDE.near);
  put(focus.needs, -1, SIDE.near);
  put(focus.next, 1, SIDE.near);
  const left = new Set([...focus.up, ...focus.down, ...focus.needs, ...focus.next].filter((x) => all.has(x) && !step.has(x))).size;
  if (steps > 1) {
    put(focus.needs.flatMap((n) => all.get(n)?.needs ?? []), -2, SIDE.far);
    put(focus.next.flatMap((n) => all.get(n)?.next ?? []), 2, SIDE.far);
  }
  // A student below the DP always sees where the idea leads there: the nearest one on each DP floor.
  const far: { from: string; to: string; up: boolean; far: boolean }[] = [];
  if (focus.level < 3) {
    const seen = new Set([id]);
    const line = [id];
    const first = new Map<number, string>();
    for (const x of line) for (const n of [...all.get(x)!.up, ...all.get(x)!.next]) if (all.has(n) && !seen.has(n)) {
      seen.add(n);
      line.push(n);
      const level = all.get(n)!.level;
      if (level >= 3 && !first.has(level)) first.set(level, n);
    }
    const floors = new Set([...step.keys()].map((x) => all.get(x)!.level));
    for (const [level, x] of first) if (!floors.has(level)) {
      step.set(x, steps);
      const from = [...step.keys()].some((y) => y !== x && (all.get(x)!.needs.includes(y) || all.get(x)!.down.includes(y)));
      if (!from) far.push({ from: id, to: x, up: false, far: true });
    }
  }
  // Ideas in one column of one floor sit side by side in depth.
  const cells = new Map<string, string[]>();
  for (const [x, n] of step) {
    const key = `${n}:${all.get(x)!.level}`;
    cells.set(key, [...(cells.get(key) ?? []), x]);
  }
  const spots = [...cells.values()].flatMap((ids) => ids.map((x, i) => ({ id: x, step: step.get(x)!, floor: all.get(x)!.level - focus.level, lane: i - (ids.length - 1) / 2 })));
  const links = [...step.keys()].flatMap((x) => [
    // "Same idea, higher up" is the stronger link: it is drawn once, as that.
    ...all.get(x)!.needs.filter((n) => step.has(n) && !all.get(n)!.up.includes(x)).map((n) => ({ from: n, to: x, up: false })),
    ...all.get(x)!.up.filter((u) => step.has(u)).map((u) => ({ from: x, to: u, up: true })),
  ]);
  return { spots, links: [...links, ...far], left };
}

/* ── Finding gaps ──────────────────────────────────────────────────── */

/** Words a school maths text may lean on without saying what they mean. */
const HARD_WORDS =
  "amplitude|asymptote|axis|binomial|calculus|coefficient|collinear|complex|composite|concave|conjecture|conjugate|constant term|continuous|converge|convergent|coplanar|correlation|decay|decibel|degree|denominator|derivative|deviation|difference of two squares|differentiate|discriminant|diverge|domain|equation|exact|exponent|exponential|expression|extrapolation|factor|factorise|function|geometric|gradient|identity|imaginary|independent|inequality|infinity|integer|integral|intercept|interpolation|inverse|irrational|limit|linear|line of symmetry|logarithm|magnitude|matrix|maximum|minimum|model|modulus|monic|normal|numerator|optimise|parabola|parameter|period|perpendicular|polynomial|power|product|proportional|quadratic|quotient|radian|range|rational|real solutions|reciprocal|recurring|root|scalar|sequence|series|significant figures|simultaneous|square root|stationary|sum|surd|symmetry|tangent|term|transformation|trinomial|turning point|variable|vector|vertex|zeros";

/** Hard words a text uses that the map does not explain. */
export function unexplained(texts: readonly string[], map: ConceptMap): string[] {
  const known = new Set(map.concepts.flatMap((c) => [c.name, ...(c.also ?? []), ...(c.local ?? []).map((l) => l.word)]).map((w) => w.toLowerCase()));
  // A known phrase explains the words inside it: "square root" covers its "root".
  const phrases = [...known].sort((a, b) => b.length - a.length).map(literal);
  const cover = phrases.length ? new RegExp(`(?<![\\w-])(?:${phrases.join("|")})(?![\\w-])`, "gi") : null;
  const plain = texts.map((t) => t.replace(FIXED, " ")).join("\n");
  const left = cover ? plain.replace(cover, " ") : plain;
  return [...new Set([...left.matchAll(new RegExp(`(?<![\\w-])(?:${HARD_WORDS})(?:s|es)?(?![\\w-])`, "gi"))].map((m) => m[0].toLowerCase()))].sort();
}

/** Loose ends of a map: ideas with nothing under them, nothing around them, or nowhere to read or practise them. */
export function mapGaps(map: ConceptMap): string[] {
  const used = new Set(map.concepts.flatMap((c) => [...c.needs, ...(c.up ?? [])]));
  return map.concepts.flatMap((c) => [
    ...(c.level > 0 && c.needs.length === 0 ? [`${c.id}: nothing comes before it`] : []),
    ...(c.needs.length === 0 && !c.up?.length && !used.has(c.id) ? [`${c.id}: joined to nothing`] : []),
    ...(c.level > 0 && !c.at?.length ? [`${c.id}: no course teaches it`] : []),
  ]);
}
