"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ConnectionState, type Room, RoomEvent } from "livekit-client";

import { BOARD_TOPIC, type BoardElement, MAX_MESSAGE_BYTES, parseBoardFrame } from "@/lib/studio/board";
import { fromTutor } from "@/lib/studio/moderation";
import {
  type BoardPage,
  FIRST_PAGE_ID,
  type Template,
  addPage,
  isTagged,
  pageAfter,
  pageFromTemplate,
  pagesFrame,
  parsePagesFrame,
  reconcilePages,
  setPageElements,
  sortTemplates,
  tagLabel,
  tagPage,
  templateFrom,
  visiblePages,
} from "@/lib/studio/pages";

import {
  addPageAction,
  deleteTemplateAction,
  listTemplatesAction,
  saveTemplateAction,
  syllabusSuggestionsAction,
  tagPageAction,
} from "./pages-actions";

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
 * component owns topic `"pages"` and sends order and tags, never strokes: a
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
   * Passed in rather than read, so that switching pages stores what is
   * currently drawn and "Save as template" captures what is on screen now.
   */
  elements: readonly BoardElement[];
  /** Fires when a different page opens, with the strokes to put on the board. */
  onOpenPage: (page: BoardPage) => void;
};

export function BoardPages({ room, roomId, canEdit, canPublish = canEdit, elements, onOpenPage }: Props) {
  const [pages, setPages] = useState<BoardPage[]>(() =>
    addPage([], { id: FIRST_PAGE_ID, versionNonce: 0 }),
  );
  const [currentId, setCurrentId] = useState(FIRST_PAGE_ID);

  const [subject, setSubject] = useState("");
  const [reference, setReference] = useState("");

  const [templates, setTemplates] = useState<Template[]>([]);
  const [syllabus, setSyllabus] = useState<{ topic: string; unit: string | null }[]>([]);
  const syllabusListId = useId();
  const [templateName, setTemplateName] = useState("");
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
      const body = new TextEncoder().encode(frame);
      if (body.byteLength > MAX_MESSAGE_BYTES) return;
      // Not while the connection is down: LiveKit logs the refusal to the console
      // itself, whatever catches it, and the catch-up resends what was missed.
      if (room.state !== ConnectionState.Connected) return;
      void room.localParticipant.publishData(body, {
        reliable: true,
        topic: TOPIC,
        ...(to ? { destinationIdentities: [to] } : {}),
      }).catch(() => undefined);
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
      participant: { identity?: string; attributes?: Readonly<Record<string, string>> } | undefined,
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
      if (incoming) setPages((current) => reconcilePages(current, incoming));
      // The class follows the tutor's page. The tutor follows nobody.
      if (frame.open && !canEdit && fromTutor(participant)) setCurrentId(frame.open);
    };

    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, canEdit, canPublish, send]);

  /**
   * A tutor who arrives, or reloads mid-lesson, starts on page 1, and the
   * class turns there with them. Without this a reloaded tutor drew on page 1
   * while the class stayed on the page they had been on, and saw none of it.
   */
  useEffect(() => {
    if (!canEdit) return;
    const announce = () => send(pagesFrame(null, FIRST_PAGE_ID));
    // Now if the room is up, else the moment it first connects.
    if (room.state === ConnectionState.Connected) announce();
    room.on(RoomEvent.Connected, announce);
    return () => {
      room.off(RoomEvent.Connected, announce);
    };
  }, [room, canEdit, send]);

  /* ------------------------------------------------ tell the board what to show */

  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (!open || reported.current === open.id) return;
    reported.current = open.id;
    onOpenPage(open);
  }, [open, onOpenPage]);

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

  /** Store what is drawn on the open page before leaving it. */
  const keeping = useCallback(
    () => (open ? setPageElements(pages, open.id, elements) : pages),
    [pages, open, elements],
  );

  const select = useCallback(
    (id: string) => {
      setPages(keeping());
      setCurrentId(id);
      // The tutor's turn of the page is the class's (a no-op for anybody else).
      publish(null, id);
    },
    [keeping, publish],
  );

  const add = useCallback(() => {
    if (!canEdit) return;
    const id = crypto.randomUUID();
    const kept = keeping();
    const next = addPage(kept, { id, versionNonce: nonce() });
    if (next.length === kept.length) {
      setError("That is as many pages as one lesson holds. Start a new board next class.");
      return;
    }
    setError(null);
    setPages(next);
    setCurrentId(id);
    publish(next, id);
    const seq = next.find((page) => page.id === id)?.seq ?? next.length;
    void addPageAction({ roomId, pageId: id, seq });
  }, [canEdit, keeping, publish, roomId]);

  const commitTag = useCallback(() => {
    if (!canEdit || !open) return;
    // Through the pure rule rather than by hand, so the version bump and the
    // ceilings are the same ones the merge and the server action apply.
    const next = tagPage(keeping(), open.id, { subject, reference }, nonce());
    setPages(next);
    publish(next, null);
    setError(null);
    setNotice(`Page ${ordered.findIndex((page) => page.id === open.id) + 1} tagged.`);
    void tagPageAction({ roomId, pageId: open.id, subject, reference });
  }, [canEdit, open, keeping, subject, reference, publish, ordered, roomId]);

  const saveTemplate = useCallback(() => {
    if (!canEdit || !open) return;
    const template = templateFrom(
      { ...open, elements: [...elements] },
      { id: crypto.randomUUID(), name: templateName, savedAt: Date.now() },
    );
    if (!template) {
      setError("Give the template a name, so the keypad can find it again.");
      return;
    }
    setError(null);
    setTemplates((current) => sortTemplates([template, ...current]));
    setTemplateName("");
    setNotice(`Saved "${template.name}".`);
    void saveTemplateAction({
      roomId,
      templateId: template.id,
      name: template.name,
      subject: template.tag.subject,
      reference: template.tag.reference,
      elements: template.elements,
    });
  }, [canEdit, open, elements, templateName, roomId]);

  const removeTemplate = useCallback(
    (template: Template) => {
      if (!canEdit) return;
      if (!window.confirm(`Delete the template "${template.name}"? This cannot be undone.`)) return;
      setTemplates((current) => current.filter((item) => item.id !== template.id));
      setNotice(`Deleted "${template.name}".`);
      void deleteTemplateAction({ roomId, templateId: template.id });
    },
    [canEdit, roomId],
  );

  const insert = useCallback(
    (template: Template) => {
      if (!canEdit) return;
      const id = crypto.randomUUID();
      const kept = keeping();
      const next = pageFromTemplate(kept, template, { id, versionNonce: nonce() });
      if (next.length === kept.length) {
        setError("That is as many pages as one lesson holds. Start a new board next class.");
        return;
      }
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
    },
    [canEdit, keeping, publish, roomId],
  );

  /* -------------------------------------------------------------- keystrokes */

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;

      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable) return;
      }

      if (!event.altKey && (event.key === "[" || event.key === "]")) {
        event.preventDefault();
        select(pageAfter(pages, currentId, event.key === "]" ? 1 : -1));
        return;
      }

      if (event.altKey && /^[1-9]$/.test(event.key)) {
        const template = templates[Number(event.key) - 1];
        if (!template) return;
        event.preventDefault();
        insert(template);
      }
    };

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [pages, currentId, templates, select, insert]);

  /* -------------------------------------------------------------------- view */

  const openNumber = open ? ordered.findIndex((page) => page.id === open.id) + 1 : 0;

  return (
    <section
      className="rounded-[var(--ac-radius)] border"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      aria-label="Board pages"
    >
      {/* The rail. Always visible, scrolls sideways at 360px. */}
      <div className="flex items-center gap-2 overflow-x-auto p-2">
        <ul className="flex shrink-0 items-center gap-1.5" role="tablist" aria-label="Pages">
          {ordered.map((page, index) => {
            const isOpen = page.id === open?.id;
            return (
              <li key={page.id}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isOpen}
                  aria-label={
                    isTagged(page.tag)
                      ? `Page ${index + 1}, tagged ${tagLabel(page.tag)}`
                      : `Page ${index + 1}, untagged`
                  }
                  onClick={() => select(page.id)}
                  className="ac-num rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]"
                  style={{
                    minHeight: 44,
                    minWidth: 44,
                    borderColor: isOpen ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
                    background: isOpen ? "var(--ac-navy-50)" : "var(--ac-surface)",
                    color: "var(--ac-ink)",
                    fontWeight: isOpen ? 600 : 400,
                  }}
                >
                  {index + 1}
                  {/* Colour never carries meaning alone: the dot has a word in
                      the accessible name above it. */}
                  {isTagged(page.tag) ? (
                    <span aria-hidden className="ml-1" style={{ color: "var(--ac-warn)" }}>
                      •
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>

        {canEdit ? (
          <button
            type="button"
            onClick={add}
            className="shrink-0 rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-sm)] font-semibold"
            style={{ minHeight: 44, background: "var(--ac-navy-500)", color: "#fff" }}
          >
            Add page
          </button>
        ) : null}

        <p
          role="status"
          className="ac-num ml-auto shrink-0 pl-2 text-[length:var(--ac-text-xs)]"
          style={{ color: "var(--ac-ink-3)" }}
        >
          Page {openNumber} of {ordered.length}
        </p>
      </div>

      {canEdit ? (
        <details>
          <summary
            className="cursor-pointer border-t px-2 py-2 text-[length:var(--ac-text-xs)]"
            style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink-2)", minHeight: 44 }}
          >
            Tag this page and save templates
          </summary>

          <div className="flex flex-col gap-3 px-2 pb-3">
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
                            ⌥{index + 1}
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
                page. <span className="ac-num">⌥1</span>–<span className="ac-num">⌥9</span> drop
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
        </details>
      ) : null}
    </section>
  );
}
