/**
 * The board's pages — order, tags and templates. Pure, like `board.ts`.
 *
 * §7 T6: *"The board as the subject of the lesson, not a shared screen.
 * Multi-page, syllabus-taggable per page, with the tutor's own saved templates
 * one keystroke away."*
 *
 * ## The same convergence model as `board.ts`, with one deliberate difference
 *
 * Per-item last-writer-wins on `version`, tie-broken on `versionNonce` —
 * `winner` from `board.ts` is reused rather than restated, because two copies
 * of a tie-break rule is how two peers end up disagreeing about a tie.
 *
 * The difference is ordering. `reconcile` keeps the **local** array order,
 * which is right for elements: Excalidraw's array order is z-order, and
 * reordering on every merge makes remote strokes jump in front of local ones.
 * A page rail is not z-order — it is a numbered list both people read aloud
 * from ("go back to page 2"), so it must be *identical* on both screens.
 * Pages are therefore sorted by a total order both peers compute the same way:
 * `(seq, id)`.
 *
 * `id` is compared with `<` rather than `localeCompare`, on purpose.
 * `localeCompare` depends on the runtime's locale, so a tutor in India and a
 * student on a phone set to another locale could sort two same-`seq` pages
 * differently and never reconverge. Code-unit order is the same everywhere.
 *
 * Two people adding a page at the same instant both compute `seq = max + 1`,
 * so they collide — and that is fine: the collision resolves on `id`, the same
 * way on both sides. Pages inserted after the open one (an imported PDF's,
 * `insertPages`) take fractional `seq`s between their neighbours'. What is NOT
 * supported is dragging a page to a new position, which nothing asks for yet.
 *
 * ## Strokes do not travel on the page topic
 *
 * A `BoardPage` carries its own elements, but `forWire` strips them and
 * `parsePages` refuses to read them. `Board.tsx` already syncs the open page's
 * strokes over topic `"board"`, and a second copy of them on the page topic
 * would double the traffic on the phone connections §5.7.1 says the whole
 * architecture turns on — and would blow `MAX_MESSAGE_BYTES` on any page with
 * a real diagram on it. The page topic carries order, tags and paper; that is all.
 *
 * Merging survives the strip for free: `reconcile(mine, [])` returns `mine`,
 * so a metadata-only update never erases the strokes it arrives without.
 *
 * ## Syllabus tags are typed, with suggestions from `SyllabusTopic`
 *
 * A tag is a subject and a reference the tutor types: `{ subject: "Maths AA
 * HL", reference: "5.6 Integration" }`. Where the class's subject matches
 * seeded `SyllabusTopic` rows (`syllabusSuggestionsAction`), the reference
 * box suggests those topics, but the stored tag is still the string in the
 * box — nothing is invented when the table has no rows for the subject, and a
 * typed reference keeps working. Turning these strings into ids is a later
 * step that changes nothing here.
 */

import { type BoardElement, reconcile, winner } from "./board";
import { type Node, parse } from "./maths";

/* ------------------------------------------------------------------ the model */

export type PageTag = {
  /** As the tutor types it: "Maths AA HL". Free text — see the note above. */
  subject: string;
  /** As the tutor types it: "5.6 Integration", "Topic 2.3", "Paper 1 Q7". */
  reference: string;
};

/**
 * The colours a page can be. Real colours, not theme tokens: every screen
 * paints the same one under the same ink, and a stroke drawn white for the
 * blackboard has to stay readable wherever the page is shown again.
 */
export const PAPER_COLOURS = {
  white: "#ffffff",
  cream: "#fdf6e3",
  blue: "#e7f5ff",
  green: "#254b38",
  black: "#121212",
} as const;

export type PaperColour = keyof typeof PAPER_COLOURS;

/** What a page is written on: ruled as graph paper or plain, and its colour. */
export type Paper = { style: "plain" | "graph"; colour: PaperColour };

/** A page with no paper of its own: graph paper on white, the board's look before pages had one. */
export const DEFAULT_PAPER: Paper = { style: "graph", colour: "white" };

