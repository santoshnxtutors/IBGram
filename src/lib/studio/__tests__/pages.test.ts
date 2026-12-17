import { describe, expect, it } from "vitest";

import type { BoardElement } from "../board";
import { MathsSyntaxError } from "../maths";
import {
  type BoardPage,
  DEFAULT_PAPER,
  FIRST_PAGE_ID,
  MAX_REFERENCE_LENGTH,
  NO_TAG,
  PAPER_COLOURS,
  type PaperColour,
  lessonPagesFromEvents,
  MAX_PAGES,
  addPage,
  firstPageId,
  forWire,
  insertPages,
  isDarkPaper,
  isTagged,
  mayAnnotate,
  mergePage,
  normalisePaper,
  pageAfter,
  pageFromTemplate,
  pageNumber,
  pagesFrame,
  paperPage,
  parsePages,
  parsePagesFrame,
  reconcilePages,
  renderExpression,
  sortPages,
  sortTemplates,
  tagLabel,
  tagPage,
  templateFrom,
  visiblePages,
} from "../pages";

/**
 * The page rail's rules.
 *
 * The property everything else hangs off is **convergence of page order**. A
 * board whose strokes merge but whose pages do not is worse than a
 * single-page board: the tutor says "look at page 3" and the student is
 * looking at something else, and neither of them can tell. `board.test.ts`
 * holds the same line for elements; this file holds it for the rail.
 */

const ids = (pages: readonly BoardPage[]) => visiblePages(pages).map((page) => page.id);

const el = (id: string, version = 1, nonce = 1, rest: Partial<BoardElement> = {}): BoardElement => ({
  id,
  version,
  versionNonce: nonce,
  ...rest,
});

describe("sortPages", () => {
  it("puts pages in seq order", () => {
    const pages = addPage(addPage([], { id: "a", versionNonce: 1 }), { id: "b", versionNonce: 1 });
    expect(ids(pages)).toEqual(["a", "b"]);
  });

  it("breaks a seq tie on id the same way whatever order it is given them", () => {
    /**
     * Two peers hold the same two pages in opposite array order — which is
     * exactly what happens when each one added theirs locally first. The
     * sorted result has to be identical, or the rail is numbered differently
     * on the two screens.
     */
    const left: BoardPage[] = [page("zebra", 2), page("alpha", 2)];
    const right: BoardPage[] = [page("alpha", 2), page("zebra", 2)];

    expect(ids(sortPages(left))).toEqual(["alpha", "zebra"]);
    expect(ids(sortPages(left))).toEqual(ids(sortPages(right)));
  });

  it("hides a tombstoned page without renumbering around a hole", () => {
    const pages = [page("a", 1), { ...page("b", 2), isDeleted: true }, page("c", 3)];
    expect(ids(pages)).toEqual(["a", "c"]);
    expect(pageNumber(pages, "c")).toBe(2);
  });
});

