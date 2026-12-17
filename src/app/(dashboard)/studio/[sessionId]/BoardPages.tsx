"use client";

import { type MutableRefObject, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { ConnectionState, type Room, RoomEvent } from "livekit-client";
import { ChevronLeft, ChevronRight, Plus, Tag, X } from "lucide-react";

import { BOARD_TOPIC, type BoardElement, MAX_MESSAGE_BYTES, compact, parseBoardFrame } from "@/lib/studio/board";
import { isField } from "@/lib/studio/keys";
import { fromTutor } from "@/lib/studio/moderation";
import {
  type BoardPage,
  DEFAULT_PAPER,
  FIRST_PAGE_ID,
  MAX_PAGES,
  MAX_TEMPLATES,
  type Paper,
  type Template,
  addPage,
  insertPages,
  isTagged,
  normalisePaper,
  pageAfter,
  pageFromTemplate,
  pagesFrame,
  paperPage,
  parsePagesFrame,
  reconcilePages,
  sortTemplates,
  tagLabel,
  tagPage,
  templateFrom,
  visiblePages,
} from "@/lib/studio/pages";
import { reloadIfDeployed } from "@/lib/studio/poll";
import { recall, remember } from "@/lib/studio/remember";

import {
  addPageAction,
  deleteTemplateAction,
  listTemplatesAction,
  paperPageAction,
  saveTemplateAction,
  syllabusSuggestionsAction,
  tagPageAction,
} from "./pages-actions";
import type { KeptPage } from "./save-board";
import { say } from "./useRetell";

/**
 * The page rail: multi-page board, a syllabus tag per page, saved templates.
 *
 * §7 T6: *"The board as the subject of the lesson, not a shared screen.
 * Multi-page, syllabus-taggable per page, with the tutor's own saved templates
 * one keystroke away."*
 *
 * The rules live in `src/lib/studio/pages.ts` — ordering, convergence and the
 * template shape — and this file is the wiring, the same split `Board.tsx` and
 * `board.ts` use.
 *
 * ## Its own topic, carrying metadata only
 *
 * `Board.tsx` already syncs the open page's strokes over topic `"board"`. This
 * component owns topic `"pages"` and sends order, tags and paper, never strokes: a
 * second copy of every stroke would double the data-channel traffic and blow
 * `MAX_MESSAGE_BYTES` on any page with a real diagram on it. `forWire` strips
 * them on the way out and `parsePages` refuses to read them on the way in.
 *
 * ## One keystroke, because a tutor teaches 25 hours a week in here
 *
 * `[` and `]` move a page. `Alt`+`1`…`9` drops in a saved template. Both are
 * ignored while the focus is in a text field, and both require no modifier
 * that Excalidraw already uses — it binds `Ctrl`+`[` and `Ctrl`+`]`, not the
 * bare keys.
 *
 * ## The first page has a fixed id, deliberately
 *
 * Both browsers construct page 1 locally before either has heard from the
 * other. With a random id they would construct two different page 1s and
 * merge into a two-page board. A constant id (`FIRST_PAGE_ID`) makes the two
 * constructions identical, so the merge is a no-op.
 *
 * ## The class follows the tutor's page
 *
 * The tutor's page changes go out as `open`, and every other screen turns to
 * it, so "look at page 3" never needs saying. Whether to follow is decided
 * from the role signed into the sender's token, never from the packet.
 */

const TOPIC = "pages";

/** A fresh tie-break value. Only ever called from an event handler — never in
 * render or initial state, where it would mismatch on hydration. */
const nonce = () => Math.floor(Math.random() * 2 ** 31);

export const ALL_PAGES_USED = "That is as many pages as one lesson holds. Start a new board next class.";

type Sender = { identity?: string; attributes?: Readonly<Record<string, string>> };

/** What the board asks of the rail. */
export type Rail = {
  /** Turn to a page because the tutor has. */
  open: (id: string) => void;
  /** Put back the pages this class has used, which a reload forgot. Returns the one that will be open. */
  restore: (pages: readonly (KeptPage & { paper?: Paper })[]) => string;
  /** The tutor's paper for the open page, for everybody's screen. */
  paper: (paper: Paper) => void;
  /** How many more pages this lesson can take. */
  room: () => number;
  /**
   * New pages straight after the open one, in order, the first of them opened
   * for the tutor and the class. Their strokes are already the board's.
   * Returns the ids added: fewer than given once the lesson is full.
   */
  insert: (pages: readonly { id: string; name: string }[]) => string[];
};

type Props = {
  room: Room;
  roomId: string;
  /** An observer may read the rail but never change it. */
  canEdit: boolean;
  /** May this seat answer a catch-up with the rail it holds? See `Board.tsx`. */
  canPublish?: boolean;
  /**
   * The open page's live strokes, from the board.
   *
   * A getter rather than a value, so that switching pages stores what is
   * drawn this instant and "Save as template" captures what is on screen
   * now — without the rail re-rendering on every pointer move.
   */
  getElements: () => readonly BoardElement[];
  /**
   * Fires when a different page opens, with whatever came with it (a
   * template's strokes). `own` when the person at this screen turned to it,
   * and not the tutor for them. The board keeps every page's own strokes.
   */
  onOpenPage: (page: BoardPage, own: boolean) => void;
  /** The open page's paper, whenever it opens or the tutor changes it. */
  onPaper?: (paper: Paper) => void;
  /** Whose word on the pages is taken: the tutor's, and answers to this screen's own catch-up. */
  trusts?: (sender?: Sender) => boolean;
  /** Filled with what the board may ask of the rail. */
  railRef?: MutableRefObject<Rail | null>;
  /** The board's own buttons (pen, laser, fit, full board), at the end of the row. */
  tools?: ReactNode;
};

export function BoardPages({
  room,
  roomId,
  canEdit,
  canPublish = canEdit,
  getElements,
  onOpenPage,
  onPaper,
  trusts = fromTutor,
  railRef,
  tools,
}: Props) {
  const [pages, setPages] = useState<BoardPage[]>(() =>
    addPage([], { id: FIRST_PAGE_ID, versionNonce: 0 }),
  );
  /**
   * A tutor who reloads comes back to the page they were on, rather than
   * pulling the class to page 1 with them. Until that page arrives, from
   * somebody in the room or from the last save, page 1 stands in for it.
   */
  const pageKey = `ibgram.studio.page.${roomId}`;
  const [currentId, setCurrentId] = useState(() => (canEdit && recall(pageKey)) || FIRST_PAGE_ID);
  useEffect(() => {
    if (canEdit) remember(pageKey, currentId);
  }, [canEdit, pageKey, currentId]);
  /** The tutor turned to this page, not the person at this screen. */
  const led = useRef(false);

  const [subject, setSubject] = useState("");
  const [reference, setReference] = useState("");

  const [templates, setTemplates] = useState<Template[]>([]);
  const [syllabus, setSyllabus] = useState<{ topic: string; unit: string | null }[]>([]);
  const syllabusListId = useId();
  const [templateName, setTemplateName] = useState("");
  /** The tag-and-templates panel, floating over the board rather than pushing it down. */
  const [panelOpen, setPanelOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const ordered = visiblePages(pages);
  const open = ordered.find((page) => page.id === currentId) ?? ordered[0];

  /* ------------------------------------------------------------------- send */

  /**
   * One page-topic frame, to the room or to one person.
   *
   * Metadata for fifty pages is a few kilobytes, so the size check is a guard
   * rather than a path anybody reaches — but an unsent frame is better than a
   * fragmented one on the channel the lesson's signalling shares.
   */
  const send = useCallback(
    (frame: string, to?: string) => {
      if (new TextEncoder().encode(frame).byteLength <= MAX_MESSAGE_BYTES) say(room, TOPIC, frame, to);
    },
    [room],
  );

  /** The tutor's change to the rail, and the page they are now on. */
  const publish = useCallback(
    (next: readonly BoardPage[] | null, open: string | null) => {
      if (!canEdit) return;
      send(pagesFrame(next, open));
    },
    [canEdit, send],
  );

  /* ---------------------------------------------------------------- receive */

  /** What a catch-up answer reads. Written after commit, read only in the handler below. */
  const rail = useRef({ pages, currentId });
  useEffect(() => {
    rail.current = { pages, currentId };
  }, [pages, currentId]);

  useEffect(() => {
    const onData = (
      payload: Uint8Array,
      participant: Sender | undefined,
      _k: unknown,
      topic?: string,
    ) => {
      if (topic !== TOPIC && topic !== BOARD_TOPIC) return;
      // A catch-up request is a few bytes; a board frame worth of strokes is
      // left to `Board.tsx` without being parsed a second time here.
      if (topic === BOARD_TOPIC && payload.byteLength > 64) return;
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        // A malformed packet is dropped, never thrown: one bad frame must not
        // take the rail down for the rest of the lesson.
        return;
      }

      if (topic === BOARD_TOPIC) {
        // Somebody arrived with nothing. The rail goes to them alongside the
        // strokes `Board.tsx` sends, and the open page with it if this is the
        // tutor, so they land where the lesson is.
        const asker = participant?.identity;
        if (!asker || !canPublish || parseBoardFrame(raw)?.kind !== "catch-up") return;
        send(pagesFrame(rail.current.pages, canEdit ? rail.current.currentId : null), asker);
        return;
      }

      const frame = parsePagesFrame(raw);
      if (!frame) return;
      const incoming = frame.pages;
      if (incoming && trusts(participant)) setPages((current) => reconcilePages(current, incoming));
      // The class follows the tutor's page. The tutor follows nobody.
      if (frame.open && !canEdit && fromTutor(participant)) {
        led.current = true;
        setCurrentId(frame.open);
      }
    };

    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, canEdit, canPublish, send, trusts]);

  /**
   * A tutor who arrives says which page they are on, and the class turns
   * there. And again whenever the connection comes back, with the rail: a page
   * added while it was down reached nobody, and the class sat on the last one.
   */
  useEffect(() => {
    if (!canEdit) return;
    const announce = () => send(pagesFrame(rail.current.pages, rail.current.currentId));
    // Now if the room is up, else the moment it first connects.
    if (room.state === ConnectionState.Connected) announce();
    room.on(RoomEvent.Connected, announce);
    room.on(RoomEvent.Reconnected, announce);
    return () => {
      room.off(RoomEvent.Connected, announce);
      room.off(RoomEvent.Reconnected, announce);
    };
  }, [room, canEdit, send]);

  /** Through the pure rule, like a tag, so the version bump is the one the merge goes by. */
  const choosePaper = useCallback(
    (paper: Paper) => {
      const now = open?.paper ?? DEFAULT_PAPER;
      if (!canEdit || !open || (now.style === paper.style && now.colour === paper.colour)) return;
      const next = paperPage(pages, open.id, paper, nonce());
      setPages(next);
      publish(next, null);
      void paperPageAction({ roomId, pageId: open.id, ...paper });
    },
    [canEdit, open, pages, publish, roomId],
  );

  useEffect(() => {
    if (!railRef) return;
    railRef.current = {
      open: (id) => {
        led.current = true;
        setCurrentId(id);
      },
      restore: (kept) => {
        // At version 1, so whatever anybody still in the room knows about a page is newer than this. At the place
        // the record has, or one after the page before: numbered afresh, a page later put in between two imported
        // ones landed in one place here and in another in the record.
        let at = 0;
        const back = kept.map(({ pageId, tag, paper, name, seq }) => {
          at = seq ?? at + 1;
          return {
            id: pageId,
            version: 1,
            versionNonce: 1,
            seq: at,
            tag,
            ...(paper ? { paper: normalisePaper(paper) } : {}),
            ...(name ? { name } : {}),
            elements: [],
          };
        });
        setPages((current) => reconcilePages(current, back));
        const next = reconcilePages(rail.current.pages, back);
        publish(next, rail.current.currentId);
        const shown = visiblePages(next);
        return (shown.find((page) => page.id === rail.current.currentId) ?? shown[0])?.id ?? FIRST_PAGE_ID;
      },
      paper: choosePaper,
      room: () => MAX_PAGES - visiblePages(rail.current.pages).length,
      insert: (added) => {
        if (!canEdit) return [];
        const { pages: before, currentId: on } = rail.current;
        const shown = visiblePages(before);
        const after = (shown.find((page) => page.id === on) ?? shown[0])?.id ?? FIRST_PAGE_ID;
        const next = insertPages(before, after, added.map(({ id, name }) => ({ id, name, versionNonce: nonce() })));
        const isNew = (id: string) => added.some((page) => page.id === id) && !before.some((page) => page.id === id);
        const fresh = next.filter((page) => isNew(page.id));
        const first = fresh[0];
        if (!first) return [];
        // Now rather than after the render: a second insert before it must start from this one.
        rail.current = { pages: next, currentId: first.id };
        led.current = false;
        setPages((current) => reconcilePages(current, next));
        setCurrentId(first.id);
        publish(next, first.id);
        for (const page of fresh) void addPageAction({ roomId, pageId: page.id, seq: page.seq, name: page.name });
        return fresh.map((page) => page.id);
      },
    };
    return () => {
      railRef.current = null;
    };
  }, [railRef, publish, choosePaper, canEdit, roomId]);

  /* ------------------------------------------------ tell the board what to show */

  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (!open || reported.current === open.id) return;
    reported.current = open.id;
    onOpenPage(open, !led.current);
  }, [open, onOpenPage]);

  // Every screen's, not only the tutor's: graph paper used to be a button each screen had to itself.
  const { style: paperStyle, colour: paperColour } = open?.paper ?? DEFAULT_PAPER;
  useEffect(() => {
    onPaper?.({ style: paperStyle, colour: paperColour });
  }, [onPaper, paperStyle, paperColour]);

  /**
   * Keep the open page's tab in sight on a long rail. By hand, because
   * `scrollIntoView` scrolls the window too: a student reading the chat on a
   * phone would be pulled up to the board at every turn of the page.
   */
  const row = useRef<HTMLDivElement>(null);
  const openPageId = open?.id;
  useEffect(() => {
    const tab = row.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!row.current || !tab) return;
    row.current.scrollLeft = tab.offsetLeft - row.current.offsetLeft - (row.current.clientWidth - tab.offsetWidth) / 2;
  }, [openPageId]);

  /**
   * The tag inputs follow the open page, so they never show another page's tag.
   *
   * Reconciled during render against the page id rather than in an effect.
   * The effect version wrote state synchronously on every page change, which
   * renders once with the PREVIOUS page's tag still in the boxes and then
   * again with the right one — visible as a flash of the wrong tag, and the
   * exact cascade `set-state-in-effect` exists to catch. This is React's own
   * "adjusting state when a prop changes" pattern: compare, set, and let the
   * same render continue with the new value.
   */
  const [taggedPage, setTaggedPage] = useState<string | null>(open?.id ?? null);
  if (open?.id !== taggedPage) {
    setTaggedPage(open?.id ?? null);
    setSubject(open?.tag.subject ?? "");
    setReference(open?.tag.reference ?? "");
  }

  /* -------------------------------------------------------------- templates */

  useEffect(() => {
    if (!canEdit) return;
    let live = true;
    void listTemplatesAction({ roomId }).then((saved) => {
      if (live) setTemplates(sortTemplates(saved));
    });
    // Suggestions only; a failure leaves the tag as free text.
    syllabusSuggestionsAction({ roomId }).then(
      (topics) => {
        if (live) setSyllabus(topics);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [roomId, canEdit]);

  /* ----------------------------------------------------------- the mutations */

  /** Said in the panel, which opens for it: behind a closed one, the button just did nothing. */
  const refuse = useCallback((why: string) => {
    setNotice(null);
    setError(why);
    setPanelOpen(true);
  }, []);

  /** Say it is done once the server has said so, and not before. */
  const report = useCallback(
    async (work: Promise<{ ok: boolean } | void>, done: string, failed: string) => {
      const ok = await work.then(
        (answer) => answer?.ok !== false,
        (error) => {
          reloadIfDeployed(error);
          return false;
        },
      );
      if (ok) setNotice(done);
      else refuse(failed);
      return ok;
    },
    [refuse],
  );

  const select = useCallback(
    (id: string) => {
      led.current = false;
      setCurrentId(id);
      // The tutor's turn of the page is the class's (a no-op for anybody else).
      publish(null, id);
    },
    [publish],
  );

  /** One page on or back, from the page that is showing. */
  const step = useCallback(
    (by: 1 | -1) => select(pageAfter(pages, openPageId ?? currentId, by)),
    [select, pages, openPageId, currentId],
  );

  const add = useCallback(() => {
    if (!canEdit) return;
    const id = crypto.randomUUID();
    // On the open page's paper: a lesson on the blackboard stays on the blackboard.
    const paper = open?.paper;
    const next = addPage(pages, { id, versionNonce: nonce(), paper });
    if (next.length === pages.length) return refuse(ALL_PAGES_USED);
    setError(null);
    setPages(next);
    setCurrentId(id);
    publish(next, id);
    const seq = next.find((page) => page.id === id)?.seq ?? next.length;
    void addPageAction({ roomId, pageId: id, seq });
    if (paper) void paperPageAction({ roomId, pageId: id, ...paper });
  }, [canEdit, open, pages, publish, refuse, roomId]);

  const commitTag = useCallback(() => {
    if (!canEdit || !open) return;
    // Through the pure rule rather than by hand, so the version bump and the
    // ceilings are the same ones the merge and the server action apply.
    const next = tagPage(pages, open.id, { subject, reference }, nonce());
    setPages(next);
    publish(next, null);
    setError(null);
    const number = ordered.findIndex((page) => page.id === open.id) + 1;
    void report(
      tagPageAction({ roomId, pageId: open.id, subject, reference }),
      `Page ${number} tagged.`,
      `The class can see the tag on page ${number}, but it was not saved to the class record. Press Tag again.`,
    );
  }, [canEdit, open, pages, subject, reference, publish, ordered, report, roomId]);

  const saveTemplate = useCallback(() => {
    if (!canEdit || !open) return;
    const template = templateFrom(
      { ...open, elements: getElements().map(compact) },
      { id: crypto.randomUUID(), name: templateName, savedAt: Date.now() },
    );
    if (!template) return refuse("Give the template a name, so the keypad can find it again.");
    if (templates.length >= MAX_TEMPLATES) {
      return refuse(`Your library holds ${MAX_TEMPLATES} templates. Delete one to make room for this page.`);
    }
    setError(null);
    setTemplates((current) => sortTemplates([template, ...current]));
    setTemplateName("");
    void report(
      saveTemplateAction({
        roomId,
        templateId: template.id,
        name: template.name,
        subject: template.tag.subject,
        reference: template.tag.reference,
        paper: template.paper,
        elements: template.elements,
      }),
      `Saved "${template.name}".`,
      `"${template.name}" was not saved. Try again, or save a page with less on it.`,
    ).then((ok) => {
      if (!ok) setTemplates((current) => current.filter((item) => item.id !== template.id));
    });
  }, [canEdit, open, getElements, templateName, templates, refuse, report, roomId]);

  const removeTemplate = useCallback(
    (template: Template) => {
      if (!canEdit) return;
      if (!window.confirm(`Delete the template "${template.name}"? This cannot be undone.`)) return;
      setError(null);
      setTemplates((current) => current.filter((item) => item.id !== template.id));
      void report(
        deleteTemplateAction({ roomId, templateId: template.id }),
        `Deleted "${template.name}".`,
        `"${template.name}" was not deleted. Try again.`,
      ).then((ok) => {
        if (!ok) setTemplates((current) => sortTemplates([template, ...current]));
      });
    },
    [canEdit, report, roomId],
  );

  const insert = useCallback(
    (template: Template) => {
      if (!canEdit) return;
      const id = crypto.randomUUID();
      const next = pageFromTemplate(pages, template, { id, versionNonce: nonce() });
      if (next.length === pages.length) return refuse(ALL_PAGES_USED);
      setError(null);
      setPages(next);
      setCurrentId(id);
      publish(next, id);
      const seq = next.find((page) => page.id === id)?.seq ?? next.length;
      // The page starts with the template's tag, so the record gets it too.
      void addPageAction({
        roomId,
        pageId: id,
        seq,
        subject: template.tag.subject,
        reference: template.tag.reference,
      });
      if (template.paper) void paperPageAction({ roomId, pageId: id, ...template.paper });
    },
    [canEdit, pages, publish, refuse, roomId],
  );

  /* -------------------------------------------------------------- keystrokes */

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPanelOpen(false);
      if (event.ctrlKey || event.metaKey || event.shiftKey || isField(event.target)) return;

      if (!event.altKey && (event.key === "[" || event.key === "]")) {
        event.preventDefault();
        step(event.key === "]" ? 1 : -1);
        return;
      }

      // By where the key is first: Option and 1 on a Mac types a "¡".
      const digit = /^Digit([1-9])$/.exec(event.code)?.[1] ?? event.key;
      if (event.altKey && /^[1-9]$/.test(digit)) {
        const template = templates[Number(digit) - 1];
        if (!template) return;
        event.preventDefault();
        insert(template);
      }
    };

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [templates, step, insert]);

  /* -------------------------------------------------------------------- view */

  const openNumber = open ? ordered.findIndex((page) => page.id === open.id) + 1 : 0;

  const panelId = useId();
  const nav =
    "inline-flex shrink-0 items-center justify-center rounded-[var(--ac-radius-sm)] border text-[length:var(--ac-text-sm)] disabled:opacity-40";
  const navStyle = {
    minHeight: 44,
    minWidth: 44,
    borderColor: "var(--ac-line)",
    background: "var(--ac-surface)",
    color: "var(--ac-ink-2)",
  };

  return (
    <section
      className="relative shrink-0 rounded-[var(--ac-radius)] border"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      aria-label="Board pages"
    >
      {/* One slim row, so the board keeps the height. The pages scroll
          sideways at 360px rather than wrapping; the board's own buttons stay
          put, or "Full board" is off the edge of the phone that needs it. */}
      <div className="flex items-center gap-1.5 p-1.5">
        <div ref={row} className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:thin]">
          <button
            type="button"
            onClick={() => step(-1)}
            disabled={openNumber <= 1}
            aria-label="Previous page ([)"
            title="Previous page ( [ )"
            className={nav}
            style={navStyle}
          >
            <ChevronLeft aria-hidden size={18} />
          </button>
          <ul className="flex shrink-0 items-center gap-1" role="tablist" aria-label="Pages">
            {ordered.map((page, index) => {
              const isOpen = page.id === open?.id;
              const tagged = isTagged(page.tag);
              const called = page.name ? `, ${page.name}` : "";
              return (
                <li key={page.id} role="presentation">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isOpen}
                    aria-label={
                      tagged ? `Page ${index + 1}${called}, tagged ${tagLabel(page.tag)}` : `Page ${index + 1}${called}, untagged`
                    }
                    title={tagged ? tagLabel(page.tag) : (page.name ?? `Page ${index + 1}`)}
                    onClick={() => select(page.id)}
                    className="ac-num flex max-w-[11rem] items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] transition-colors"
                    style={{
                      minHeight: 44,
                      minWidth: 44,
                      borderColor: isOpen ? "var(--ac-navy-500)" : "var(--ac-line)",
                      background: isOpen ? "var(--ac-navy-50)" : "var(--ac-surface)",
                      color: "var(--ac-ink)",
                      fontWeight: isOpen ? 600 : 400,
                    }}
                  >
                    {index + 1}
                    {/* The page's name is its syllabus reference, like a
                        notebook page title, or else what it was made from (an
                        imported PDF). Colour never carries meaning alone:
                        the accessible name above says "tagged". */}
                    {tagged || page.name ? (
                      <span aria-hidden className="truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                        {tagged ? page.tag.reference || page.tag.subject : page.name}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
          <button
            type="button"
            onClick={() => step(1)}
            disabled={openNumber >= ordered.length}
            aria-label="Next page (])"
            title="Next page ( ] )"
            className={nav}
            style={navStyle}
          >
            <ChevronRight aria-hidden size={18} />
          </button>

          {canEdit ? (
            <button
              type="button"
              onClick={add}
              title="Add a blank page"
              className="inline-flex shrink-0 items-center gap-1 rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-sm)] font-semibold"
              style={{ minHeight: 44, background: "var(--ac-navy-500)", color: "#fff" }}
            >
              <Plus aria-hidden size={16} />
              Page
            </button>
          ) : null}

          {canEdit ? (
            <button
              type="button"
              onClick={() => setPanelOpen((on) => !on)}
              aria-expanded={panelOpen}
              aria-controls={panelId}
              title="Tag this page and save templates"
              className={`${nav} gap-1.5 px-3 font-semibold`}
              style={{ ...navStyle, ...(panelOpen ? { borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-50)" } : {}) }}
            >
              <Tag aria-hidden size={16} />
              <span className="hidden md:inline">Tag &amp; templates</span>
            </button>
          ) : null}

          <p
            role="status"
            className="ac-num ml-auto shrink-0 px-1 text-[length:var(--ac-text-xs)] max-sm:sr-only"
            style={{ color: "var(--ac-ink-3)" }}
          >
            Page {openNumber} of {ordered.length}
          </p>
        </div>
        {tools}
      </div>

      {canEdit && panelOpen ? (
        <div
          id={panelId}
          role="region"
          aria-label="Tag this page and save templates"
          className="absolute right-1.5 top-full z-30 mt-1 max-h-[min(70vh,calc(100dvh-14rem))] w-[min(30rem,calc(100%-0.75rem))] overflow-y-auto rounded-[var(--ac-radius)] border shadow-xl"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
        >
          <div className="flex items-center justify-between border-b px-3 py-1" style={{ borderColor: "var(--ac-line)" }}>
            <p className="text-[length:var(--ac-text-sm)] font-semibold">Page {openNumber}: tag and templates</p>
            <button
              type="button"
              onClick={() => setPanelOpen(false)}
              aria-label="Close"
              className="inline-flex items-center justify-center rounded-[var(--ac-radius-sm)]"
              style={{ minHeight: 44, minWidth: 44, color: "var(--ac-ink-2)" }}
            >
              <X aria-hidden size={18} />
            </button>
          </div>
          <div className="flex flex-col gap-3 px-3 pb-3 pt-2">
            {/* -------------------------------------------------- the tag */}
            <div className="flex flex-col gap-2">
              <div className="flex flex-col gap-2 sm:flex-row">
                <label className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                    Subject
                  </span>
                  <input
                    value={subject}
                    maxLength={60}
                    onChange={(event) => setSubject(event.target.value)}
                    placeholder="Maths AA HL"
                    className="rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
                    style={{
                      minHeight: 44,
                      borderColor: "var(--ac-line-strong)",
                      background: "var(--ac-surface)",
                      color: "var(--ac-ink)",
                    }}
                  />
                </label>

                <label className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                    Syllabus reference
                  </span>
                  <input
                    value={reference}
                    maxLength={120}
                    list={syllabus.length > 0 ? syllabusListId : undefined}
                    onChange={(event) => setReference(event.target.value)}
                    placeholder="5.6 Integration"
                    className="rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
                    style={{
                      minHeight: 44,
                      borderColor: "var(--ac-line-strong)",
                      background: "var(--ac-surface)",
                      color: "var(--ac-ink)",
                    }}
                  />
                  {syllabus.length > 0 && (
                    <datalist id={syllabusListId}>
                      {syllabus.map((item) => (
                        <option key={`${item.unit ?? ""}|${item.topic}`} value={item.topic} label={item.unit ?? undefined} />
                      ))}
                    </datalist>
                  )}
                </label>
              </div>

              <button
                type="button"
                onClick={commitTag}
                className="self-start rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold"
                style={{
                  minHeight: 44,
                  borderColor: "var(--ac-navy-500)",
                  color: "var(--ac-navy-700)",
                  background: "var(--ac-surface)",
                }}
              >
                Tag page {openNumber}
              </button>

              <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                {syllabus.length > 0
                  ? "Pick a syllabus topic from the suggestions, or type the reference as you say it in class. Whatever is in the box is what the recap will show."
                  : "Type the reference as you say it in class. There is no syllabus list for this subject yet, so whatever you type is what the recap will show."}
              </p>
            </div>

            {/* ---------------------------------------------- the templates */}
            <div
              className="flex flex-col gap-2 border-t pt-3"
              style={{ borderColor: "var(--ac-line)" }}
            >
              <div className="flex gap-2">
                <input
                  value={templateName}
                  maxLength={60}
                  onChange={(event) => setTemplateName(event.target.value)}
                  placeholder="Axis pair"
                  aria-label="Name for this template"
                  className="min-w-0 flex-1 rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
                  style={{
                    minHeight: 44,
                    borderColor: "var(--ac-line-strong)",
                    background: "var(--ac-surface)",
                    color: "var(--ac-ink)",
                  }}
                />
                <button
                  type="button"
                  onClick={saveTemplate}
                  className="shrink-0 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold"
                  style={{
                    minHeight: 44,
                    borderColor: "var(--ac-line-strong)",
                    color: "var(--ac-ink)",
                    background: "var(--ac-surface)",
                  }}
                >
                  Save this page
                </button>
              </div>

              {templates.length > 0 ? (
                <ul className="flex flex-wrap gap-1.5">
                  {templates.map((template, index) => (
                    <li key={template.id} className="flex items-center">
                      <button
                        type="button"
                        onClick={() => insert(template)}
                        aria-label={
                          index < 9
                            ? `Insert template ${template.name}, Alt ${index + 1}`
                            : `Insert template ${template.name}`
                        }
                        className="rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]"
                        style={{
                          minHeight: 44,
                          borderColor: "var(--ac-line-strong)",
                          color: "var(--ac-ink)",
                          background: "var(--ac-surface)",
                        }}
                      >
                        {index < 9 ? (
                          <span className="ac-num mr-1.5" style={{ color: "var(--ac-ink-3)" }}>
                            Alt {index + 1}
                          </span>
                        ) : null}
                        {template.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeTemplate(template)}
                        aria-label={`Delete template ${template.name}`}
                        title="Delete template"
                        className="ml-0.5 rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
                        style={{
                          minHeight: 44,
                          minWidth: 44,
                          borderColor: "var(--ac-line)",
                          color: "var(--ac-ink-3)",
                          background: "var(--ac-surface)",
                        }}
                      >
                        <span aria-hidden="true">×</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}

              <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                <span className="ac-num">[</span> and <span className="ac-num">]</span> move a
                page. <span className="ac-num">Alt 1</span>–<span className="ac-num">Alt 9</span> drop
                in a template. Templates are saved to your account and follow you to every class.
              </p>
            </div>

            {error ? (
              <p role="alert" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-danger)" }}>
                {error}
              </p>
            ) : notice ? (
              <p role="status" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                {notice}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