/** The pages white ink is for. */
export function isDarkPaper(colour: PaperColour): boolean {
  return colour === "green" || colour === "black";
}

/** Paper safe to show, whatever arrived: each half that is not one of ours is the default's. */
export function normalisePaper(raw: unknown): Paper {
  const candidate = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const colour = candidate.colour;
  return {
    style: candidate.style === "plain" ? "plain" : "graph",
    colour: typeof colour === "string" && Object.hasOwn(PAPER_COLOURS, colour) ? (colour as PaperColour) : "white",
  };
}

export type BoardPage = {
  id: string;
  version: number;
  versionNonce: number;
  /** Position in the rail. Not an index — see `sortPages`. */
  seq: number;
  tag: PageTag;
  /** Versioned with the tag, so the class sees the page the tutor sees. None is `DEFAULT_PAPER`. */
  paper?: Paper;
  /**
   * What the page was made from, on its tab: "Paper 2 · 3" for the third page
   * of an imported PDF. Given when the page is made and never changed. Not a
   * tag: the tag is what the recap and the lesson note print as taught.
   */
  name?: string;
  /** This page's own strokes. Never sent on the page topic — see `forWire`. */
  elements: BoardElement[];
  /**
   * A tombstone, because removing a page from the array does not remove it.
   *
   * The peer still has it and merges it straight back in on their next
   * update. Nothing in the UI deletes a page yet; this exists so that when
   * something does, it works instead of resurrecting.
   */
  isDeleted?: boolean;
};

/**
 * A page the tutor saved to reuse — an axis pair, a proof skeleton, a mark
 * grid.
 *
 * Persisted in the tutor-owned `StudioTemplate` table (phase14), so it
 * follows them to every lesson and survives a room erase. Templates saved
 * before that table existed are still read from the old `template.save`
 * events — see `mergeTemplateSources`.
 */
export type Template = {
  id: string;
  name: string;
  tag: PageTag;
  /** The page's paper, so a blackboard template comes back a blackboard. */
  paper?: Paper;
  elements: BoardElement[];
  /** Receiver's clock, like `channel.ts` — a sender's clock can be set wrong. */
  savedAt: number;
  ownerUserId?: string;
};

/* -------------------------------------------------------------------- ceilings */

/**
 * Ceilings, because every one of these strings and arrays reaches either a
 * database column or another person's browser.
 *
 * Fifty pages is more than an hour of teaching produces and few enough that
 * the rail still renders at 360px. Twenty templates is a working set, not an
 * archive — the archive is the table that does not exist yet.
 */
export const MAX_PAGES = 50;
export const MAX_TEMPLATES = 20;
export const MAX_SUBJECT_LENGTH = 60;
export const MAX_REFERENCE_LENGTH = 120;
export const MAX_TEMPLATE_NAME_LENGTH = 60;
export const MAX_PAGE_NAME_LENGTH = 60;

/** A page's name as it may be stored and shown, whatever arrived. Empty is none. */
export function normaliseName(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().slice(0, MAX_PAGE_NAME_LENGTH) : "";
}

/** The blank tag, so "untagged" is one shape everywhere instead of two. */
export const NO_TAG: PageTag = { subject: "", reference: "" };

/**
 * Trim a tag to something safe to store and show, whatever arrived.
 *
 * Takes `unknown` on purpose: this is the one function both the data channel
 * and the server action use, so a tag cannot be validated in one place and
 * trusted in the other.
 */
export function normaliseTag(raw: unknown): PageTag {
  const candidate = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const text = (value: unknown, limit: number) =>
    typeof value === "string" ? value.trim().slice(0, limit) : "";
  return {
    subject: text(candidate.subject, MAX_SUBJECT_LENGTH),
    reference: text(candidate.reference, MAX_REFERENCE_LENGTH),
  };
}

/** Whether a page has been tagged at all — one rule, so the rail and the recap agree. */
export function isTagged(tag: PageTag): boolean {
  return tag.subject.length > 0 || tag.reference.length > 0;
}