describe("reconcilePages", () => {
  it("CONVERGES when two people add a page at the same moment", () => {
    /**
     * The test this module exists for. A tutor and an admitted co-teacher both
     * press "Add page" against the same board, so both compute the same next
     * `seq` and collide. Each then receives the other's list. Both must end up
     * with the same pages in the same order.
     */
    const base = addPage([], { id: "p1", versionNonce: 1 });

    const tutor = addPage(base, { id: "page-tutor", versionNonce: 7 });
    const coTeacher = addPage(base, { id: "page-co", versionNonce: 9 });

    // Both added at seq 2 — the collision is real, not hypothetical.
    expect(visiblePages(tutor)[1]!.seq).toBe(visiblePages(coTeacher)[1]!.seq);

    const tutorSees = reconcilePages(tutor, forWire(coTeacher));
    const coTeacherSees = reconcilePages(coTeacher, forWire(tutor));

    expect(ids(tutorSees)).toEqual(ids(coTeacherSees));
    expect(ids(tutorSees)).toEqual(["p1", "page-co", "page-tutor"]);
  });

  it("CONVERGES whatever order three updates arrive in", () => {
    const base = addPage([], { id: "p1", versionNonce: 1 });

    const added = forWire(addPage(base, { id: "p2", versionNonce: 4 }));
    const alsoAdded = forWire(addPage(base, { id: "p3", versionNonce: 6 }));
    const retagged = forWire(tagPage(base, "p1", { subject: "Maths AA HL", reference: "5.6" }, 3));

    const peerOne = reconcilePages(reconcilePages(reconcilePages(base, added), alsoAdded), retagged);
    const peerTwo = reconcilePages(reconcilePages(reconcilePages(base, retagged), alsoAdded), added);

    const shape = (pages: readonly BoardPage[]) =>
      visiblePages(pages).map(
        (p) => `${p.id}:${p.seq}:${p.version}:${p.versionNonce}:${tagLabel(p.tag)}`,
      );

    expect(shape(peerOne)).toEqual(shape(peerTwo));
    expect(shape(peerOne)).toEqual([
      "p1:1:2:3:Maths AA HL · 5.6",
      "p2:2:1:4:",
      "p3:2:1:6:",
    ]);
  });

  it("keeps a page's strokes when only its tag arrives", () => {
    /**
     * The page topic carries metadata with `elements: []`. If a merge treated
     * that as the truth, retagging a page would erase everything drawn on it.
     */
    const local = addPage([], { id: "p1", versionNonce: 1 }).map((page) => ({ ...page, elements: [el("stroke")] }));
    const wire = forWire(tagPage(local, "p1", { subject: "Physics", reference: "B.2" }, 5));

    const merged = reconcilePages(local, wire);

    expect(merged[0]!.elements.map((e) => e.id)).toEqual(["stroke"]);
    expect(merged[0]!.tag.subject).toBe("Physics");
  });

  it("does not mutate either input", () => {
    const local = addPage([], { id: "p1", versionNonce: 1 }).map((page) => ({ ...page, elements: [el("a")] }));
    const incoming = forWire(addPage(local, { id: "p2", versionNonce: 2 }));

    reconcilePages(local, incoming);

    expect(local).toHaveLength(1);
    expect(local[0]!.elements).toHaveLength(1);
    expect(incoming[0]!.elements).toHaveLength(0);
  });

  it("ignores a stale tag", () => {
    const tagged = tagPage(addPage([], { id: "p1", versionNonce: 1 }), "p1", { subject: "Maths", reference: "5.6" }, 2);
    const stale = forWire([{ ...tagged[0]!, version: 1, tag: { subject: "", reference: "" } }]);

    expect(reconcilePages(tagged, stale)[0]!.tag.subject).toBe("Maths");
  });
});

describe("mergePage", () => {
  it("keeps both people's strokes rather than taking the winner's set", () => {
    /**
     * Why metadata and strokes merge differently. A page-level
     * last-writer-wins is what makes the student's working vanish the moment
     * the tutor retags the page they are both drawing on.
     */
    const mine: BoardPage = { ...page("p1", 1), elements: [el("student-line")] };
    const theirs: BoardPage = { ...page("p1", 1), version: 2, elements: [el("tutor-line")] };

    const merged = mergePage(mine, theirs);

    expect(merged.elements.map((e) => e.id).sort()).toEqual(["student-line", "tutor-line"]);
  });
});

describe("addPage", () => {
  it("appends at the end", () => {
    let pages = addPage([], { id: "a", versionNonce: 1 });
    pages = addPage(pages, { id: "b", versionNonce: 2 });
    expect(visiblePages(pages)[1]!.seq).toBe(2);
  });

  it("refuses to add the same page twice", () => {
    const once = addPage([], { id: "a", versionNonce: 1 });
    expect(addPage(once, { id: "a", versionNonce: 2 })).toHaveLength(1);
  });

  it("stops at the ceiling instead of growing without bound", () => {
    let pages: BoardPage[] = [];
    for (let n = 0; n < MAX_PAGES + 5; n += 1) {
      pages = addPage(pages, { id: `p${n}`, versionNonce: n });
    }
    expect(pages).toHaveLength(MAX_PAGES);
  });

  it("trims a tag that is too long to store", () => {
    const pages = addPage([], {
      id: "a",
      versionNonce: 1,
      tag: { subject: "x".repeat(500), reference: "y".repeat(500) },
    });
    expect(pages[0]!.tag.subject).toHaveLength(60);
    expect(pages[0]!.tag.reference).toHaveLength(120);
  });
});

describe("pageAfter", () => {
  const pages = addPage(addPage(addPage([], { id: "a", versionNonce: 1 }), { id: "b", versionNonce: 2 }), { id: "c", versionNonce: 3 });

  it("moves one page per keystroke", () => {
    expect(pageAfter(pages, "a", 1)).toBe("b");
    expect(pageAfter(pages, "b", -1)).toBe("a");
  });

  it("clamps rather than wrapping, so a tutor does not lose their place", () => {
    expect(pageAfter(pages, "c", 1)).toBe("c");
    expect(pageAfter(pages, "a", -1)).toBe("a");
  });

  it("recovers to the first page when the current one is gone", () => {
    expect(pageAfter(pages, "vanished", 1)).toBe("a");
    expect(firstPageId(pages)).toBe("a");
  });
});

describe("parsePages", () => {
  it("reads a well-formed frame", () => {
    const wire = JSON.parse(JSON.stringify(forWire(addPage([], { id: "p1", versionNonce: 4 }))));
    expect(parsePages(wire)?.[0]?.id).toBe("p1");
  });

  it("drops the whole frame when one page is malformed", () => {
    // A partially-read list is a page order neither peer can trust.
    const good = forWire(addPage([], { id: "p1", versionNonce: 4 }))[0]!;
    expect(parsePages([good, { id: "p2" }])).toBeNull();
    expect(parsePages([good, { ...good, id: "" }])).toBeNull();
    expect(parsePages([good, { ...good, seq: "2" }])).toBeNull();
  });

  it("drops anything that is not a non-empty list of pages", () => {
    expect(parsePages(null)).toBeNull();
    expect(parsePages("pages")).toBeNull();
    expect(parsePages([])).toBeNull();
    expect(parsePages(Array.from({ length: MAX_PAGES + 1 }, () => page("x", 1)))).toBeNull();
  });

  it("refuses strokes pushed over the metadata topic", () => {
    /**
     * Strokes have their own topic and their own merge rule. Accepting them
     * here would let a peer replace a page's contents wholesale, bypassing
     * the per-element reconciliation that stops a stroke being lost.
     */
    const smuggled = { ...forWire([page("p1", 1)])[0]!, elements: [el("injected")] };
    expect(parsePages([smuggled])![0]!.elements).toEqual([]);
  });
});

describe("templates", () => {
  const drawn: BoardPage = {
    ...page("p1", 1),
    tag: { subject: "Maths AA HL", reference: "5.6" },
    elements: [el("axes"), el("erased", 1, 1, { isDeleted: true })],
  };

  it("captures the page's tag and its surviving strokes", () => {
    const template = templateFrom(drawn, { id: "t1", name: "  Axis pair  ", savedAt: 10 });
    expect(template?.name).toBe("Axis pair");
    expect(template?.tag.reference).toBe("5.6");
    expect(template?.elements.map((e) => e.id)).toEqual(["axes"]);
  });

  it("refuses an unnamed template, because a keystroke has to recall something", () => {
    expect(templateFrom(drawn, { id: "t1", name: "   ", savedAt: 10 })).toBeNull();
  });

  it("re-identifies elements, so inserting one twice gives two pages", () => {
    /**
     * Without re-identification both pages hold elements with the same ids,
     * and `reconcile` merges them — the second insert silently takes over the
     * first page.
     */
    const template = templateFrom(drawn, { id: "t1", name: "Axis pair", savedAt: 10 })!;
    let pages = pageFromTemplate([], template, { id: "first", versionNonce: 1 });
    pages = pageFromTemplate(pages, template, { id: "second", versionNonce: 2 });

    const elementIds = pages.flatMap((p) => p.elements.map((e) => e.id));
    expect(new Set(elementIds).size).toBe(elementIds.length);
    expect(pages[1]!.tag.subject).toBe("Maths AA HL");
  });

  it("offers the newest first, capped", () => {
    const many = Array.from({ length: 30 }, (_, n) => ({
      id: `t${n}`,
      name: `T${n}`,
      tag: { subject: "", reference: "" },
      elements: [],
      savedAt: n,
    }));
    const sorted = sortTemplates(many);
    expect(sorted).toHaveLength(20);
    expect(sorted[0]!.id).toBe("t29");
  });
});