/** The tag as one line for the rail: "Maths AA HL · 5.6". */
export function tagLabel(tag: PageTag): string {
  return [tag.subject, tag.reference].filter(Boolean).join(" · ");
}

/* -------------------------------------------------------------------- ordering */

/**
 * The rail's order: `seq`, then `id`.
 *
 * A total order, computed identically on every peer. See the file header for
 * why `localeCompare` is not used.
 */
export function sortPages(pages: readonly BoardPage[]): BoardPage[] {
  return [...pages].sort((a, b) => {
    if (a.seq !== b.seq) return a.seq - b.seq;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** The pages a tutor can actually see, in order. */
export function visiblePages(pages: readonly BoardPage[]): BoardPage[] {
  return sortPages(pages).filter((page) => !page.isDeleted);
}

/** The first page, which is the one to open on arrival. */
export function firstPageId(pages: readonly BoardPage[]): string | null {
  return visiblePages(pages)[0]?.id ?? null;
}

/**
 * The page one keystroke away.
 *
 * Clamped, not wrapped. A tutor pressing `]` at the last page expects nothing
 * to happen; jumping to page 1 mid-sentence loses their place and is the kind
 * of two-second recovery §T6 is explicit about not shipping.
 */
export function pageAfter(
  pages: readonly BoardPage[],
  currentId: string,
  step: 1 | -1,
): string {
  const ordered = visiblePages(pages);
  const at = ordered.findIndex((page) => page.id === currentId);
  if (at === -1) return ordered[0]?.id ?? currentId;
  const next = ordered[Math.min(ordered.length - 1, Math.max(0, at + step))];
  return next?.id ?? currentId;
}

/** Human page numbering for the rail and for "go back to page 2". */
export function pageNumber(pages: readonly BoardPage[], id: string): number {
  return visiblePages(pages).findIndex((page) => page.id === id) + 1;
}

/* ------------------------------------------------------------------- the writes */

/**
 * Add a page at the end.
 *
 * `id` and `versionNonce` come from the caller rather than being generated
 * here, so a test is deterministic and the component stays the only thing
 * touching `crypto`.
 */
export function addPage(
  pages: readonly BoardPage[],
  page: { id: string; versionNonce: number; tag?: PageTag; paper?: Paper; elements?: readonly BoardElement[] },
): BoardPage[] {
  // At the ceiling the add is a no-op rather than an error: the caller is a
  // tutor mid-lesson, and there is nothing useful for them to do about it.
  if (visiblePages(pages).length >= MAX_PAGES) return sortPages(pages);
  if (pages.some((existing) => existing.id === page.id)) return sortPages(pages);

  const seq = pages.reduce((high, existing) => Math.max(high, existing.seq), 0) + 1;

  return sortPages([
    ...pages,
    {
      id: page.id,
      version: 1,
      versionNonce: page.versionNonce,
      seq,
      tag: normaliseTag(page.tag),
      ...(page.paper ? { paper: normalisePaper(page.paper) } : {}),
      elements: page.elements ? [...page.elements] : [],
    },
  ]);
}

/**
 * Add pages straight after `afterId`, in the order given: an imported PDF's
 * pages go after the page the tutor is on, not at the end of the lesson.
 *
 * Their `seq`s are spread evenly between that page's and the next one's,
 * which every screen sorts the same way; after the last page they simply
 * count on. A page that is not there is the end of the rail. As many as fit
 * under `MAX_PAGES` are added, the first ones first.
 */
export function insertPages(
  pages: readonly BoardPage[],
  afterId: string,
  added: readonly { id: string; versionNonce: number; name?: string }[],
): BoardPage[] {
  const shown = visiblePages(pages);
  const fresh = added
    .filter(({ id }) => !pages.some((page) => page.id === id))
    .slice(0, Math.max(0, MAX_PAGES - shown.length));
  const at = shown.findIndex((page) => page.id === afterId);
  const from = at === -1 ? pages.reduce((high, page) => Math.max(high, page.seq), 0) : shown[at]!.seq;
  const to = (at === -1 ? undefined : shown[at + 1]?.seq) ?? from + fresh.length + 1;
  const step = (to - from) / (fresh.length + 1);
  return sortPages([
    ...pages,
    ...fresh.map(({ id, versionNonce, name }, index) => {
      const named = normaliseName(name);
      return {
        id,
        version: 1,
        versionNonce,
        seq: from + step * (index + 1),
        tag: { ...NO_TAG },
        ...(named ? { name: named } : {}),
        elements: [],
      };
    }),
  ]);
}

/** Tag a page. Bumps `version`, so the tag wins over an older one on merge. */
export function tagPage(
  pages: readonly BoardPage[],
  id: string,
  tag: PageTag,
  versionNonce: number,
): BoardPage[] {
  return sortPages(
    pages.map((page) =>
      page.id === id
        ? { ...page, tag: normaliseTag(tag), version: page.version + 1, versionNonce }
        : page,
    ),
  );
}

/** Change a page's paper. Bumps `version` like a tag, so the newest paper wins on every screen. */
export function paperPage(
  pages: readonly BoardPage[],
  id: string,
  paper: Paper,
  versionNonce: number,
): BoardPage[] {
  return sortPages(
    pages.map((page) =>
      page.id === id
        ? { ...page, paper: normalisePaper(paper), version: page.version + 1, versionNonce }
        : page,
    ),
  );
}

/* ------------------------------------------------------------------- the merge */

/**
 * One page's two versions, merged.
 *
 * Metadata is last-writer-wins via `board.ts`'s `winner`. Strokes are NOT:
 * they go through `reconcile`, per element, for the same reason the board does
 * — a whole-page last-writer-wins is what makes the student's working vanish
 * the moment the tutor retags the page they are both drawing on.
 */
export function mergePage(mine: BoardPage, theirs: BoardPage): BoardPage {
  // `winner` returns one of its two arguments, so the cast is sound. Reused
  // rather than restated: two copies of a tie-break rule is how two peers end
  // up disagreeing about a tie.
  const meta = winner(mine, theirs) as BoardPage;
  return { ...meta, elements: reconcile(mine.elements, theirs.elements) };
}

/**
 * Merge an incoming page list into the local one.
 *
 * Converges: both peers end with the same list in the same order, whatever
 * order the updates arrived in. Never mutates either input.
 */
export function reconcilePages(
  local: readonly BoardPage[],
  incoming: readonly BoardPage[],
): BoardPage[] {
  const byId = new Map<string, BoardPage>();
  for (const page of local) byId.set(page.id, page);

  for (const page of incoming) {
    const mine = byId.get(page.id);
    byId.set(page.id, mine ? mergePage(mine, page) : { ...page, elements: [...page.elements] });
  }

  return sortPages([...byId.values()]);
}

/* -------------------------------------------------------------------- the wire */

/** Page metadata for the data channel: order, tags and paper, never the strokes. */
export function forWire(pages: readonly BoardPage[]): BoardPage[] {
  return sortPages(pages).map((page) => ({ ...page, elements: [] }));
}

/**
 * Page 1's id. Constant, not random: both browsers build page 1 before either
 * has heard from the other, and two random ids would merge into two pages.
 */
export const FIRST_PAGE_ID = "page-1";

/**
 * A frame on the page topic: the rail's metadata, the page the sender has
 * open, or both. Whether `open` is followed is the receiver's call, made from
 * the SFU's record of who sent it (only the tutor leads), never from the body.
 */
export type PagesFrame = { pages: BoardPage[] | null; open: string | null };

export function pagesFrame(pages: readonly BoardPage[] | null, open: string | null): string {
  return JSON.stringify({ ...(pages ? { pages: forWire(pages) } : {}), ...(open ? { open } : {}) });
}

/** Read a page-topic frame, or null. A bare array is the shape before `open` existed. */
export function parsePagesFrame(raw: unknown): PagesFrame | null {
  if (Array.isArray(raw)) {
    const pages = parsePages(raw);
    return pages ? { pages, open: null } : null;
  }
  if (!raw || typeof raw !== "object") return null;
  const frame = raw as Record<string, unknown>;
  const pages = frame.pages === undefined ? null : parsePages(frame.pages);
  if (frame.pages !== undefined && !pages) return null;
  const open =
    typeof frame.open === "string" && frame.open.length > 0 && frame.open.length <= 64 ? frame.open : null;
  return pages || open ? { pages, open } : null;
}

/**
 * Validate an incoming page list, or drop the whole frame.
 *
 * Returns `null` for anything malformed — a bad packet is dropped, never
 * thrown, because one corrupt frame must not take the rail down for the rest
 * of the lesson. One bad page invalidates the batch rather than being skipped:
 * a partially-read list is a page order neither peer can trust.
 *
 * `elements` is forced to `[]` here rather than merely ignored, so a peer
 * cannot push strokes onto a page over the metadata topic at all.
 */
export function parsePages(raw: unknown): BoardPage[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_PAGES) return null;

  const pages: BoardPage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const candidate = item as Record<string, unknown>;

    const id = candidate.id;
    if (typeof id !== "string" || !id || id.length > 64) return null;

    const numbers = [candidate.version, candidate.versionNonce, candidate.seq];
    if (numbers.some((value) => typeof value !== "number" || !Number.isFinite(value))) return null;
    const name = normaliseName(candidate.name);

    pages.push({
      id,
      version: candidate.version as number,
      versionNonce: candidate.versionNonce as number,
      seq: candidate.seq as number,
      tag: normaliseTag(candidate.tag),
      // Read like the tag rather than refused: a colour this screen does not know is no reason to lose the rail.
      ...(candidate.paper === undefined ? {} : { paper: normalisePaper(candidate.paper) }),
      ...(name ? { name } : {}),
      elements: [],
      ...(candidate.isDeleted === true ? { isDeleted: true as const } : {}),
    });
  }

  return pages;
}

/* ------------------------------------------------------------------ templates */

/**
 * Capture a page as a reusable template.
 *
 * Returns `null` for an unnamed one: a template library of "Untitled 4" is a
 * library nobody opens, and the keystroke that recalls it has to be
 * recognisable.
 */
export function templateFrom(
  page: BoardPage,
  input: { id: string; name: string; savedAt: number; ownerUserId?: string },
): Template | null {
  const name = input.name.trim().slice(0, MAX_TEMPLATE_NAME_LENGTH);
  if (!name) return null;
  return {
    id: input.id,
    name,
    tag: page.tag,
    ...(page.paper ? { paper: page.paper } : {}),
    // Deleted strokes are dropped for the same reason `forSnapshot` drops
    // them: a template is what the page looked like, not its edit history.
    elements: page.elements.filter((element) => !element.isDeleted),
    savedAt: input.savedAt,
    ...(input.ownerUserId ? { ownerUserId: input.ownerUserId } : {}),
  };
}

/**
 * Add a page from a template.
 *
 * The elements are re-identified. Inserting the same template twice would
 * otherwise produce two pages holding elements with identical ids, and
 * `reconcile` would merge them into one — the second copy of the template
 * would silently take over the first page.
 */
export function pageFromTemplate(
  pages: readonly BoardPage[],
  template: Template,
  identity: { id: string; versionNonce: number },
): BoardPage[] {
  return addPage(pages, {
    id: identity.id,
    versionNonce: identity.versionNonce,
    tag: template.tag,
    paper: template.paper,
    elements: template.elements.map((element) => ({
      ...element,
      id: `${identity.id}:${element.id}`,
      version: 1,
      versionNonce: identity.versionNonce,
    })),
  });
}

/** Newest first, capped. The order the keypad numbers a tutor's templates in. */
export function sortTemplates(templates: readonly Template[]): Template[] {
  return [...templates].sort((a, b) => b.savedAt - a.savedAt).slice(0, MAX_TEMPLATES);
}

/**
 * A tutor's library from both places it has lived.
 *
 * `owned` is the `StudioTemplate` table — tutor-owned, survives a room erase,
 * and wins on id. `legacy` is the old `template.save` events, read as a
 * fallback so nothing saved before the table existed disappears; a legacy one
 * is dropped once a `template.delete` tombstone names it (events are
 * append-only, so deleting one is a new row, not a removed one). Re-saves are
 * folded to the newest BEFORE the cap, or duplicates eat slots.
 */
export function mergeTemplateSources(
  owned: readonly Template[],
  legacy: readonly Template[],
  deleted: ReadonlySet<string>,
): Template[] {
  const byId = new Map<string, Template>();
  for (const template of owned) {
    const kept = byId.get(template.id);
    if (!kept || kept.savedAt < template.savedAt) byId.set(template.id, template);
  }
  const ownedIds = new Set(byId.keys());
  for (const template of legacy) {
    if (ownedIds.has(template.id) || deleted.has(template.id)) continue;
    const kept = byId.get(template.id);
    if (!kept || kept.savedAt < template.savedAt) byId.set(template.id, template);
  }
  return sortTemplates([...byId.values()]);
}

/* ------------------------------------------------------- the annotation toggle */

/**
 * Whether the annotation layer over a screen share may take pointer events.
 *
 * One line, and it is the line the whole feature turns on. The layer sits on
 * top of the shared screen, so if it captures pointers while annotation is off
 * the tutor cannot click anything underneath it — not the screen share
 * controls, not the video tiles, nothing. An observer never annotates either;
 * their token forbids publishing, and this is the second check at the place a
 * UI bug would bypass.
 */
export function mayAnnotate(on: boolean, canAnnotate: boolean): boolean {
  return on && canAnnotate;
}

/* ----------------------------------------------------- reading back an equation */

/**
 * Render a typed expression the way it was *parsed*.
 *
 * This is the preview under the equation input, and it earns its place by
 * showing grouping rather than echoing the text: a tutor who types `1/2x` is
 * shown `1 / 2 · x`, which is what the parser did with it and almost never
 * what they meant. An echo of their own keystrokes would hide that.
 *
 * Throws `MathsSyntaxError` from `parse`. Deliberately not caught here — the
 * parser's messages are written for a 16-year-old and the caller surfaces
 * them unchanged.
 */
export function renderExpression(input: string): string {
  return show(parse(input)).text;
}

const PRECEDENCE = { "+": 1, "-": 1, "*": 2, "/": 2, "^": 3 } as const;
const SYMBOL = { "+": "+", "-": "−", "*": "·", "/": "/" } as const;
const SUPERSCRIPTS = ["⁰", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"];

/** A single-digit whole exponent reads better raised: `x²`, not `x^2`. */
function superscript(node: Node): string | null {
  if (node.type !== "num") return null;
  if (!Number.isInteger(node.value) || node.value < 0 || node.value > 9) return null;
  return SUPERSCRIPTS[node.value] ?? null;
}

/** π and e come back as numbers from the parser; show them as themselves. */
function numeral(value: number): string {
  if (Math.abs(value - Math.PI) < 1e-12) return "π";
  if (Math.abs(value - Math.E) < 1e-12) return "e";
  return String(Number(value.toPrecision(10)));
}

function bracket(node: Node, needs: number): string {
  const { text, precedence } = show(node);
  return precedence >= needs ? text : `(${text})`;
}

function show(node: Node): { text: string; precedence: number } {
  switch (node.type) {
    case "num":
      return { text: numeral(node.value), precedence: 4 };
    case "var":
      return { text: "x", precedence: 4 };
    case "call":
      return { text: `${node.name}(${show(node.arg).text})`, precedence: 4 };
    case "neg":
      return { text: `−${bracket(node.arg, 2)}`, precedence: 2 };
    case "op": {
      if (node.op === "^") {
        const raised = superscript(node.right);
        if (raised) return { text: `${bracket(node.left, 4)}${raised}`, precedence: 4 };
        // A compound exponent is always bracketed, so `2^3^2` reads as
        // `2^(3²)`: right-associative, which is what the parser does and what
        // every maths class means. `2^3²` would read as the other one.
        const exponent = show(node.right);
        const text = node.right.type === "op" ? `(${exponent.text})` : exponent.text;
        return { text: `${bracket(node.left, 4)}^${text}`, precedence: 3 };
      }
      const precedence = PRECEDENCE[node.op];
      // The right child needs brackets at EQUAL precedence too: these
      // operators are left-associative, so `a - (b - c)` is not `a - b - c`.
      return {
        text: `${bracket(node.left, precedence)} ${SYMBOL[node.op]} ${bracket(node.right, precedence + 1)}`,
        precedence,
      };
    }
  }
}

/**
 * The pages a lesson used, in rail order, each with its newest tag and the
 * newest saved still of it — read back from the room's `page.add`, `page.tag`
 * and `page.still` events (oldest first).
 *
 * This is what the recap and the class record print as "on the board", and
 * what a tutor who reloads gets their rail back from. Page 1 is never
 * `page.add`ed (both browsers build it), so it is listed whenever it is
 * tagged, saved, or another page followed it. A tag or a still of a page with
 * no `page.add` still counts: it is the evidence the page existed. A cleared
 * tag does not: empty boxes are the tutor taking the tag back, not adding a
 * page.
 *
 * Which page a still is of is an event of its own because the still is the
 * whole board, up to megabytes: listing a lesson's pages never loads one.
 *
 * A page's newest `page.paper` comes with it, so a still of a blackboard page
 * is shown on the blackboard: its white ink is invisible on white. Paper alone
 * is no evidence a page was used, so it lists nothing by itself. The name a
 * page was added with (an imported PDF's) comes too, so a reload has it back.
 *
 * So does the `seq` it was added at, where the record has one, and page 1's:
 * a reload that numbered the pages afresh put the next page inserted between
 * two in one place on the rail and in another in the record.
 */
export function lessonPagesFromEvents(
  rows: readonly { kind: string; payload: unknown }[],
): { pageId: string; tag: PageTag; still?: string; paper?: Paper; name?: string; seq?: number }[] {
  const seqs = new Map<string, number>();
  /** The pages whose place the record knows: page 1, and every page added with a seq `addPageAction` takes. */
  const placed = new Set([FIRST_PAGE_ID]);
  const tags = new Map<string, PageTag>();
  const stills = new Map<string, string>();
  const papers = new Map<string, Paper>();
  const names = new Map<string, string>();
  for (const row of rows) {
    const payload = (row.payload && typeof row.payload === "object" ? row.payload : {}) as Record<string, unknown>;
    const id = typeof payload.pageId === "string" ? payload.pageId.slice(0, 64) : "";
    if (!id) continue;
    if (row.kind === "page.add" && !seqs.has(id)) {
      const seq = payload.seq;
      const known = typeof seq === "number" && seq > 0 && seq <= MAX_PAGES;
      seqs.set(id, known ? seq : MAX_PAGES);
      if (known) placed.add(id);
      const name = normaliseName(payload.name);
      if (name) names.set(id, name);
    } else if (row.kind === "page.tag") {
      tags.set(id, normaliseTag(payload));
    } else if (row.kind === "page.still" && typeof payload.stillId === "string") {
      stills.set(id, payload.stillId);
    } else if (row.kind === "page.paper") {
      papers.set(id, normalisePaper(payload));
    }
  }
  for (const id of [...[...tags].filter(([, tag]) => isTagged(tag)).map(([tagged]) => tagged), ...stills.keys()]) {
    if (!seqs.has(id)) seqs.set(id, id === FIRST_PAGE_ID ? 1 : MAX_PAGES);
  }
  if (seqs.size > 0 && !seqs.has(FIRST_PAGE_ID)) seqs.set(FIRST_PAGE_ID, 1);
  return [...seqs]
    .sort(([a, seqA], [b, seqB]) => seqA - seqB || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_PAGES)
    .map(([pageId, seq]) => {
      const still = stills.get(pageId);
      const paper = papers.get(pageId);
      const name = names.get(pageId);
      return {
        pageId,
        tag: tags.get(pageId) ?? NO_TAG,
        ...(still ? { still } : {}),
        ...(paper ? { paper } : {}),
        ...(name ? { name } : {}),
        ...(placed.has(pageId) ? { seq } : {}),
      };
    });
}