describe("paper", () => {
  it("is graph paper on white for a page from before paper, and for anything that is not one of ours", () => {
    const [old] = parsePages(JSON.parse(JSON.stringify(forWire([page("p1", 1)]))))!;
    expect(old!.paper).toBeUndefined();
    expect(normalisePaper(old!.paper)).toEqual(DEFAULT_PAPER);
    expect(DEFAULT_PAPER).toEqual({ style: "graph", colour: "white" });
    expect(normalisePaper({ style: "dotted", colour: "toString" })).toEqual({ style: "graph", colour: "white" });
    const odd = parsePages([{ ...page("p1", 1), paper: { style: "plain", colour: "pink" } }]);
    // Read like a tag, not refused: one odd colour is no reason to lose the rail.
    expect(odd?.[0]?.paper).toEqual({ style: "plain", colour: "white" });
  });

  it("travels with the page, versioned, so the newest is the paper on every screen", () => {
    const base = addPage([], { id: "p1", versionNonce: 1 });
    const chalk = paperPage(base, "p1", { style: "plain", colour: "green" }, 5);
    expect(chalk[0]!.version).toBe(2);
    const sent = parsePagesFrame(JSON.parse(pagesFrame(chalk, null)))!.pages!;
    expect(sent[0]!.paper).toEqual({ style: "plain", colour: "green" });
    expect(reconcilePages(base, sent)[0]!.paper).toEqual({ style: "plain", colour: "green" });
    // An older copy, from before the change, does not take it back.
    expect(reconcilePages(chalk, forWire(base))[0]!.paper).toEqual({ style: "plain", colour: "green" });
  });

  it("goes into a template and comes out on the page made from it", () => {
    const chalk: BoardPage = { ...page("p1", 1), paper: { style: "plain", colour: "black" }, elements: [el("axes")] };
    const template = templateFrom(chalk, { id: "t1", name: "Chalk", savedAt: 1 })!;
    expect(template.paper).toEqual({ style: "plain", colour: "black" });
    expect(pageFromTemplate([], template, { id: "p2", versionNonce: 2 })[0]!.paper).toEqual({ style: "plain", colour: "black" });
    expect(templateFrom(page("p1", 1), { id: "t2", name: "White", savedAt: 1 })!.paper).toBeUndefined();
  });

  it("knows which pages take white ink", () => {
    expect((Object.keys(PAPER_COLOURS) as PaperColour[]).filter(isDarkPaper)).toEqual(["green", "black"]);
  });
});

describe("isTagged", () => {
  it("counts either half of a tag", () => {
    expect(isTagged({ subject: "", reference: "" })).toBe(false);
    expect(isTagged({ subject: "Maths", reference: "" })).toBe(true);
    expect(isTagged({ subject: "", reference: "5.6" })).toBe(true);
  });
});

describe("mayAnnotate", () => {
  it("lets the layer through clicks whenever annotation is off", () => {
    // The layer sits on top of the screen share. If it takes pointer events
    // while off, the tutor cannot click anything underneath it.
    expect(mayAnnotate(false, true)).toBe(false);
  });

  it("never lets an observer annotate, even with the toggle on", () => {
    expect(mayAnnotate(true, false)).toBe(false);
    expect(mayAnnotate(true, true)).toBe(true);
  });
});

describe("renderExpression", () => {
  it("shows the grouping the parser chose, not the keystrokes", () => {
    // The whole point of the preview: this is almost never what was meant.
    expect(renderExpression("1/2x")).toBe("1 / 2 · x");
  });

  it("brackets what needs brackets and nothing else", () => {
    expect(renderExpression("(x+1)*3")).toBe("(x + 1) · 3");
    expect(renderExpression("x+1*3")).toBe("x + 1 · 3");
    expect(renderExpression("x-(1-3)")).toBe("x − (1 − 3)");
    expect(renderExpression("x/(2*3)")).toBe("x / (2 · 3)");
  });

  it("raises a whole exponent and brackets a compound one", () => {
    expect(renderExpression("x^2")).toBe("x²");
    // `2^3²` would read as the left-associative answer, which is 64, not 512.
    expect(renderExpression("2^3^2")).toBe("2^(3²)");
    expect(renderExpression("x^(2x)")).toBe("x^(2 · x)");
  });

  it("names the constants instead of printing their decimals", () => {
    expect(renderExpression("2pi")).toBe("2 · π");
    expect(renderExpression("e^x")).toBe("e^x");
  });

  it("keeps the allow-listed functions readable", () => {
    expect(renderExpression("3sin(x)+sqrt(x)")).toBe("3 · sin(x) + sqrt(x)");
  });

  it("passes the parser's own message up rather than inventing one", () => {
    /**
     * The parser's errors are written for a 16-year-old — "A bracket is not
     * closed." Replacing them with "invalid expression" teaches nobody
     * anything, so the preview must not swallow them.
     */
    expect(() => renderExpression("sin(x")).toThrow(MathsSyntaxError);
    expect(() => renderExpression("sin(x")).toThrow("sin( is not closed.");
    expect(() => renderExpression("")).toThrow("Type an expression");
  });
});

/** A page built by hand, for the cases that need a specific seq. */
function page(id: string, seq: number): BoardPage {
  return { id, version: 1, versionNonce: 1, seq, tag: { subject: "", reference: "" }, elements: [] };
}

describe("the page-topic frame", () => {
  it("carries the rail and the sender's open page, never strokes", () => {
    const pages = [{ ...page("page-1", 1), elements: [el("a")] }, page("page-2", 2)];
    const frame = parsePagesFrame(JSON.parse(pagesFrame(pages, "page-2")));

    expect(frame?.open).toBe("page-2");
    expect(frame?.pages?.map((p) => p.id)).toEqual(["page-1", "page-2"]);
    expect(frame?.pages?.every((p) => p.elements.length === 0)).toBe(true);
  });

  it("reads a turn of the page on its own, and the bare list older clients send", () => {
    expect(parsePagesFrame(JSON.parse(pagesFrame(null, "page-3")))).toEqual({ pages: null, open: "page-3" });
    expect(parsePagesFrame(forWire([page("page-1", 1)]))?.pages?.map((p) => p.id)).toEqual(["page-1"]);
  });

  it("drops a frame with a malformed rail or nothing in it", () => {
    expect(parsePagesFrame({ pages: [{ id: "x" }], open: "page-1" })).toBeNull();
    expect(parsePagesFrame({})).toBeNull();
    expect(parsePagesFrame({ open: "" })).toBeNull();
    expect(parsePagesFrame({ open: "x".repeat(65) })).toBeNull();
    expect(parsePagesFrame("page-1")).toBeNull();
  });
});

describe("lessonPagesFromEvents — what the recap and class record print as 'on the board'", () => {
  const add = (pageId: string, seq: number) => ({ kind: "page.add", payload: { pageId, seq, role: "tutor" } });
  const tag = (pageId: string, subject: string, reference: string) => ({ kind: "page.tag", payload: { pageId, subject, reference } });

  it("is empty for a lesson that never added or tagged a page", () => {
    expect(lessonPagesFromEvents([])).toEqual([]);
  });

  it("lists page 1 (never page.add-ed) first, then added pages in rail order, each with its NEWEST tag", () => {
    const pages = lessonPagesFromEvents([
      add("p-b", 3),
      add("p-a", 2),
      tag("p-a", "Maths AA HL", "5.1 Limits"),
      tag("p-a", "Maths AA HL", "5.2 Derivatives"),
    ]);
    expect(pages.map((page) => page.pageId)).toEqual([FIRST_PAGE_ID, "p-a", "p-b"]);
    expect(tagLabel(pages[1]!.tag)).toBe("Maths AA HL · 5.2 Derivatives");
    expect(isTagged(pages[0]!.tag)).toBe(false);
  });

  it("keeps a tagged page 1 when it was the only page", () => {
    const pages = lessonPagesFromEvents([tag(FIRST_PAGE_ID, "Physics HL", "A.1 Kinematics")]);
    expect(pages).toEqual([{ pageId: FIRST_PAGE_ID, tag: { subject: "Physics HL", reference: "A.1 Kinematics" }, seq: 1 }]);
  });

  it("gives each page the place it was added at, and page 1 the first, but makes up none for a page the record never placed", () => {
    const pages = lessonPagesFromEvents([
      add("pdf-1", 1 + 1 / 3),
      add("pdf-2", 1 + 2 / 3),
      add("p-2", 2),
      add("p-junk", Number.NaN),
      add("p-far", 60),
      tag("p-lost", "Chem SL", "R1"),
    ]);
    expect(pages.map(({ pageId, seq }) => [pageId, seq])).toEqual([
      [FIRST_PAGE_ID, 1],
      ["pdf-1", 1 + 1 / 3],
      ["pdf-2", 1 + 2 / 3],
      ["p-2", 2],
      // Listed last, as before, with no place of their own: a reload puts them after the page before.
      ["p-far", undefined],
      ["p-junk", undefined],
      ["p-lost", undefined],
    ]);
  });

  it("lists no page for a tag that was cleared, but keeps an added page, untagged", () => {
    // Tag pressed with empty boxes on page 1, the only page: nothing to list.
    expect(lessonPagesFromEvents([tag(FIRST_PAGE_ID, "", "")])).toEqual([]);
    // Tagged, then cleared: the same.
    expect(lessonPagesFromEvents([tag(FIRST_PAGE_ID, "Physics HL", "A.1"), tag(FIRST_PAGE_ID, " ", "")])).toEqual([]);

    const pages = lessonPagesFromEvents([add("p-2", 2), tag("p-2", "Maths AA HL", "5.6"), tag("p-2", "", "")]);
    expect(pages.map((page) => [page.pageId, isTagged(page.tag)])).toEqual([
      [FIRST_PAGE_ID, false],
      ["p-2", false],
    ]);
  });

  it("orders a page by its page.add even when its tag was written first", () => {
    const pages = lessonPagesFromEvents([tag("p-b", "Chem SL", "R1"), add("p-a", 3), add("p-b", 2)]);
    expect(pages.map((page) => page.pageId)).toEqual([FIRST_PAGE_ID, "p-b", "p-a"]);
  });

  it("ignores rows with no page id and trims what a browser could have sent", () => {
    const pages = lessonPagesFromEvents([
      { kind: "page.tag", payload: { subject: "x" } },
      { kind: "page.tag", payload: { pageId: "p-2", subject: "  Chem SL  ", reference: "r".repeat(500) } },
    ]);
    expect(pages.map((page) => page.pageId)).toEqual([FIRST_PAGE_ID, "p-2"]);
    expect(pages[1]!.tag.subject).toBe("Chem SL");
    expect(pages[1]!.tag.reference.length).toBe(MAX_REFERENCE_LENGTH);
  });

  const still = (pageId: string, stillId: unknown) => ({ kind: "page.still", payload: { pageId, stillId } });

  it("names each page's newest still, and lists a page that was only drawn on", () => {
    // A page the tutor drew on and never tagged was missing from the record.
    const pages = lessonPagesFromEvents([
      still(FIRST_PAGE_ID, "s-1"),
      add("p-2", 2),
      still("p-2", "s-2"),
      still(FIRST_PAGE_ID, "s-3"),
      still("p-lost", "s-4"),
    ]);
    expect(pages).toEqual([
      { pageId: FIRST_PAGE_ID, tag: { subject: "", reference: "" }, still: "s-3", seq: 1 },
      { pageId: "p-2", tag: { subject: "", reference: "" }, still: "s-2", seq: 2 },
      { pageId: "p-lost", tag: { subject: "", reference: "" }, still: "s-4" },
    ]);
  });

  it("gives a page its newest paper, and lists no page for paper alone", () => {
    const paper = (pageId: string, style: string, colour: string) => ({ kind: "page.paper", payload: { pageId, style, colour } });
    const pages = lessonPagesFromEvents([
      add("p-2", 2),
      paper("p-2", "graph", "cream"),
      paper("p-2", "plain", "green"),
      paper("p-only-paper", "plain", "black"),
    ]);
    expect(pages).toEqual([
      { pageId: FIRST_PAGE_ID, tag: NO_TAG, seq: 1 },
      { pageId: "p-2", tag: NO_TAG, paper: { style: "plain", colour: "green" }, seq: 2 },
    ]);
  });

  it("names no still that is not one", () => {
    expect(lessonPagesFromEvents([add("p-2", 2), still("p-2", 7)])[1]).toEqual({
      pageId: "p-2",
      tag: { subject: "", reference: "" },
      seq: 2,
    });
  });
});

describe("insertPages — an imported PDF's pages, after the page the tutor is on", () => {
  const rail = (...ids: string[]) => ids.reduce<BoardPage[]>((pages, id) => addPage(pages, { id, versionNonce: 1 }), []);
  const order = (pages: readonly BoardPage[]) => visiblePages(pages).map((page) => page.id);

  it("goes in after the open page, in the order given, named, untagged and empty", () => {
    const pages = insertPages(rail("p1", "p2", "p3"), "p1", [
      { id: "a", versionNonce: 5, name: "Paper 2 · 1" },
      { id: "b", versionNonce: 6, name: "Paper 2 · 2" },
    ]);
    expect(order(pages)).toEqual(["p1", "a", "b", "p2", "p3"]);
    expect(pages.find((page) => page.id === "a")).toEqual({
      id: "a",
      version: 1,
      versionNonce: 5,
      seq: 1 + 1 / 3,
      tag: NO_TAG,
      name: "Paper 2 · 1",
      elements: [],
    });
  });

  it("counts on after the last page, or a page that is not there", () => {
    expect(order(insertPages(rail("p1", "p2"), "p2", [{ id: "a", versionNonce: 1 }]))).toEqual(["p1", "p2", "a"]);
    expect(order(insertPages(rail("p1", "p2"), "gone", [{ id: "a", versionNonce: 1 }, { id: "b", versionNonce: 1 }]))).toEqual([
      "p1",
      "p2",
      "a",
      "b",
    ]);
  });

  it("goes between two pages again and again without the order breaking", () => {
    let pages = rail("p1", "p2");
    for (let round = 0; round < 10; round += 1) pages = insertPages(pages, "p1", [{ id: `x${round}`, versionNonce: 1 }]);
    expect(order(pages)).toEqual(["p1", "x9", "x8", "x7", "x6", "x5", "x4", "x3", "x2", "x1", "x0", "p2"]);
  });

  it("adds as many as the lesson has room for, the first first, and none twice", () => {
    const full = Array.from({ length: MAX_PAGES - 2 }, (_, index) => `p${index}`);
    const pages = insertPages(rail(...full), "p0", ["a", "b", "c"].map((id) => ({ id, versionNonce: 1 })));
    expect(visiblePages(pages)).toHaveLength(MAX_PAGES);
    expect(order(pages).slice(0, 3)).toEqual(["p0", "a", "b"]);
    expect(insertPages(rail("p1", "p2"), "p1", [{ id: "p2", versionNonce: 1 }])).toEqual(rail("p1", "p2"));
  });

  it("keeps a name on the wire and through a merge, but never an overlong one", () => {
    const pages = insertPages(rail("p1"), "p1", [{ id: "a", versionNonce: 1, name: `  ${"x".repeat(80)}  ` }]);
    expect(pages[1]!.name).toBe("x".repeat(60));
    const back = parsePagesFrame(JSON.parse(pagesFrame(pages, "a")));
    expect(back?.pages?.[1]?.name).toBe("x".repeat(60));
    expect(parsePages([{ ...back!.pages![1], name: 42 }])?.[0]).not.toHaveProperty("name");
    // Retagged on another screen, it is still the same page of the PDF.
    expect(reconcilePages(pages, tagPage(pages, "a", { subject: "Maths", reference: "5.1" }, 3))[1]!.name).toBe("x".repeat(60));
  });

  it("gives the record back the name a page was added with", () => {
    expect(
      lessonPagesFromEvents([
        { kind: "page.add", payload: { pageId: "a", seq: 1.5, role: "tutor", name: "Paper 2 · 1" } },
        { kind: "page.add", payload: { pageId: "b", seq: 1.25, role: "tutor", name: 7 } },
        { kind: "page.add", payload: { pageId: "a", seq: 9, role: "tutor", name: "Later" } },
      ]),
    ).toEqual([
      { pageId: FIRST_PAGE_ID, tag: NO_TAG, seq: 1 },
      { pageId: "b", tag: NO_TAG, seq: 1.25 },
      { pageId: "a", tag: NO_TAG, name: "Paper 2 · 1", seq: 1.5 },
    ]);
  });
});
